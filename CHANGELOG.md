# Changelog

<!-- Pi shows new entries after an update: what's new for the user (improvements, fixes, breaking changes), in one to three short lines. Add yours at the top, under "## Unreleased"; the release writes the version number. -->

## Unreleased

- Opening Pi, `/reload` and `/new` no longer wait for Git. The branch shows at once, and the `*` as soon as Git answers.
- In a huge repository, where Git is slow, the footer now rests after each read for as long as the read took, up to a minute.

## 0.1.27

- Pi no longer waits for Git after each tool round, so the agent goes on sooner. The footer catches up with the branch and the `*` as soon as Git answers.
