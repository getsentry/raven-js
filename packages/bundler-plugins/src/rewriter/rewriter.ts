import { basename } from 'node:path';
import type { SourceMap } from 'magic-string';
import type { ProgramBody } from './ast';
import { applyEdits, applyEditsTo, createEditList, type EditList, type EditTarget, findOverlap } from './edits';
import {
  bundlerParser,
  isParserLoading,
  loadParser,
  type ModuleParser,
  parseModule,
  type ParserContext,
} from './parse';
import { createReport, formatReport, type RewriteReport } from './report';
import { generateMap } from './source-map';

/** The edits a rewrite makes to one module, shared by every rule that runs on it. */
export interface RewriteState extends EditList {
  /** The module as it was read. Edit positions refer to it. */
  original: string;
  /** Set once the rewritten code references a binding the caller must import. */
  needsImport: boolean;
  /** Local binding name → the binding that holds its wrapper. */
  wrappedLocals: Map<string, string>;
  /** Import statements already added to this module. */
  imports: Set<string>;
  report: RewriteReport;
}

export function createRewriteState(code: string): RewriteState {
  return {
    ...createEditList(code.length),
    original: code,
    needsImport: false,
    wrappedLocals: new Map(),
    imports: new Set(),
    report: createReport(),
  };
}

/** Which modules a rule runs on. Every given condition must hold. */
export interface RuleInclude {
  /** Tested against the full module id. */
  id?: RegExp;
  /** Tested against the last path segment of the module id. */
  basename?: RegExp;
  /** Module ids the rule does not run on. */
  exclude?: RegExp;
  /**
   * The name of the Vite environment, or a test on it. The name is
   * `undefined` when the bundler has no environments.
   */
  environment?: string | ((name: string | undefined) => boolean);
  /** Substrings the source must contain, checked before parsing. */
  contains?: string[];
  /** Tested against the source before parsing. */
  code?: RegExp;
}

/** The part of a bundler's plugin context that rules can use. */
export interface PluginContextLike extends ParserContext {
  environment?: { name?: string };
  resolve?(source: string, importer?: string): Promise<{ id: string } | null | undefined>;
  warn?(message: string): void;
}

export interface RuleContext {
  /**
   * Parsed on the first read, so a rule that only reads `code` costs no
   * parse. The read throws when the module does not parse. The rewriter
   * then skips the rule without a warning.
   */
  ast: ProgramBody;
  code: string;
  id: string;
  state: RewriteState;
  /** `undefined` when the rewriter got no plugin context. */
  plugin?: PluginContextLike;
}

export interface RewriteRule {
  name: string;
  include: RuleInclude;
  /**
   * Records the rule's edits on `ctx.state`. When it throws, or when its
   * edits overlap those of an earlier rule, the rewriter drops all changes
   * the rule made to the state and logs a warning.
   */
  apply(ctx: RuleContext): void | Promise<void>;
}

export interface RewriterOptions {
  /**
   * Defaults to Rolldown's `this.parse` when the transform gets a Rolldown
   * plugin context, and to {@link parseModule} otherwise.
   */
  parse?: ModuleParser;
  /**
   * Receives the warning for sites a rule could not wrap, and the warning
   * for a dropped rule. Without a logger, the second goes to the console.
   */
  logger?: { warn(message: string): void };
  /**
   * Adds identifier names to the map of a module that was parsed. SWC takes
   * names only from the map it gets, so a loader for Next.js needs them.
   */
  mapNames?: boolean;
}

export interface RewriteOutput {
  code: string;
  /** Not set when the edits went to the bundler's own MagicString. */
  map?: SourceMap;
}

/** The third argument of Rolldown's `transform` hook. */
export interface TransformMeta {
  /** Rolldown's native MagicString, which it passes on request. */
  magicString?: EditTarget;
}

class ParseFailure extends Error {}

export interface CallSiteRewriter {
  /**
   * Runs every matching rule on one module. Returns `null` when nothing
   * changed. The result is a promise only while `oxc-parser` is still
   * loading, or when a rule's `apply` returns one.
   *
   * @param context the bundler's plugin context
   */
  transform(
    code: string,
    id: string,
    context?: PluginContextLike,
    meta?: TransformMeta,
  ): RewriteOutput | null | Promise<RewriteOutput | null>;
}

export function createCallSiteRewriter(rules: RewriteRule[], options: RewriterOptions = {}): CallSiteRewriter {
  const warnDropped = (message: string): void => (options.logger ?? console).warn(message);

  const rewrite = (
    matching: RewriteRule[],
    code: string,
    id: string,
    parse: ModuleParser,
    plugin: PluginContextLike | undefined,
    meta: TransformMeta | undefined,
  ): RewriteOutput | null | Promise<RewriteOutput | null> => {
    let ast: ProgramBody | undefined;
    let parseFailure: ParseFailure | undefined;

    const state = createRewriteState(code);
    const ctx: RuleContext = {
      get ast() {
        if (parseFailure) throw parseFailure;
        try {
          return (ast ??= parse(code, id));
        } catch {
          throw (parseFailure = new ParseFailure());
        }
      },
      code,
      id,
      state,
      plugin,
    };
    const finish = (): RewriteOutput | null => {
      const warning = formatReport(state.report, id);
      if (warning) options.logger?.warn(warning);
      if (state.edits.length === 0) return null;
      if (meta?.magicString) {
        applyEditsTo(meta.magicString, state.edits);
        // Rolldown takes the instance in place of the code and makes the map.
        return { code: meta.magicString as unknown as string };
      }
      const ms = applyEdits(code, state.edits);
      if (!ms.hasChanged()) return null;
      return { code: ms.toString(), map: generateMap(ms, code, id, options.mapNames ? ast : undefined) };
    };

    const pending = applyRules(matching, ctx, 0, warnDropped);
    return pending ? pending.then(finish) : finish();
  };

  return {
    transform(code, id, context, meta) {
      const matching = rules.filter(rule => matches(rule.include, code, id, context?.environment?.name));
      if (matching.length === 0) return null;

      const parse = options.parse ?? bundlerParser(context) ?? parseModule;
      // Rules may parse other modules with `parseModule`, so it has to be ready
      // whichever parser reads this one.
      if (isParserLoading()) {
        return loadParser().then(() => rewrite(matching, code, id, parse, context, meta));
      }
      return rewrite(matching, code, id, parse, context, meta);
    },
  };
}

function matches(include: RuleInclude, code: string, id: string, environment: string | undefined): boolean {
  if (include.id && !include.id.test(id)) return false;
  if (include.basename && !include.basename.test(basename(id))) return false;
  if (include.exclude?.test(id)) return false;
  if (typeof include.environment === 'string' && include.environment !== environment) return false;
  if (typeof include.environment === 'function' && !include.environment(environment)) return false;
  if (include.contains && !include.contains.every(substring => code.includes(substring))) return false;
  if (include.code && !include.code.test(code)) return false;
  return true;
}

/** Applies the rules in order, staying synchronous until a rule returns a promise. */
function applyRules(
  rules: RewriteRule[],
  ctx: RuleContext,
  from: number,
  warn: (message: string) => void,
): Promise<void> | undefined {
  for (let index = from; index < rules.length; index++) {
    const rule = rules[index] as RewriteRule;
    const { editCount, restore } = snapshot(ctx.state);
    const drop = (reason: string): void => {
      restore();
      warn(`[Sentry] Skipped the "${rule.name}" rule in ${ctx.id}: ${reason}`);
    };
    const fail = (error: unknown): void => {
      if (error instanceof ParseFailure) {
        restore();
      } else {
        drop(error instanceof Error ? error.message : String(error));
      }
    };
    const settle = (): void => {
      const overlapped = findOverlap(ctx.state.edits, editCount);
      if (overlapped) {
        drop(`its edits overlap ${overlapped.rule ? `those of the "${overlapped.rule}" rule` : 'each other'}.`);
        return;
      }
      for (const edit of ctx.state.edits.slice(editCount)) edit.rule = rule.name;
    };

    let pending: void | Promise<void>;
    try {
      pending = rule.apply(ctx);
    } catch (error) {
      fail(error);
      continue;
    }
    if (pending instanceof Promise) {
      return pending.then(settle, fail).then(() => applyRules(rules, ctx, index + 1, warn));
    }
    settle();
  }
  return undefined;
}

/** `restore` puts the state back as it is now. */
function snapshot(state: RewriteState): { editCount: number; restore: () => void } {
  const editCount = state.edits.length;
  const { needsImport } = state;
  const wrappedLocals = new Map(state.wrappedLocals);
  const imports = new Set(state.imports);
  const report = {
    wrapped: [...state.report.wrapped],
    skipped: [...state.report.skipped],
    alreadyWrapped: [...state.report.alreadyWrapped],
  };

  return {
    editCount,
    restore: () => {
      state.edits.length = editCount;
      Object.assign(state, { needsImport, wrappedLocals, imports, report });
    },
  };
}
