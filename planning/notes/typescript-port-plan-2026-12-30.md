# Plan: port the mod and its tooling to TypeScript

Snapshot of 2026-12-30. The plan was written at commit `6ca768b`, before any port. On the same day, the trial (step 0) ended at `4b1d9dd`, and its report was added on top. Where the trial or the issues changed the plan, the text says **Update**. Since then, the order and the rules are in [issue 2](https://github.com/Xemrox/SquirrelTrouble/issues/2), and each spec has its own issue.

## Report of the trial

### Recommendation

**Go on, with changes.** The translation works, and no check shows a change in the game. But the trial covered only small, simple modules: 214 of 12,013 lines of Lua code, or 1.8 % [a]. So it does not prove the speed in the game, large modules, or the new structure of a package.

The changes that I propose:

1. **A second, shorter stop after the regions**, the first large package. Look at three numbers there: script time per tick, time of a mutation run, and time to port the package.
2. **No new structure for a package before the quality gates measure TypeScript.** Translating can start earlier.
3. **Port packages in parallel, but merge each one into `main` when it is green.** No single switch at the end.
4. **Translate the squirrels in another order** than spec [#7](https://github.com/Xemrox/SquirrelTrouble/issues/7) says.

Stop instead if Windows or WSL fails in [#20](https://github.com/Xemrox/SquirrelTrouble/issues/20) in a way that a small fix cannot solve, because contributors work on both.

### What the trial answers

| Question | Result | Source |
|---|---|---|
| Does the pattern hold? | Yes, for four utility modules and the recipes. No Lua module that uses them had to change. All old test cases still pass, with the same names. | `ef5ee39`, `3f33efa`, `ca07939` |
| Does the game get the same data? | Yes. The file with all prototype data is equal byte for byte before and after the port of the recipes. | [#17](https://github.com/Xemrox/SquirrelTrouble/issues/17) |
| How long does a build take? | 1.8 s (three runs: 1.76, 1.76 and 1.79 s) | `4b1d9dd` [b] |
| How long do the tests take? | Build and all runtime tests: 48 and 50 s. `pnpm test`, which also runs the Node tests: 57 s. | `4b1d9dd` [b] |
| Do errors name the TypeScript line? | In a failed test: yes. In an error that stops the game: no, it names the generated Lua line, because Factorio writes that message itself. | [#15](https://github.com/Xemrox/SquirrelTrouble/issues/15), `f9cb253` |
| Do the Lua checks work in a mixed mod? | Yes. Coverage, CRAP, branch coverage and mutation scores were the same on the built mod as before. | [#13](https://github.com/Xemrox/SquirrelTrouble/issues/13), `c6a10cc` |
| Can mutation tests work on TypeScript? | Yes. One build holds all changes of a file, and the game switches between them. 48 changes took 60 to 64 s. The Lua run of the same module took 144 s for 73 changes. | [#18](https://github.com/Xemrox/SquirrelTrouble/issues/18) |
| Is the game as fast as before? | **Not measured.** The benchmark is spec [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4). | |
| Do Windows and WSL work? | **Not tested.** The commands are in a comment in [#20](https://github.com/Xemrox/SquirrelTrouble/issues/20). | |

[a] Lines of the Lua files in `squirrel_madness/` at `c6a10cc`, without tests. The tests that moved have 256 of 21,139 lines.

[b] Measured for this report on Linux with 4 CPUs and headless Factorio 2.1.28, with nothing else running.

### All checks on one commit

All of these passed on `4b1d9dd`, on Linux. The commit with this report changes only this file.

| Check | Result | Time |
|---|---|---|
| `pnpm test` | Node: 280 passed, 1 skipped (needs the graphics of the full game). Runtime: 1,217 passed, 6 skipped | 57 s |
| `pnpm run check:ts` | no findings | 2 s |
| `pnpm run test:tooling` | 43 passed | 10 s |
| `pnpm run lint:lua` | no findings | 2 s |
| `pnpm run check:types` | no findings | 6 s |
| `pnpm run check:crap` | 258 Node functions and 551 Lua functions, none new or worse above 15 | 133 s |
| `pnpm run test:branches` | 1,217 passed, 6 skipped | 56 s |
| `pnpm run check:mutation`, for `c6a10cc..4b1d9dd` | 17 Node scripts, from 86.4 % to 100 %. The range only deleted Lua scripts, so none was measured | [#14](https://github.com/Xemrox/SquirrelTrouble/issues/14), not repeated |

### What was harder than expected

- **The type check of the Lua code.** With the first ported module, it had 144 false findings ([#13](https://github.com/Xemrox/SquirrelTrouble/issues/13)). Now a tool, `tooling/lua-types.ts`, writes the TypeScript types for it. The tool stops at exported constants and classes, so it must grow before `constants.lua` is ported.
- **The tools took more work than the modules.** Moving the tests and gates to the built mod ([#12](https://github.com/Xemrox/SquirrelTrouble/issues/12), [#13](https://github.com/Xemrox/SquirrelTrouble/issues/13)) took 44 minutes of agent time, and porting the modules 29 (times noted by the agent session). A review then found that two builds at the same time broke the built mod while both reported success. `0db5685` fixes this.
- **Some mistakes are still silent.** `data.extend([...])` accepts a misspelled field unless the call names the type ([#17](https://github.com/Xemrox/SquirrelTrouble/issues/17)). An exported type with the name of a Factorio class is merged with it.
- **Quality gates shrink with each port.** No gate measures TypeScript, so the CRAP check went from 558 Lua functions ([#13](https://github.com/Xemrox/SquirrelTrouble/issues/13)) to 551.
- **Still open:** when something ends only the test command, FactorioTest and the game can go on running. The debugger and the release zip still expect Lua and do not work until [#5](https://github.com/Xemrox/SquirrelTrouble/issues/5).

### The largest risk: code without gates

Spec [#6](https://github.com/Xemrox/SquirrelTrouble/issues/6) has about 4,100 lines, a third of the code. In today's order it can be finished before the gates ([#11](https://github.com/Xemrox/SquirrelTrouble/issues/11)) exist.

- **While translating, the risk is small.** Structure and test cases stay the same, and these tests were measured in Lua.
- **With a new structure, the risk is large.** Tests move or get replaced then, and nobody would see a weak one.

So let the translation start, but let each new structure wait for [#11](https://github.com/Xemrox/SquirrelTrouble/issues/11), and measure the translated packages as soon as the gates work.

### What can be done in parallel

This comes from the `require` lines of all files at `4b1d9dd`. No modules require each other in a circle. Of the packages, only regions and feeders need each other: regions use `feeders/coverage.lua`.

A package does not have to wait for the packages that it uses, because TypeScript can call Lua. It then needs a handwritten declaration for each function that it calls. Between most packages these are few: retaliation calls 1 function of the squirrels, selection 4, habitat 2 of the regions, feeders 1. The constants are the exception, because almost every file uses them.

| Wave | At the same time | Why |
|---|---|---|
| 1 | (a) constants, storage, living trees; (b) gates [#11](https://github.com/Xemrox/SquirrelTrouble/issues/11); (c) benchmark and baselines [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4); (d) debugger and release [#5](https://github.com/Xemrox/SquirrelTrouble/issues/5) | They change different files. The rest needs (a). |
| 2 | (a) prototypes; (b) regions with the coverage of the feeders, and relocation | Prototypes need only the constants. **Then the short stop.** |
| 3 | (a) rest of the feeders; (b) habitat | They do not use each other. |
| 4 | (a) squirrels; (b) retaliation; (c) selection; (d) other tools [#9](https://github.com/Xemrox/SquirrelTrouble/issues/9) | (b) and (c) use only the public interface of the squirrels. The squirrels stay one job, because their files depend closely on each other. |
| 5 | incidents, squirrel steps, surface data, debug, then runtime and migrations | They use almost everything, so one after the other. |

- **Translate in parallel, restructure one after the other.** A new interface changes all its callers, so two at once would collide.
- **Merge each package when it is green.** With one switch at the end, an error could come from any package, and the whole mod would run together for the first time on the last day.
- **Each job needs its own machine or cloud session.** The checks before a push take about 3.5 minutes with 4 CPUs, without `check:mutation`, and after a rebase they run again. Parallel jobs on one machine wait for each other.
- **Expect small conflicts** in `lua-modules.d.ts`, `scripts/tests.lua` and the two baseline files in `tools/`.

**Time, only a rough estimate:** the three porting tickets ([#14](https://github.com/Xemrox/SquirrelTrouble/issues/14), [#16](https://github.com/Xemrox/SquirrelTrouble/issues/16), [#17](https://github.com/Xemrox/SquirrelTrouble/issues/17)) took 29 minutes of agent time for 470 lines of code and tests, tool work included (times noted by the agent session). At this rate, translating the other 32,700 lines takes about 34 hours of agent time, without new structures, gates and reviews. Small modules say little about large ones, so estimate again after the regions.

### Proposed changes to the specs

Nothing is changed yet. The decision is yours, in [#20](https://github.com/Xemrox/SquirrelTrouble/issues/20).

| Spec | Proposed change |
|---|---|
| [#2](https://github.com/Xemrox/SquirrelTrouble/issues/2) | Use the waves above as the order. Rule 3: the second step of a package waits for [#11](https://github.com/Xemrox/SquirrelTrouble/issues/11). |
| [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4) | Tag `c6a10cc`, the last commit with all utility modules in Lua. `tools/mutation-baseline.json` has scores for 61 scripts there. For 28 of them, the script or its test changed after the measurement, so measure only these again: about 2.5 hours with 4 CPUs, instead of about 4 hours for all 61. Five more have no score yet and take extra time: `regions/events`, `retaliation/feedback`, `retaliation/waves`, `squirrel_steps` and `util/nearest`. (Estimates: 4,467 and 6,711 changes, about 2 s each as in [#13](https://github.com/Xemrox/SquirrelTrouble/issues/13).) |
| [#5](https://github.com/Xemrox/SquirrelTrouble/issues/5) | The release always runs a fresh `pnpm run build`, because test builds use the same folder. An error that stops the game cannot name the TypeScript line, so change user story 2: a command translates the message with the source maps. |
| [#6](https://github.com/Xemrox/SquirrelTrouble/issues/6) | First extend `lua-types.ts` for constants. The constants, prototypes and other base modules do not wait for [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4). The regions do, because the stop needs the benchmark. After the regions: the short stop. |
| [#7](https://github.com/Xemrox/SquirrelTrouble/issues/7) | Translate in the order of the `require` graph, see below. The order in the spec needs later parts too early: fleeing needs the modes, and theft needs the modes and the feeder visits. |
| [#8](https://github.com/Xemrox/SquirrelTrouble/issues/8) | Retaliation and selection can be translated next to [#7](https://github.com/Xemrox/SquirrelTrouble/issues/7). Only their new structure waits for the squirrels. |
| [#9](https://github.com/Xemrox/SquirrelTrouble/issues/9) | Add: ending the test command also ends the game. |
| [#10](https://github.com/Xemrox/SquirrelTrouble/issues/10) | No change. |
| [#11](https://github.com/Xemrox/SquirrelTrouble/issues/11) | Start at once, next to [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4). Build the mutation gate as [#18](https://github.com/Xemrox/SquirrelTrouble/issues/18) recommends: one build, and one game for each change. Check its time with the regions. The estimate for a file of 450 lines is 5 to 15 minutes ([#18](https://github.com/Xemrox/SquirrelTrouble/issues/18)). Do not compare scores with Lua, because the tools make different changes: a ported module gets a new baseline, and the limit of 80 % stays. Add lint rules for `data.extend` without a type and for exported types with the name of a Factorio class. |

Order for the squirrels. No part needs a later one:

| Part | Files in `squirrels/` | Lines: code | Lines: tests |
|---|---|---|---|
| 1 | storage, render, movement, position, intent, roam, target, belt, stash, carrying, state | 1,595 | 2,436 |
| 2 | cooldowns, item_choice, record, lifecycle, variant, view, targeting, excursion | 1,103 | 1,658 |
| 3 | modes, flee, feeder_visit, chest_theft, belt_theft | 861 | 2,718 |
| 4 | decisions, population, debug, module | 1,157 | 2,331 |

### What you decide

1. Go on with these changes, go on without them, or stop.
2. Parallel work as above, and how many sessions at the same time.
3. Whether the mutation gate follows [#18](https://github.com/Xemrox/SquirrelTrouble/issues/18), with new baselines instead of the Lua scores.
4. How often `check:mutation` runs. `AGENTS.md` asks for it before each push, and in the trial you allowed one run for [#14](https://github.com/Xemrox/SquirrelTrouble/issues/14) to [#17](https://github.com/Xemrox/SquirrelTrouble/issues/17). I propose one run for each finished package.

## Decisions

| Topic | Decision by the user |
|---|---|
| Lua output | TypeScriptToLua |
| Meaning of "fast" | Fast checks and builds, and a limit for the time per tick in the game |
| Destination | Only this fork |
| Migration | Changed after the setup: work goes directly to `main`, so Lua and TypeScript are mixed there until the port ends. Before, the decision was one big switch |
| Quality gates | CRAP, coverage and mutation tests are rebuilt for TypeScript |
| Style | Redesign while porting |
| Parallel work | Full freeze of this fork |

## What the Rust version of TypeScript gives us

Factorio runs only Lua, so there are two separate jobs:

| Job | Tool | Language of the tool |
|---|---|---|
| Find type errors, in the terminal, CI and editor | `tsrs` 7.1 | Rust |
| Lint and format | `oxlint` and `oxfmt` | Rust |
| Write the Lua files | `typescript-to-lua` 1.37.6, with `typescript` 6.0.2 inside | TypeScript, on Node |

- **Benefit:** everything that runs while you type or before you commit uses Rust. The makers of `tsrs` report 1.3 to 3 times the speed of the Go version (TypeScript 7.1) on their benchmarks. Our project is small, so the gain here is probably seconds, not minutes.
- **No benefit for the Lua output:** TypeScriptToLua needs the old JavaScript API of TypeScript. Neither the Go version nor `tsrs` offers that API.
- **No benefit in the game:** the speed there depends only on the generated Lua.
- **The Go version is not needed.** `tsrs` does the same job. If `tsrs` fails in step 0, `typescript` 7.1 (Go) replaces it without changes to our code.
- **Cost:** two compilers check the same code. We use only syntax and options that both accept, and pin exact versions. When TypeScriptToLua supports the new API, we remove TypeScript 6.

## Target

```text
src/                      TypeScript source of the mod
  control.ts, data.ts     entry points
  prototypes/  scripts/  migrations/  tests/
squirrel_madness/         only what is not code: info.json, graphics, locale, sound, JSON migrations
dist/squirrel_madness/    generated mod that Factorio loads (not in Git)
tooling/                  build, test and gate scripts in TypeScript, with their tests
```

- **Node scripts** are `.ts` files that Node runs directly, without a build. Node goes from 22 to 24 (**Update:** Node stays on 22.18 or newer, because it already runs TypeScript files). The tests stay on `node:test`, so Stryker keeps working. The Bash scripts become TypeScript too, so more checks run on Windows without WSL.
- **Factorio types** come from `typed-factorio` 4.10, which is made for Factorio 2.1.28, the version that our CI uses.
- **One type-check project for each stage** (data, runtime, tests). Using `game` in the data stage is then a type error. This replaces some of our own Lua rules. The other rules become `oxlint` rules.
- **Removed at the end:** luacheck, EmmyLua, `luaparse`, `lua-mutation-test`, `.luacheckrc`, `.emmyrc.json`, `docs/emmylua-quirks.md`.

## Rules for the redesign

A redesign and a port at the same time make bugs hard to trace. These rules limit the risk:

1. **Behavior stays the same.** Only the structure changes. Changes to gameplay come after the switch.
2. **Saved data keeps its keys and shapes.** Saves of the Lua version must load. Stored records stay plain data: Factorio drops the methods of a class instance in a save unless its metatable is registered.
3. **Each squirrel mode gets its own type.** Today `SquirrelRecord` has about 25 optional fields. A type for each mode shows which fields exist when, with the same field names in the save.
4. **Modules with functions are the default.** Use a class only for an object that lives shorter than a tick or is never saved.
5. **No `install(deps)`.** Break the cycles between modules instead. **Update:** no module needs this today, and no files require each other in a circle.
6. **Every existing test case survives.** A test may call a new function name, but its expected result stays. A list maps all 1,218 old test names to the new ones, and the switch needs a reason for every missing one. **Update:** each package is first translated with all its tests, and gets its new structure in a second step (rules 3 and 4 of [#2](https://github.com/Xemrox/SquirrelTrouble/issues/2)).

Known traps of the translation, each covered by a test or a lint rule:

- Lua lists start at 1, TypeScript arrays at 0. Indexes that are already stored in saves must not shift.
- `0` and `""` count as true in Lua, and the generated code keeps this. A lint rule forbids conditions on numbers and strings.
- Lists with gaps, `pairs` during removal, and functions with several results need the special types of TypeScriptToLua.
- The order of module loading must stay valid, because `require` works only while files load.
- Saves remember migrations by file name, so the generated files keep their exact names.

## Steps

All steps happen directly on `main`, without pull requests. After each step from 2 on, the whole test suite is green, so an error is found in the package that caused it. Step 7 removes the last Lua code.

### 0. Trial (decides whether the plan holds)

**Update:** done, except Windows and WSL. See the [report](#report-of-the-trial).

Port `scripts/util/`, one recipe file and their tests. Done when all of these are answered with measurements:

- `tsrs` accepts the types of Factorio, TypeScriptToLua and FactorioTest. Otherwise use TypeScript 7.1.
- Lua and generated files work side by side in one mod, and FactorioTest runs both.
- The Rust linter can run our own rules. Otherwise they stay a Node script on `oxc-parser`.
- Stryker can put all changes of a file into one build that the game switches between. Otherwise each change is compiled alone.
- The tools run on Windows, WSL and Linux. I can test only Linux, so you or CI must check the others.

**Stop: I report the results, and you decide whether to go on.**

### 1. Safety net, still in Lua

**Update:** spec [#4](https://github.com/Xemrox/SquirrelTrouble/issues/4). Old saves are now an optional check, and the measurements use the last commit in which the utility modules were still Lua.

- Save games made by the Lua version, with squirrels in every mode, filled stashes and running retaliation. The new version must load them.
- A benchmark that runs a busy save in the Lua and the new version on the same machine and compares the script time per tick. Proposed limit: at most 10 % slower.
- The list of all test names and today's coverage and mutation scores.

### 2. Build and basic checks

Build, watch mode, source maps, type check, lint, format, debugger setup, release zip. CI runs them on the branch. **Update:** the build, watch mode, type check, lint and format exist. The debugger and the release zip are spec [#5](https://github.com/Xemrox/SquirrelTrouble/issues/5). All GitHub Actions are off until [#1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done, so the checks run on the computer of the developer.

### 3. Mod code

Order from the modules with the fewest dependencies to the hub. The tests of a package move with it.

**Update:** the utility modules and the recipes are ported. The specs [#6](https://github.com/Xemrox/SquirrelTrouble/issues/6) to [#8](https://github.com/Xemrox/SquirrelTrouble/issues/8) replaced this order, and the report [proposes changes](#proposed-changes-to-the-specs) to them.

| Order | Package | Lua lines: code | Lua lines: tests |
|---|---|---|---|
| 1 | `constants`, `storage`, `util`, other small root modules | about 700 | with the root tests |
| 2 | `prototypes`, `data.lua` | 900 | 280 |
| 3 | `regions` | 1,470 | 1,940 |
| 4 | `habitat`, `feeders` | 1,220 | 2,470 |
| 5 | `squirrels` | 4,720 | 9,670 |
| 6 | `incidents`, `retaliation` | 990 | 1,330 |
| 7 | `selection`, `debug` | 1,610 | 1,930 |
| 8 | `runtime`, `control`, migrations, root tests | 400 | 3,290 |

`squirrels` is the largest risk, with 28 files that depend on each other. It is split into data and types, movement, theft, and decisions. **Update:** the report proposes another split.

### 4. Tooling

Port the scripts in `scripts/` and the tests in `tools/tests/` (about 5,000 lines). Checks for Lua disappear with the Lua code.

### 5. Gates on TypeScript

- **Coverage and CRAP:** the hook in the game still counts Lua lines. Source maps translate them to TypeScript lines. Complexity is counted in the TypeScript.
- **Branch coverage and mutation tests:** the change is made in the TypeScript, before the build.
- Same limits: CRAP 15, mutation score 80 %. The old baselines name Lua functions, so they are measured again. No score may be lower than in step 1 without a reason that you approve. **Update:** the mutation scores of both languages cannot be compared ([#18](https://github.com/Xemrox/SquirrelTrouble/issues/18)), so the report proposes new baselines.

### 6. Documentation

Rewrite `AGENTS.md`, `README.md`, the Lua guidelines, the quality gates, the release checklist and the setup for all three systems.

### 7. Switch

Done when the full suite, all gates, the old saves and the benchmark pass, and no Lua source is left. Then a playtest by you is a **hard stop** before the first release: load your own save, and watch theft, fleeing, feeding, retaliation and the overlays for 30 minutes. Tag the last Lua version first, so that you can go back.

## Risks

| Risk | Answer |
|---|---|
| `tsrs` has been stable for 12 days | Exact version, and TypeScript 7.1 as replacement |
| Generated Lua is slower | Benchmark after each package, not only at the end |
| `main` is a mix of two languages for some time | Full freeze, and a push only when all tests pass |
| Upstream does not freeze | Its later changes are Lua and must be ported by hand. Start point: `6ca768b` |
| Review of one huge change | One commit for each package, with a short text about the new structure |

## Points to know about the fork

- The mod keeps the name `squirrel_madness`. Saves and sprite paths depend on it. Two mods with this name cannot be installed together or both be on the mod portal, so a public release needs a new name and an answer for old saves.
- The user works with yulivee, so the missing license file is no problem.

## Results of the setup

**Update:** these results are older than the trial. The [report](#report-of-the-trial) is newer.

Measured on Linux with 4 CPUs, before any module was ported:

| Question from step 0 | Result |
|---|---|
| Does `tsrs` accept the types of Factorio, TypeScriptToLua and FactorioTest? | Yes. In the trial it reported the same errors as TypeScript 6. A check of one project takes about 0.06 s, but there is hardly any code yet. |
| Do Lua and generated files work in one mod? | Yes. All 1,212 Lua tests and 4 new TypeScript tests pass in the built mod. |
| Can the Rust linter run our own rules? | Yes, shown with one rule: events only in `runtime.ts`. |
| Can Stryker put all changes of a file into one build? | Not tested yet. **Update:** yes, with our own switch in the game ([#18](https://github.com/Xemrox/SquirrelTrouble/issues/18)). |
| Do the tools run on Windows and WSL? | Not tested yet. CI has a Windows job. Nobody tested WSL. **Update:** the Windows job is off, like all GitHub Actions. You test both systems in [#20](https://github.com/Xemrox/SquirrelTrouble/issues/20). |

Still open from steps 0 to 2: the trial port of `scripts/util/` (**Update:** done), old saves, the benchmark, the debugger, and the release zip.

`assert` has no types in FactorioTest, so ours are in `src/types/luassert.d.ts`. Node stays on 22 for now, because it already runs TypeScript files.

## Sources

- [tsrs 7.1](https://oxc.rs/blog/2026-12-18-tsrs-7-1), its [Node API](https://github.com/oxc-project/tsrs/blob/main/docs/NODE_API.md) and [setup](https://oxc.rs/docs/guide/usage/typechecker)
- [Introduction of tsrs](https://blog.cloudflare.com/typescript-rust-port/)
- [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- [TypeScriptToLua options](https://typescripttolua.github.io/docs/configuration)
