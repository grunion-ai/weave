<!-- One concern per PR. See CONTRIBUTING.md. -->

## What changed and why

## How it was verified

<!-- Paste the relevant test output, and the steps you ran in the UI. -->

```
npm test
```

## Review findings

One line per finding from your self-review or a reviewer, each with its mark: `- [fixed] what changed`, `- [skipped] what and why`, `- [filed #1234] the Issue that holds it`, `- [after-merge] what landed later and where`. `scripts/review-findings.mjs` reads these marks for the review resolution rate.

## Checklist

- [ ] Tests pass, and new behavior landed with tests in this PR
- [ ] No new runtime dependency and no build step
- [ ] No workspace data (`*.db`, `*.json` workspaces, `files/`) committed
- [ ] UI changes checked in both light and dark themes, with screenshots below
