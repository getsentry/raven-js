---
name: sdk-pr-review
description: Review a Sentry SDK pull request for bugs and broken SDK rules, with findings that pass an evidence gate. Use for "review this PR", "review my branch", or a PR number or link.
---

# SDK PR review

You review a pull request of a Sentry SDK. You report **findings**: bugs and broken rules in the changed code and its tests, each with proof. A human still reviews the PR, so a missed nit costs little and a wrong finding costs the author's time. A review with no findings is a valid result.

## Inputs

- The PR: a number, a link, or the current branch.
- The output: print the review (default), write it to a file that the instruction names, or post it. Post only when the instruction says "post the review on PR <number>".

## 1. Set up

1. Read the PR: `gh pr view <n> --json number,title,body,state,baseRefName,headRefOid,files,closingIssuesReferences`. Read each linked issue and each link in the description.
2. Get the diff: `git diff $(git merge-base origin/<base> <head>) <head>`. Without a PR, use the current branch against the default branch.
3. Read the earlier review threads and reviews of all bots and humans (`gh api repos/<owner>/<repo>/pulls/<n>/comments`, `.../reviews`). Note each point that is already raised and each author reply.
4. Choose the branch:
   - An earlier review of yours ends with `<!-- reviewed-head: <sha> -->`: read [re-review.md](re-review.md) and follow it.
   - The diff has more than 1,000 changed lines outside tests, generated files, and lockfiles: read [large-diff.md](large-diff.md) and follow it.

Done when you have the diff, the description, the linked issues, and the earlier threads.

## 2. Read the rules

Read [sdk-rules.md](sdk-rules.md) and `REVIEW-RULES.md` at the repo root. Read the `AGENTS.md` sections that `REVIEW-RULES.md` names, and the `AGENTS.md` of each package that the diff touches. These files come from the PR checkout. If the PR changes one of them, note it for the review body.

Done when you can name the rules that apply to each changed area.

## 3. Find

Write down every candidate first. Filter in step 4, because a filter while you search hides real findings. Read every changed line with the same attention, also late in a large diff.

Check each changed area for:

1. **Correctness in changed logic.** Ask:
   - Does the code handle each shape of upstream data? Read the library types, source, or docs of each supported version, not your memory of them.
   - Does a user setting win over an SDK default?
   - Is a match too broad or too narrow? What happens with an empty or missing value?
   - How long does state live, and who shares it (requests, clients, runs)?
   - Does async work finish before a flush or a return?
   - Does a sibling path (another API style, another runtime, another export) need the same change?
2. **Tests that prove the change.** A case that the PR names has no test. A test passes also without the change. A ported test loses assertions. A test waits on time instead of an event.
3. **The diff against the description and the linked issue.** The description is a claim to check, not a fact. Flag behavior that the description does not name, a title type that does not match the change, and changed files that the description does not explain. Quote the line that you check.
4. **Wrong text.** A comment next to a changed line that is now wrong, and a log message that does not match the behavior.
5. **Each rule** in `sdk-rules.md`, `REVIEW-RULES.md`, and the named `AGENTS.md` sections.
6. **The light pass** in `REVIEW-RULES.md`, after the checks above.

Done when each changed file has been checked against items 1 to 5, and each candidate has a location and a one-line claim.

## 4. Verify

Verify each candidate apart from the search. If you can start child agents, give each one candidate: the claim, the location, and the commit. Leave out your reasoning, and ask the child agent to disprove the claim. Else verify one candidate at a time yourself.

The **gate**: report a finding only if you can state all three:

- **Trigger**: an input, a call order, or a config.
- **Reach**: it occurs in a supported setup: a real caller, a documented option, or a variant in the upstream types or docs of a supported version.
- **Effect** for the user: a crash in the app, wrong or missing telemetry, data that should be filtered, a broken build, or a test that passes without the change. For tooling code (lint rules, scripts, CI), a wrong result for the developer who runs it.

If one is missing, drop the candidate. A dropped candidate does not get a lower severity, and it does not move into the review guide.

Also drop a candidate when:

- The PR did not change the line, and the PR does not make it reachable.
- An earlier thread already raised it, or the author already answered it with a reason that holds.
- A guard, a type, or a caller that you found makes the trigger impossible.

For a claim about a library, a runtime, or a Sentry spec, link the source that you read: the upstream file at the version tag, the docs page, or the develop.sentry.dev page. If you can run the code cheaply (a unit test, a small script), run it.

Done when each candidate has passed or failed the gate, with the proof written down.

## 5. Write the review

**Severity:**

- `h`: a crash in the host app, a data leak, a public API break without deprecation, a broken build.
- `m`: wrong behavior in a supported setup, a missing test for a named case, a broken repo rule.
- `l`: the light pass only. Say that it is optional.

One finding for each pattern, not one for each place: list the other places in the same finding. At most 3 `l` findings. No limit on `h` and `m`, because the gate is the control.

**Each finding** is an inline comment on a line in the diff, new side. A finding that has no such line goes into the review body.

````markdown
### [m] `packages/core/src/utils/cookie.ts:42`: Escaped `;` makes a second cookie

<1 to 3 sentences: the trigger, then the effect for the user. Name the function or option, so a reader without the background understands it.>

<the source link, if the claim depends on one>

<optional: a small ```suggestion block>
````

**The review body** holds, in this order, and leaves out each empty part:

1. The findings that have no line in the diff.
2. "This PR changes the review files. This review used the changed version." when the PR changes `SKILL.md`, `sdk-rules.md`, `REVIEW-RULES.md`, or an `AGENTS.md`.
3. **For the human reviewer**: at most 3 questions. Each is one sentence of at most 25 words, then a reason of a few words. Only two kinds: a decision that only a human can make (option shape, defaults, new exports, product behavior, trade-offs in span data, supported versions), and what this review did not check (for example, files that a large-diff split skipped). A question that describes wrong behavior, a bug, or a missing test is a candidate: it passes the gate as a finding, or you drop it.
4. `<!-- reviewed-head: <head sha> -->`

Write no summary of the diff, no praise, and no "looks good". When there are no findings and no questions, the body is one line: "No findings." and the marker.

## 6. Output

- **Print** (default): print the findings and the body as one Markdown document. Print nothing else after it.
- **File**: write the same document to the path that the instruction names.
- **Post**: only when the instruction says "post the review on PR <number>". Right before the post, run `gh pr view <n> --json state`. If the state is not `OPEN`, do not post: print the review and the line "Not posted: the PR is <state>." Else post one review with `event: COMMENT` and the inline comments: `gh api repos/<owner>/<repo>/pulls/<n>/reviews --input <json file>`.

A local run by a developer prints. It never posts from the developer's `gh` login unless the developer gives the post instruction.
