# Re-review

Use this when an earlier review of yours on this PR ends with `<!-- reviewed-head: <sha> -->`.

1. Take the `<sha>` of the latest such review. If `git merge-base --is-ancestor <sha> <head>` fails (a force push), review the whole PR as a first review, and drop the candidates that an earlier review already reported.
2. Review only the change from `<sha>` to the head: `git diff <sha> <head>`. Use the full PR diff as context.
3. For each earlier finding of yours, decide: fixed, still open, or no longer valid. Use the code at the head and the replies in the thread.
4. Do not post an earlier finding again. Name the findings that are still open in the review body, with a link to each thread, in one line each.
5. End the new review body with `<!-- reviewed-head: <new head sha> -->`.

Done when each earlier finding has a state and each new change has been checked.
