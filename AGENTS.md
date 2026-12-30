# squirrel_madness — Shared Agent Instructions

## Repo Purpose

`squirrel_madness` is a Factorio 2.1 mod about squirrels in the forests around a growing factory, and how the engineer's industry changes their behaviour. Prefer changes that keep the ecology legible to the player and preserve vanilla progression.

## Repo Layout

- The mod is being ported from Lua to TypeScript, so its code is in two folders: [docs/typescript.md](docs/typescript.md). `squirrel_madness/` holds the modules that are still Lua, and all files that are not code, such as graphics and locale. `src/` holds the modules that are TypeScript.
- Factorio loads neither of them, but the built mod in `dist/squirrel_madness/`. `pnpm run build` and all commands that run tests create it from both folders, so never edit files there.
- `tooling/` holds the tools in TypeScript, and `scripts/` those in JavaScript and Bash.
- `manual testing/` (with a space) holds the milestone playtest checklists.
- [docs/Roadmap.md](docs/Roadmap.md) is the vision for the mod: its rules and where it is heading, including parts that are not built yet. The epic [#44](https://github.com/yulivee/SquirrelTrouble/issues/44) holds the open milestones, one sub-issue each, and their order.
- `planning/notes/` holds dated notes and long agent replies. They are snapshots; the code and `docs/` win over them.

## Working Rules

- Prefer repo evidence over stale prose. When behavior docs and code disagree, update the docs or note the mismatch.
- Internal helper entities should stay hidden from normal player interaction unless a task explicitly calls for debug visibility.
- In markdown and repo documentation, keep paths and links repo-relative unless an absolute path is genuinely necessary.
- Commit only paths that exist on every contributor's machine. Before changing the debug setup, read [how the debugger finds its profile](README.md#get-the-factorio-debugger-running) and [.vscode/settings.json.example](.vscode/settings.json.example): `.vscode/settings.json` is gitignored and personal; shared changes go into the example file.
- Contributors work on Windows, WSL, and Linux, so every setup step, script, and example must work on all three. Where they differ, give the command for each system. Before you shorten setup docs, check that each system still has all its steps. In the commit message, name the systems you did not test.
- If an assistant response would exceed roughly 30 lines, write it to a markdown file in `planning/notes/` and point the user to that file instead of sending it as chat prose.

## Milestones

- If the user asks to implement a milestone, first read its issue under the epic [#44](https://github.com/yulivee/SquirrelTrouble/issues/44). If the issue has a blocker that is still open, or unchecked items under `Open questions`, stop, surface them to the user, and resolve them before implementing the affected part of the milestone.
- When planning milestones, explicitly note whether a playtest is a hard stop before further milestone work and summarize what that playtest must validate.
- Manual playtests are the last resort: cover a milestone with runtime tests, and write a playtest only for what a human must judge, such as looks, feel, and clarity. Before writing or changing a playtest, read and follow [docs/manual-playtests.md](docs/manual-playtests.md).

## Testing

- Write and test the mod and its behavior in the language of the module: Lua, or TypeScript for a [ported module](docs/typescript.md#port-a-module). Write and test tools and checks of files in Node.
- Every new behavior of the mod gets a runtime test that goes red without the change. Report missing tests you notice; add them when the task touches that feature.
- Verify the behavior of the mod through runtime tests. Static tests are only for external artifacts, such as asset/file existence or similar non-behavioral build outputs.
- Run the smallest command that covers the change:
  - mod change, in Lua or TypeScript: `pnpm test` (builds the mod and runs the Node static tests, then [scripts/test-factorio.js](scripts/test-factorio.js) builds the mod and runs the Factorio integration tests with the built mod, then a check that [no test of the Lua version is lost](docs/typescript.md#compare-the-names-of-the-tests))
  - change to only sprite files, locale files, Node scripts in the root folder `scripts/`, or `tools/tests/`: `pnpm run test:node`, which builds the mod first. After adding, renaming, or removing a sprite or sound, also `pnpm run test:tooling`, which checks the files in the release zip
  - one group of tests while you work: `node scripts/test-factorio.js run "incidents"`, where the text matches the test names (a Lua pattern; write `.` for a space). It builds the mod first too
  - watch mode: `pnpm run test:watch`, which builds the mod and runs the tests again after each saved change
  - with a game window: `pnpm run test:gui`
- After a change to Lua code, also run `pnpm run lint:lua` (2 s) and `pnpm run check:types` (about 10 s), and fix every finding. They need no game ([scripts/check-lua.sh](scripts/check-lua.sh)). On Windows without WSL, run `pnpm run lint:rules`, the part of `lint:lua` that needs only Node.
- After a change to Lua code in `scripts/`, also run `pnpm run check:crap` (about 3 minutes). It fails when a function is complex and badly tested. When it fails, before you change `tools/crap-baseline.json`, to set up a new machine (Windows, WSL, or Linux), and to find weak tests with mutation tests, read and follow [docs/quality-gates.md](docs/quality-gates.md).
- After a change to Lua code in `scripts/`, to a module in `src/scripts/`, or to the tests of one, finish with `pnpm run check:mutation`, once the implementation is complete and all other checks pass. When the work on a package or a spec takes several pushes, run it [once for all of them](docs/quality-gates.md#mutation-check), before the last push, and not before each one, with `pnpm run check:mutation --since <commit before the work>`. Only a last line with `0 failed` counts as passed, because pnpm can report a stopped check as a success. It measures whether the tests notice wrong code in the lines that you changed, and in the whole script. This takes a few minutes for each script, so run it in the background. While your changed lines or the whole script score below 80 %, add tests for the survivors that it prints, and run it again. Never change the target, and never change code only to raise the score. When the remaining survivors are harmless, follow the [mutation check](docs/quality-gates.md#mutation-check), and tell the user the reason that you wrote. Commit a new reason only after the user approved it in the chat.
- After a change in `src/` or `tooling/`, run `pnpm run check:ts`, `pnpm run test:tooling`, and `pnpm test`. After a change in `tooling/`, also run `pnpm run check:crap:node`, and finish with `pnpm run check:mutation`, with the same rules as for Lua code. After a change in `src/scripts/`, also run `pnpm run check:crap`, which measures both languages. Also run `pnpm run check:types`, because Lua code uses the ported modules. Before you write TypeScript, read and follow [docs/typescript.md](docs/typescript.md). After porting the regions or a later package, also run the [benchmark](docs/typescript.md#benchmark), with nothing else running on the machine.
- After a change to a Node script in the root folder `scripts/`, or to its test in `tools/tests/`, run `pnpm run check:crap:node` (about 1.5 minutes, on every system, without Factorio). It is the part of `pnpm run check:crap` for the Node scripts and the tools in `tooling/`. There is no baseline for them, so when it fails, add tests or split the function. Of the tools, it judges only those that changed since `origin/main`, so run it before the push. Only the last line `0 new or worse` counts as passed.
- To find missing tests of a module in `src/scripts/`, run `pnpm run test:mutation src/scripts/<path>.ts` (a few minutes, needs Factorio). Name several modules in one command, because this is much faster than one command for each. [Mutation tests of the TypeScript modules](docs/quality-gates.md#mutation-tests-of-the-typescript-modules) explains the results.
- To find missing tests of a tool in `tooling/`, run `pnpm run test:mutation tooling/<path>.ts` (without Factorio). It runs only the test with the [name of the tool](docs/quality-gates.md#mutation-tests-of-the-tools-in-tooling), so every tool needs one.
- To find missing tests of a Node script, run `pnpm run test:mutation scripts/<name>.js` (about 1 minute, on every system, without Factorio). [Mutation tests of the Node scripts](docs/quality-gates.md#mutation-tests-of-the-node-scripts) explains the results.
- After a change to a Node script in the root folder `scripts/`, or to a file in `tools/tests/`, first run `pnpm run test:mutation scripts/<name>.js` for each changed script and add the missing tests, before you start the full checks. Then finish with `pnpm run check:mutation` too, with the same rules as for Lua code. It measures all Node scripts in one run, which takes a few minutes, on every system and without Factorio.
- Work directly on `main`, without pull requests. Push only when every check above that your change needs is green for the code that you push, except that `check:mutation` can wait for the last push of a package or a spec: the check has ended, and you have read its result. While one still runs in the background, wait for it. When a check cannot run on this machine, tell the user before you push.
- All GitHub Actions are turned off until [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done, so no check runs after a push. Do not move their files back without the user. When they are on, GitHub Actions runs the Node tests, both Lua checks, all runtime tests, the CRAP check of both languages, and the mutation check of the changed scripts after every push to `main` ([.github/workflows-disabled/checks.yml](.github/workflows-disabled/checks.yml)). A failure blocks nothing, because the code is already on `main`, so fix it before other work. When only documentation changed, it runs just the Node tests, the CRAP check of the Node scripts and tools, and luacheck ([needs-tests.js](scripts/needs-tests.js) decides that). Keep the zip in `tools/factorio-test/`: it is the FactorioTest mod that this job installs, not a release of our mod, and [its README](tools/factorio-test/README.md) says why it is committed.
- Start Factorio only through these commands, also for a quick experiment: write a temporary test, run it, and delete it. Pass extra game options with `--factorio-args`.
- Test files live in `squirrel_madness/tests/`. Tests for `scripts/<pkg>/<sub>.lua` go in `tests/<pkg>/<sub>_test.lua`, one focused file per submodule. All other tests go in the file named after the behavior they test, for example `src/tests/research_progression_test.ts`; the behavior decides, not the module that runs last. Tests that only check definitions, such as the values of a prototype or recipe, go in `src/tests/prototypes/`. Never name a test file or a `describe` after a milestone. Register each file with a `require` line in `scripts/tests.lua`; `pnpm run test:node` fails for a file without one. The tests of a ported module follow the same rules in `src/tests/`, but the build registers them.
- On WSL with a Windows `factorio.exe` (`FACTORIO_PATH` points to an `.exe`), Factorio logs and errors show Windows paths (`C:\…`). Convert them with `wslpath -u` before reading the files.

## Rule Files and References

- Before your first file change in a session, and before any git work, read and follow [docs/git.md](docs/git.md). It requires you to commit finished work without being asked.
- Before designing or changing gameplay, read the relevant sections of [docs/Roadmap.md](docs/Roadmap.md) and [docs/QUESTIONS.md](docs/QUESTIONS.md).
- Before naming a domain concept in code, tests, issues, or docs, use the term defined in [GLOSSARY.md](GLOSSARY.md).
- When working in `squirrel_madness/**/*.lua`, including splitting or growing a module package, read and follow [docs/lua-guidelines.md](docs/lua-guidelines.md).
- Before adding an entity that players can place, writing code that replaces, moves, or removes an entity, or storing data about an entity, read and follow your cases in [docs/entity-checklist.md](docs/entity-checklist.md).
- Before changing the shape of data in `storage`, a file in `migrations/`, or `on_configuration_changed`, read and follow [docs/old-saves.md](docs/old-saves.md).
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
