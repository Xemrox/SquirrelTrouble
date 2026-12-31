# squirrel_madness — Shared Agent Instructions

## Repo Purpose

`squirrel_madness` is a Factorio 2.1 mod about squirrels in the forests around a growing factory, and how the engineer's industry changes their behaviour. Prefer changes that keep the ecology legible to the player and preserve vanilla progression.

## Repo Layout

- `src/` holds the code of the mod and its tests, in TypeScript: [docs/typescript.md](docs/typescript.md). `squirrel_madness/` holds all files of the mod that are not code, such as graphics, sounds, and locale.
- Factorio loads neither of them, but the built mod in `dist/squirrel_madness/`. `pnpm run build` and all commands that run tests create it, so never edit files there.
- `tooling/` holds the tools in TypeScript, with their tests. `scripts/` holds one Bash script, which only GitHub Actions runs. `tools/tests/` holds the Node tests of the files of the mod.
- `manual testing/` (with a space) holds the milestone playtest checklists.
- [docs/Roadmap.md](docs/Roadmap.md) is the vision for the mod: its rules and where it is heading, including parts that are not built yet. The epic [#44](https://github.com/yulivee/SquirrelTrouble/issues/44) holds the open milestones, one sub-issue each, and their order.
- `planning/notes/` holds dated notes and long agent replies. They are snapshots; the code and `docs/` win over them.

## Working Rules

- Prefer repo evidence over stale prose. When behavior docs and code disagree, update the docs or note the mismatch.
- Internal helper entities should stay hidden from normal player interaction unless a task explicitly calls for debug visibility.
- In markdown and repo documentation, keep paths and links repo-relative unless an absolute path is genuinely necessary.
- Commit only paths that exist on every contributor's machine. Before changing the debug setup, read [how the debugger finds its profile](README.md#debugger) and [.vscode/settings.json.example](.vscode/settings.json.example): `.vscode/settings.json` is gitignored and personal; shared changes go into the example file.
- Contributors work on Windows, WSL, and Linux, so every setup step, script, and example must work on all three. Where they differ, give the command for each system. Before you shorten setup docs, check that each system still has all its steps. In the commit message, name the systems you did not test.
- If an assistant response would exceed roughly 30 lines, write it to a markdown file in `planning/notes/` and point the user to that file instead of sending it as chat prose.

## Milestones

- If the user asks to implement a milestone, first read its issue under the epic [#44](https://github.com/yulivee/SquirrelTrouble/issues/44). If the issue has a blocker that is still open, or unchecked items under `Open questions`, stop, surface them to the user, and resolve them before implementing the affected part of the milestone.
- When planning milestones, explicitly note whether a playtest is a hard stop before further milestone work and summarize what that playtest must validate.
- Manual playtests are the last resort: cover a milestone with runtime tests, and write a playtest only for what a human must judge, such as looks, feel, and clarity. Before writing or changing a playtest, read and follow [docs/manual-playtests.md](docs/manual-playtests.md).

## Testing

### Checks

While you work, run the smallest command that covers the change. Before a push, and before you hand a part of the work back, run the checks under "Each push" in each row that fits. Run those under "Once, at the end" only when [the whole work is complete](#slow-checks):

| You changed | Each push | Once, at the end |
|---|---|---|
| `src/` | `pnpm run check:ts`, `pnpm run test:tooling`, `pnpm test` | |
| `src/scripts/` | the row above | `pnpm run check:crap`, then `pnpm run check:mutation` |
| only the tests of a module in `src/scripts/` | the row for `src/` | `pnpm run check:mutation` |
| `tooling/` | `pnpm run check:ts`, `pnpm run test:tooling`, `pnpm test` | `pnpm run check:crap:node`, or `check:crap` if a row above asks for it, then `pnpm run check:mutation` |
| `tools/tests/` | `pnpm run check:ts`, `pnpm run test:node` | |
| sprites or locale | `pnpm run test:node` | |
| other files in `squirrel_madness/` | `pnpm test` | |
| a sprite or sound added, renamed, or removed | also `pnpm run test:tooling`, which checks the files in the release zip | |
| only documentation | none, but try each command and link that you changed | |

- **One group of tests:** `node tooling/test-factorio.ts run "incidents"`. All commands are in [docs/typescript.md](docs/typescript.md#commands).
- **Start Factorio only through these commands**, also for a quick experiment: write a temporary test, run it, and delete it. Pass extra game options with `--factorio-args`.
- **`check:crap`** finds complex functions that are badly tested, and includes `check:crap:node`. It passes only when its last line says `0 above 15`. When it fails, add tests or split the function: [docs/quality-gates.md](docs/quality-gates.md#crap-check).
- **`check:mutation`** measures whether the tests notice wrong code, in your changed lines and in the whole file. Run it in the background. Only a last line with `0 failed` counts as passed.
  - **A score below 80 %**, in your changed lines or in the whole file: add tests for the survivors that it prints, and run it again [for only the files that failed](docs/quality-gates.md#mutation-check). [`pnpm run test:mutation <file>`](docs/quality-gates.md#mutation-tests) measures one file. Never change the target, and never change code only to raise the score.
  - **Only harmless survivors are left:** [write the reason](docs/quality-gates.md#harmless-survivors), commit it, and name it in your report.
- **A request to implement a ticket covers everything up to the push**, also the reasons for harmless survivors. Ask only about what the ticket leaves open, or when its checks cannot run on this machine.
- **Work directly on `main`**, without pull requests. Push only when every check of the change is green for the code that you push: the check has ended, and you have read its result. Only the [slow checks](#slow-checks) can wait for the last push. When a check cannot run on this machine, tell the user before you push.
- **All GitHub Actions are off** until [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done, so no check runs after a push. Do not move their files back without the user.
- Keep the zip in `tools/factorio-test/`: [its README](tools/factorio-test/README.md) says why it is committed.
- On WSL with a Windows `factorio.exe`, Factorio logs and errors show Windows paths (`C:\…`). Convert them with `wslpath -u` before reading the files.

### Slow checks

`check:crap`, `check:crap:node` and `check:mutation` run once for the whole work, such as a package or a spec, and not for each ticket, commit or push:

- **When:** after the last ticket is merged and the findings of the review are fixed, before the last push. First CRAP, then mutation with [`--since <commit before the work>`](docs/quality-gates.md#mutation-check).
- **Who:** with several agents, only the one that finishes the whole work. An agent with one ticket, or one that merges, does not run them, and says so in its report. Work without tickets is finished by the agent that does it.

### Tests

- Every new behavior of the mod gets a runtime test that goes red without the change. Report missing tests you notice; add them when the task touches that feature.
- Verify the behavior of the mod through runtime tests. Node tests are only for external artifacts, such as whether a file exists, and for the tools.
- Tests for `src/scripts/<pkg>/<sub>.ts` go in `src/tests/<pkg>/<sub>_test.ts`, one focused file per module. All other tests go in the file named after the behavior they test, for example `src/tests/research_progression_test.ts`; the behavior decides, not the module that runs last. Tests that only check definitions, such as the values of a prototype or recipe, go in `src/tests/prototypes/`. Never name a test file or a `describe` after a milestone.
- Each tool `tooling/<name>.ts` needs its own test `tooling/tests/<name>.test.ts`, because its [mutation tests](docs/quality-gates.md#mutation-tests-of-the-tools) run only that file.

## Rule Files and References

- Before your first file change in a session, and before any git work, read and follow [docs/git.md](docs/git.md). It requires you to commit finished work without being asked.
- Before designing or changing gameplay, read the relevant sections of [docs/Roadmap.md](docs/Roadmap.md) and [docs/QUESTIONS.md](docs/QUESTIONS.md).
- Before naming a domain concept in code, tests, issues, or docs, use the term defined in [GLOSSARY.md](GLOSSARY.md).
- Before you write TypeScript, read and follow [docs/typescript.md](docs/typescript.md). For code of the mod, in `src/`, also [docs/factorio-guidelines.md](docs/factorio-guidelines.md).
- Before adding an entity that players can place, writing code that replaces, moves, or removes an entity, or storing data about an entity, read and follow your cases in [docs/entity-checklist.md](docs/entity-checklist.md).
- Before changing the shape of data in `storage`, a migration, or `on_configuration_changed`, read and follow [docs/old-saves.md](docs/old-saves.md).
- Before adding or changing a prototype, recipe, crafting machine, or technology, read and follow [docs/prototype-guidelines.md](docs/prototype-guidelines.md).
- Before adding or changing a window, a shortcut name in a message, a circuit connection, or a unit command, and before reading `player.opened`, read and follow [docs/runtime-api-pitfalls.md](docs/runtime-api-pitfalls.md).
- To build a release, follow [docs/release-checklist.md](docs/release-checklist.md).
- Before making sprites or other graphics, read [docs/factorio-art-style-reference.md](docs/factorio-art-style-reference.md) for the style, and [docs/asset-requirements.md](docs/asset-requirements.md) for sizes, folders, and licenses.
- To inspect or change the state of a running game, for example in a playtest, use the debug commands in [docs/debug-helpers.md](docs/debug-helpers.md).

## Agent skills

### Issue tracker

GitHub Issues. Before you create or change an issue, read and follow `docs/agents/issue-tracker.md`.

### Triage labels

Default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
