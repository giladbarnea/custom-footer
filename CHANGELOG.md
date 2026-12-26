# Changelog

<!-- Pi shows new entries after an update: what's new for the user (improvements, fixes, breaking changes), in one to three short lines. Add yours at the top, under "## Unreleased"; the release writes the version number. -->

## Unreleased

- In a session without a terminal, such as a background teammate or a side chat, the footer no longer runs Git or keeps its minute timer. The skill row is still right when you open that session later.

## 0.1.29

- A shallow fork, made with [Shallow Fork](https://github.com/giladbarnea/pi-shallow-fork), still lists the skills that the agent loaded in scripts and Bash commands.

## 0.1.28

- Opening Pi, `/reload` and `/new` no longer wait for Git. The branch shows at once, and the `*` as soon as Git answers.
- Tool rounds in very long sessions are faster: the footer reads the session much less often.

## 0.1.27

- Pi no longer waits for Git after each tool round, so the agent goes on sooner. The footer catches up with the branch and the `*` as soon as Git answers.
