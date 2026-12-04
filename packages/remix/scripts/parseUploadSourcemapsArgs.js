const { parseArgs } = require('node:util');

const STRING_OPTIONS = ['release', 'org', 'project', 'url', 'urlPrefix', 'buildPath'];
const BOOLEAN_OPTIONS = ['help', 'uploadSourcemaps', 'disableDebugIds', 'deleteAfterUpload'];

/**
 * Parses the arguments of `sentry-upload-sourcemaps` the way its former yargs setup did: option names in camelCase
 * or kebab-case, `--flag`, `--flag=false`, `--flag false` or `--no-flag` for booleans, and unknown options ignored.
 */
function parseUploadSourcemapsArgs(args) {
  const options = {};
  for (const name of STRING_OPTIONS) {
    options[name] = { type: 'string' };
    options[toKebabCase(name)] = { type: 'string' };
  }
  const { tokens } = parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true });

  const argv = { disableDebugIds: false, deleteAfterUpload: true };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind !== 'option') {
      continue;
    }
    const negated = token.name.startsWith('no-');
    const name = toCamelCase(negated ? token.name.slice(3) : token.name);

    if (STRING_OPTIONS.includes(name) && !negated) {
      argv[name] = token.value ?? '';
    } else if (BOOLEAN_OPTIONS.includes(name)) {
      let value = token.value;
      const next = tokens[i + 1];
      if (value === undefined && next?.kind === 'positional' && (next.value === 'true' || next.value === 'false')) {
        value = next.value;
        i++;
      }
      argv[name] = (value !== 'false') !== negated;
    }
  }

  argv.urlPrefix = argv.urlPrefix || '~/build/';
  argv.buildPath = argv.buildPath || 'public/build';
  return argv;
}

function toKebabCase(name) {
  return name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`);
}

function toCamelCase(name) {
  return name.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

module.exports = { parseUploadSourcemapsArgs };
