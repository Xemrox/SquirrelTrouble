# Plan: port the mod and its tooling to TypeScript

Snapshot of 2026-12-30, based on commit `6ca768b`. Status: the setup exists, and no module is ported yet. See [the results of the setup](#results-of-the-setup).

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

- **Node scripts** are `.ts` files that Node runs directly, without a build. Node goes from 22 to 24. The tests stay on `node:test`, so Stryker keeps working. The Bash scripts become TypeScript too, so more checks run on Windows without WSL.
- **Factorio types** come from `typed-factorio` 4.10, which is made for Factorio 2.1.28, the version that our CI uses.
- **One type-check project for each stage** (data, runtime, tests). Using `game` in the data stage is then a type error. This replaces some of our own Lua rules. The other rules become `oxlint` rules.
- **Removed at the end:** luacheck, EmmyLua, `luaparse`, `lua-mutation-test`, `.luacheckrc`, `.emmyrc.json`, `docs/emmylua-quirks.md`.

## Rules for the redesign

A redesign and a port at the same time make bugs hard to trace. These rules limit the risk:

1. **Behavior stays the same.** Only the structure changes. Changes to gameplay come after the switch.
2. **Saved data keeps its keys and shapes.** Saves of the Lua version must load. Stored records stay plain data: Factorio drops the methods of a class instance in a save unless its metatable is registered.
3. **Each squirrel mode gets its own type.** Today `SquirrelRecord` has about 25 optional fields. A type for each mode shows which fields exist when, with the same field names in the save.
4. **Modules with functions are the default.** Use a class only for an object that lives shorter than a tick or is never saved.
5. **No `install(deps)`.** Break the cycles between modules instead.
6. **Every existing test case survives.** A test may call a new function name, but its expected result stays. A list maps all 1,218 old test names to the new ones, and the switch needs a reason for every missing one.

Known traps of the translation, each covered by a test or a lint rule:

- Lua lists start at 1, TypeScript arrays at 0. Indexes that are already stored in saves must not shift.
- `0` and `""` count as true in Lua, and the generated code keeps this. A lint rule forbids conditions on numbers and strings.
- Lists with gaps, `pairs` during removal, and functions with several results need the special types of TypeScriptToLua.
- The order of module loading must stay valid, because `require` works only while files load.
- Saves remember migrations by file name, so the generated files keep their exact names.

## Steps

All steps happen directly on `main`, without pull requests. After each step from 2 on, the whole test suite is green, so an error is found in the package that caused it. Step 7 removes the last Lua code.

### 0. Trial (decides whether the plan holds)

Port `scripts/util/`, one recipe file and their tests. Done when all of these are answered with measurements:

- `tsrs` accepts the types of Factorio, TypeScriptToLua and FactorioTest. Otherwise use TypeScript 7.1.
- Lua and generated files work side by side in one mod, and FactorioTest runs both.
- The Rust linter can run our own rules. Otherwise they stay a Node script on `oxc-parser`.
- Stryker can put all changes of a file into one build that the game switches between. Otherwise each change is compiled alone.
- The tools run on Windows, WSL and Linux. I can test only Linux, so you or CI must check the others.

**Stop: I report the results, and you decide whether to go on.**

### 1. Safety net, still in Lua

- Save games made by the Lua version, with squirrels in every mode, filled stashes and running retaliation. The new version must load them.
- A benchmark that runs a busy save in the Lua and the new version on the same machine and compares the script time per tick. Proposed limit: at most 10 % slower.
- The list of all test names and today's coverage and mutation scores.

### 2. Build and basic checks

Build, watch mode, source maps, type check, lint, format, debugger setup, release zip. CI runs them on the branch.

### 3. Mod code

Order from the modules with the fewest dependencies to the hub. The tests of a package move with it.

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

`squirrels` is the largest risk, with 28 files that depend on each other. It is split into data and types, movement, theft, and decisions.

### 4. Tooling

Port the scripts in `scripts/` and the tests in `tools/tests/` (about 5,000 lines). Checks for Lua disappear with the Lua code.

### 5. Gates on TypeScript

- **Coverage and CRAP:** the hook in the game still counts Lua lines. Source maps translate them to TypeScript lines. Complexity is counted in the TypeScript.
- **Branch coverage and mutation tests:** the change is made in the TypeScript, before the build.
- Same limits: CRAP 15, mutation score 80 %. The old baselines name Lua functions, so they are measured again. No score may be lower than in step 1 without a reason that you approve.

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

Measured on Linux with 4 CPUs, before any module was ported:

| Question from step 0 | Result |
|---|---|
| Does `tsrs` accept the types of Factorio, TypeScriptToLua and FactorioTest? | Yes. In the trial it reported the same errors as TypeScript 6. A check of one project takes about 0.06 s, but there is hardly any code yet. |
| Do Lua and generated files work in one mod? | Yes. All 1,212 Lua tests and 4 new TypeScript tests pass in the built mod. |
| Can the Rust linter run our own rules? | Yes, shown with one rule: events only in `runtime.ts`. |
| Can Stryker put all changes of a file into one build? | Not tested yet. |
| Do the tools run on Windows and WSL? | Not tested yet. CI has a Windows job. Nobody tested WSL. |

Still open from steps 0 to 2: the trial port of `scripts/util/`, old saves, the benchmark, the debugger, and the release zip.

`assert` has no types in FactorioTest, so ours are in `src/types/luassert.d.ts`. Node stays on 22 for now, because it already runs TypeScript files.

## Sources

- [tsrs 7.1](https://oxc.rs/blog/2026-12-18-tsrs-7-1), its [Node API](https://github.com/oxc-project/tsrs/blob/main/docs/NODE_API.md) and [setup](https://oxc.rs/docs/guide/usage/typechecker)
- [Introduction of tsrs](https://blog.cloudflare.com/typescript-rust-port/)
- [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- [TypeScriptToLua options](https://typescripttolua.github.io/docs/configuration)
