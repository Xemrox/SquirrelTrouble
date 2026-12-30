# TypeScript — squirrel_madness

The mod is being ported from Lua to TypeScript. The [plan](../planning/notes/typescript-port-plan-2026-12-30.md) has the reasons and the steps. Until a module is ported, its Lua file in `squirrel_madness/` is the source.

Factorio runs only Lua, so two compilers read our code: `tsrs`, written in Rust, checks the types, and TypeScriptToLua writes the Lua. TypeScriptToLua needs `typescript` in exactly version 6.0.2, so do not update that package alone.

## Commands

They work on Windows, WSL, and Linux, after `pnpm install` with Node.js 22.18 or newer.

| Command | What it does |
|---|---|
| `pnpm run build` | Creates the mod in `dist/squirrel_madness/` from the Lua code and the TypeScript code |
| `pnpm run build:watch` | Builds, and builds again after each change to a file in `src/` or `squirrel_madness/` |
| `pnpm run package` | Builds the mod in a folder of its own, and packs it as `dist/squirrel_madness_<version>.zip` for a [release](release-checklist.md) |
| `pnpm run translate-error` | Shows the [TypeScript lines](#lines-in-error-messages) of the error that stopped the game in the last test run |
| `pnpm run check:ts` | Checks types, lint rules, and format |
| `pnpm run format` | Formats the TypeScript code |
| `pnpm run test:tooling` | Tests the tools in `tooling/` |
| `pnpm run test:node` | Builds the mod, and runs the [Node tests](#node-tests-of-the-built-mod). It stops when the build fails |
| `pnpm test` | Runs `test:node`, runs all runtime tests with the built mod, and runs `check:test-names` |
| `pnpm run check:test-names` | Checks that the last run of all tests [lost no test](#compare-the-names-of-the-tests) |
| `pnpm run record:lua` | Measures the [Lua version](#record-of-the-lua-version) again (about 2 minutes) |
| `pnpm run create:busy-save` | Creates [a save in which the mod has much to do](#busy-save) (under 1 minute) |
| `pnpm run benchmark` | [Compares the speed](#benchmark) of today's code with the Lua version (about 80 seconds, and half a minute more when it must create the save first) |
| `node tooling/test-factorio.ts run "TypeScript.in"` | Builds the mod and runs one group of tests. The text is a Lua pattern, so write `.` for a space |
| `pnpm run test:watch` | Builds the mod and runs the runtime tests, again after each saved change. A build that fails prints its errors, and the built mod keeps the old code |
| `pnpm run test:gui` | Builds the mod and runs the runtime tests with a game window |

### Stop a test run

Press Ctrl+C, also to leave the watch mode. On Linux, it is enough to end only the command, for example with `kill <pid>` for the process `node tooling/test-factorio.ts`: the build, FactorioTest and the game end with it. The last line of the command is then `Tests: stopped, no result`, and its exit code is 1. `pnpm run test:coverage` and `pnpm run test:branches` stop in the same way.

Nothing can pass on `kill -9`. Then the tests go on until their end, and in the watch mode, FactorioTest goes on until you end it. On Windows, ending only the command does not end the game, and in WSL with the Factorio of Windows, this is not certain. Nobody tried a stop on these two systems yet.

A game that hangs can stay after Ctrl+C or after you close the terminal, because FactorioTest gets the signal too and can end first. Then nothing connects the game with the command any more. Look for a process with the name `factorio`, and end it.

A stop during the build can leave a folder `dist/squirrel_madness.new-*`. A later build deletes it when it is a day old.

### Lines in error messages

The commands that run tests build with `--tests`, the option `sourceMapTraceback` of TypeScriptToLua. `pnpm run build` and `pnpm run package` do not, because a release does not need it.

- **An error in a test**, also while a test file loads or in a handler of an event that the test raises, names the TypeScript file and line.
- **An error that stops the game** names the generated Lua file and line, for example while the mod loads or in an event during a tick. Factorio writes this message itself, and the option cannot change it. Use `pnpm run translate-error`.

When several TypeScript lines became one Lua line, both usually name the first of them. So when the line looks right, read the whole statement. For a call of `super`, an error in a test can name the line of the `class` instead, because TypeScriptToLua writes that line into the build.

For a field after a call over several lines, such as `}).stocked_feeders`, `pnpm run translate-error` usually names the last argument of the call. The error is then often that the call returned nil.

`pnpm run translate-error` prints the errors of a log with the TypeScript lines, for example `src/scripts/util/nearest.ts:21`. Lines of Lua files that are not ported, and of other mods, stay as they are.

| Command | What it reads |
|---|---|
| `pnpm run translate-error` | The log of the last test run, `../.factorio-test/factorio-current.log` |
| `pnpm run translate-error <file>` | Another log, or a file with a message. Without the test tools, the game writes `factorio-current.log` to `%APPDATA%\Factorio` on Windows and to `~/.factorio` on Linux. In WSL, the folder of the Windows game is `/mnt/c/Users/<name>/AppData/Roaming/Factorio` |
| `pnpm run translate-error -` | A message that you paste. Then press Enter, and Ctrl+D on Linux and WSL, or Ctrl+Z and Enter on Windows |

For the last test run, the command uses the build that the game ran, also after `pnpm run test:branches`. For another log or a pasted message, it uses the build that is in `dist/squirrel_madness/` now. So translate an error before you build again:

- With a log, it warns when a file changed after the game started. When it cannot translate a line, or when the error comes from another version of the mod, it says why and ends with exit code 1.
- A pasted message has no time, so make sure yourself that the game ran this build. Builds for tests have other Lua lines than `pnpm run build`.
- For an error of a release, check out its tag and run `pnpm run build` first. The zip has the same Lua lines. With a log, the command then warns that the files changed. Ignore that.

The build uses a plugin of TypeScriptToLua, [line-printer.ts](../tooling/line-printer.ts). It starts a new Lua line at each operand of `&&`, `||`, and `? :` that is on another TypeScript line, so an error there and the [coverage](quality-gates.md#typescript-code) name the right line.

When the build fails, no test starts. The build also fails when a [migration](old-saves.md) needs a module or a function that does not exist. `pnpm run check:crap`, `pnpm run test:branches`, and the mutation tests build the mod too. They measure both languages: see the [branch coverage](quality-gates.md#branches-of-typescript-code) and the [mutation tests](quality-gates.md#mutation-tests-of-the-typescript-modules).

### Node tests of the built mod

Some tests in `tools/tests/` check our files without the game, for example that each tip has a text. They read the built mod through [built-mod.js](../tools/tests/built-mod.js), so it does not matter whether a prototype is written in Lua or TypeScript. `pnpm run test:node`, `pnpm run check:crap:node`, and the mutation tests of the Node scripts build the mod first. In WSL with a Windows `factorio.exe`, the last two build with the Node.js of Windows.

A single test file does not build: `node --test tools/tests/tips-locale.test.js` reads the last build, and stops only when there is none. It does not notice an old build, so run `pnpm run build` before it.

Write `name` directly after `type` in a prototype. A test that searches for names stops when it finds another order.

### Debug TypeScript code

First [set up the debugger](../README.md#get-the-factorio-debugger-running). Factorio has its own debugger, and the VS Code extension only starts it. It does not know source maps. So a breakpoint in a file in `src/` never stops, and the debugger shows the generated Lua code.

Set the breakpoint in the generated file instead. It has the same path in `dist/squirrel_madness/`: for `src/scripts/util/position.ts`, open `dist/squirrel_madness/scripts/util/position.lua`.

- **Find the Lua line:** search for the name of the function or variable. The names and the order of the code stay the same. `if (accept(center)) return center;` becomes `if accept(center) then`.
- **Find the TypeScript line** of a Lua line: start `pnpm run translate-error -`, and paste for example `__squirrel_madness__/scripts/util/position.lua:17`.
- **Variables** have their TypeScript names. Names that start with `____` come from the compiler. Lists start at 1.
- **After a change in `src/`**, start the debugger again. It builds the mod first, and the Lua lines can move, so check your breakpoints.

The same holds for modules that are still Lua: set the breakpoint in `dist/squirrel_madness/`, not in `squirrel_madness/`. There the lines are the same. Never edit a file in `dist/`, because the next build replaces it.

When the line is hard to find, or moves with each change, write a temporary `debugadapter?.breakpoint();` into the TypeScript code. `typed-factorio` declares it. The game stops there, in the generated Lua file. The list of calls shows `breakpoint` at the top, and your function below it. Without the debugger, the line does nothing. Delete it before you commit.

## Rules

- A file exists in Lua or in TypeScript, never in both. The build stops otherwise.
- Import a module that is still Lua by its Lua name, for example `scripts.squirrels.debug`, and declare what you use in [lua-modules.d.ts](../src/types/lua-modules.d.ts). Declare a test helper that is still Lua, for example `tests.squirrels.field`, in [lua-test-helpers.d.ts](../src/types/lua-test-helpers.d.ts). The compiler cannot compare these files with the Lua code, so read the Lua code first.
- Declare a Lua library of Factorio that `typed-factorio` does not describe, such as `math2d`, in [factorio-lualib.d.ts](../src/types/factorio-lualib.d.ts), and add its name to `noResolvePaths` in [tsconfig.json](../src/tsconfig.json). For the data stage, also add the file to `include` in `tsconfig.data.json`.
- The build registers each file `src/tests/**/*_test.ts`, after the tests that are still Lua. Do not add it to `scripts/tests.lua`.
- Prepare the places of a test with [scene.ts](../src/tests/scene.ts), and read the messages to players with [player_messages.ts](../src/tests/player_messages.ts). Tests that are still Lua load them as `tests.scene` and `tests.player_messages`.
- Import another package only through `scripts/<name>/module`, or `scripts/<name>/debug` for its debug functions. [Imports of packages](#imports-of-packages) has the exceptions.
- In `tooling/`, Node only removes the types. So imports need the ending `.ts`, and `enum` is an error.

## Port a module

The example is [position.ts](../src/scripts/util/position.ts) with [its test](../src/tests/util/position_test.ts).

1. Write the module to the same path in `src/`, for example `src/scripts/util/position.ts`. Keep the names of the functions and fields, so that the Lua code that uses the module does not change. Export each function and type with `export` where it is declared, and import other ported modules by a relative path.
2. Write the test to the same path in `src/tests/`, with the same names of `describe` and `it`, and the same expected results.
3. Delete the Lua module, its Lua test, the line of the test in `squirrel_madness/scripts/tests.lua`, and the declaration of the module in `lua-modules.d.ts` or `lua-test-helpers.d.ts`. In `tools/crap-baseline.json` and `tools/mutation-baseline.json`, delete its entries. The new module needs a [new mutation score](quality-gates.md#baseline-of-the-mutation-scores), because the tools for the two languages make different changes.
4. Run the checks that [AGENTS.md](../AGENTS.md#testing) names for a change to Lua code and for a change in `src/`. `pnpm test` [compares the names of the tests](#compare-the-names-of-the-tests): none may be missing.

Where the types do not fit the Lua code:

- **Fields of Factorio that are `readonly`:** to set one in a table that Lua code passes, as [nearest.ts](../src/scripts/util/nearest.ts) does, assign the table to a variable whose type has the field without `readonly`. This needs no `as`.
- **Several results:** return `$multi(…)` with the type `LuaMultiReturn<[…]>`. A caller writes `const [first] = f()`, also when it needs only the first result.
- **Stand-ins for game objects in tests:** create them in one small function with `as`, and turn off the lint rule `no-unsafe-type-assertion` for that line, as [technologies_test.ts](../src/tests/util/technologies_test.ts) does.
- **Integers:** write `uint32`, not `uint`, and `int32` when the number can be negative, such as the coordinate of a region. Both type checks know them.
- **Texts with numbers:** a template such as `` `${x},${y}` `` calls `tostring()` for each number. In code that runs often, use a `LuaConcat`, as `region_key()` in [math.ts](../src/scripts/regions/math.ts) does. It becomes `..`.

### Compare the names of the tests

`pnpm test` ends with `pnpm run check:test-names`. It fails when a test of the [Lua version](#record-of-the-lua-version) is missing, or passed there and does not pass now. The name consists of the texts of `describe` and `it`. The file does not count, so a ported test with the same texts needs no entry.

When another test replaces an old one, for example after modules were merged, add both names to `tools/replaced-tests.json`. The new test must cover the same behavior, exist, and pass:

```json
{ "old describe > old test": "new describe > new test" }
```

The check refuses a run of selected tests, a run with a game window, and a run that started before the last change in `src/` or `squirrel_madness/`. Run `pnpm test` again then.

### Record of the Lua version

`tools/lua-record.json` describes the commit `c6a10cc` (tag `lua-final`), the last one in which all utility modules were Lua. It holds the result of each runtime test. For each module and package it also holds the numbers of lines, branches and functions, how many of them the tests covered, and the CRAP scores: their sum, the highest one, and how many are above the limit. Only lines inside functions count, as in the [CRAP check](quality-gates.md#crap-check). A file directly in `scripts/` counts as a module without a package. To compare merged modules, add up their numbers. Never average percentages.

`pnpm run record:lua` creates the file again, with the commands of that commit in two new checkouts in `../.lua-version/`. When something fails, it changes nothing and keeps the checkouts, so that you can look at them. Never edit the file by hand.

### Busy save

`pnpm run create:busy-save` writes `dist/busy-save-<version>.zip`, on which the script time of the Lua version and of today's build can be compared. It is not in the repository, because the command creates the same save each time, as long as Factorio, the package `factorio-test-cli` and the script stay the same. The version in the name changes with them.

1. The Lua version of the mod plays the game that becomes the save. [create.lua](../tooling/busy-save/create.lua) builds the world and makes things happen. It runs inside a copy of the mod, so the save needs no other mod.
2. The Lua version and today's build load the save and play 10,000 ticks. [measure.lua](../tooling/busy-save/measure.lua) counts the contents before and after, and measures the time of all event handlers of the mod.
3. The command writes the save when nothing is missing in it, the squirrels are still busy at the end, and no game had an error. Otherwise it changes nothing, and keeps the folder in `../.lua-version/`, so that you can look at it.

The times that the command prints are not a comparison, because both games run at the same time. Use the [benchmark](#benchmark). Do not measure with the option `--benchmark` of Factorio: no player is connected there, so the squirrels sleep.

### Benchmark

`pnpm run benchmark` measures the script time per tick on the [busy save](#busy-save), with the Lua version and with a new build of today's code. Today's code may be at most 10 % slower. It also measures the periodic refresh of the regions on its own, the handler of `on_nth_tick(600)`. Run it after you port the regions or a later package, and before the [switch](https://github.com/Xemrox/SquirrelTrouble/issues/2).

**Nothing else may run on the machine at the same time**, no tests, no build and no other game. The command stops when it finds another Factorio, and no result is a pass when other programs use the processors between its games. It cannot see everything, so close them yourself.

It plays 12 rounds. Each one is a game of 1,000 ticks with each version, one after the other, and the first version changes each round. The command compares the two games of a round, because the speed of a machine can change by 20 % within minutes. Many short games give a more exact result than a few long ones in the same time.

- **Difference:** the median of the 12 differences, so single disturbed games do not count.
- **Range:** the true difference is in it with the certainty that the output names. The more the times vary, the wider it is. On our cloud machine, it reached up to 6 % from zero, and two equal versions differed by up to 2.5 %. So do not read more into a smaller difference.
- **Periodic refresh:** its time in ms per call. In 1,000 ticks it runs only twice, about 0.1 % of the script time, so a much slower one would not show there. So each game calls it 300 times more after the ticks, each time with all regions waiting for an update. It is too slow when its whole range is above 10 %. When 10 % is inside its range, a warning says so, and only the time per tick decides. The regions themselves are computed in `on_tick`.
- **Names:** the commit and the fingerprint of each mod that the game loaded, and whether today's code has changes that are not committed. Files that Git ignores count too, because the build copies them.

| Exit code | Meaning |
|---|---|
| 0 | The whole range of the time per tick is at most 10 %, and the refresh is not too slow |
| 1 | One of the two whole ranges is above 10 % |
| 2 | Undecided, because 10 % is inside the range or other programs were busy, or an error, or someone stopped the command. This is no pass. When it is undecided, end all other programs and measure longer, for example with `--rounds 30`. Do not repeat the short run until it passes |

A pass needs exit code 0 **and** the line `Result: at most 10 % slower than Lua.` When someone stops the whole group of programs, pnpm can end with 0 although nothing was compared.

To check the benchmark itself, `pnpm run benchmark --same` compares the Lua version with itself, and `--delay 30000` adds an empty loop with 30,000 steps to each tick of a copy of the second mod. That was about 13 to 19 % on our machine, and must be too slow.

It does not measure everything. In the first 10,000 ticks of the save, of which it plays 1,000, the game calls only the handlers of `on_tick`, `on_nth_tick(600)`, `on_chunk_generated` and `on_player_changed_position`. So the handlers for building, mining, damage, death and hotkeys can become slower without a finding.

### Types for the Lua code

Lua code that uses a ported module is still checked. `pnpm run check:types` runs [lua-types.ts](../tooling/lua-types.ts), which writes the types of all exports to `dist/lua-types/`, where EmmyLua reads them. When the editor shows old types, run `node tooling/lua-types.ts`.

- Do not give a type the name of a type of Factorio, such as `LuaEntity`. The Lua type check would merge both without a finding, so `pnpm run check:types` stops at the name. It reads the names from the types that it generates for our version of Factorio. EmmyLua itself reports two types of our own with the same name, as `duplicate-type`.
- Write the types of all parameters and results of an exported function, and export the types that it uses. A type that `lua-types.ts` cannot translate stops the check, because a mistake in the Lua code would stay hidden otherwise. Then use a simpler type, or extend `lua-types.ts` and its test. Never replace the type by `any`.
- After `if not f(a) then return end`, Lua code can use `a` without a finding when the parameter is `a: B | undefined` and the result type of `f` is `a is B`, with the same `B`. `lua-types.ts` refuses every other `is`. Such a function returns `true` or `false`, never `undefined`. It is only for a check that `a` exists. When the result is false, TypeScript assumes that `a` is no `B` at all, so in a chain of `else if` with the same value, use `boolean`. The example is `is_supported_surface()` in [world.ts](../src/scripts/habitat/world.ts).
- An exported constant is copied with its value, for example `M.region_tile_span = 64`. So the Lua type check finds a misspelled name in `constants.names`, too. `lua-types.ts` knows numbers, texts, `true` and `false`, lists, objects, calculations with `+`, `-`, `*` and `/`, and other constants of the same file. It stops at an object inside another object or list, because the Lua type check would not find a misspelled field there. The example is [constants.ts](../src/scripts/constants.ts).
- Write the type of a constant when `lua-types.ts` cannot copy the value, when code looks up any text in it (`Record<string, true>`), or when a test changes it (`boolean`). Then the Lua type check uses only this type, and does not find a misspelled key in a `Record`. The same holds for a field of an element that Lua code reads by its index from a list of objects, for example `t.list[1].nope`, but not in a loop with `ipairs` or `pairs`. Write `as const` after each other object or list, so that TypeScript knows the exact names.
- Lua code can call a function by a word that TypeScript reserves, such as `lifecycle.new(…)`. Then write `function create(…)` and `export { create as new };`, as [lifecycle.ts](../src/scripts/selection/lifecycle.ts) does. `lua-types.ts` accepts this form only for such a word.
- To pass on the functions of an object, as [feeder.ts](../src/scripts/selection/feeder.ts) does with its view, export each one as a constant with its type: `export const clear: (this: void, player_index: uint32) => boolean = view.clear;`. Without `this: void`, the build stops.
- To pass on a whole module, as [module.ts](../src/scripts/selection/module.ts) does with the views of the selection, import it with `import * as feeder from "./feeder"` and write `export { feeder };`. Lua code then calls `selection.feeder.clear(…)`. `lua-types.ts` does not accept another name for it.
- A function that takes any number of values, such as `set_up(...new_places: MapPosition[])` in [scene.ts](../src/tests/scene.ts), needs a list as the type of the last parameter.
- An exported interface can extend others by their plain names. `Partial<Region>` works for a type with a name, and a `LuaMap` becomes a `table`. So does `object`, for a table whose fields differ. The Lua type check does not know its fields. A type directly in `defines`, such as `defines.direction`, keeps its name.
- An `interface` becomes a `---@class`: a function that takes it accepts only a value of this class. A `type` with fields becomes an `---@alias`: it accepts every table with the same fields. Choose the one that the Lua module had. For example, Lua code passes an `Area` to functions of Factorio that expect a `BoundingBox`, so `Area` is a `type`.

### Prototypes

The example is [recipes.ts](../src/prototypes/recipes.ts) with [its test](../src/tests/prototypes/recipes_test.ts). The steps are the same, with these differences:

- Name the type of the prototypes: `data.extend<RecipePrototype>([...])`, with `import type { RecipePrototype } from "factorio:prototype"`. Without the type, the compiler accepts a misspelled field, so the linter reports it. For a list with several types, write `<RecipePrototype | ItemPrototype>`.
- Write the prototypes directly in this list, or give each variable and each result of a function its type: `const recipe: RecipePrototype = {…}`. The compiler accepts a misspelled field in an object from elsewhere, for example from `map()`, and in `{…} as RecipePrototype`. Then only the [check of the game](prototype-guidelines.md#data-stage) finds it.
- To change a copy of a prototype of the base game, as [entities.ts](../src/prototypes/entities.ts) does, copy it with `table.deepcopy(data.raw.container["wooden-chest"])` after a check that it exists. The copy keeps its type, so a misspelled field is an error. Write `= undefined` to remove a field. Where a field can be an object or a list, ask for the inner field first: `"action_delivery" in action`.
- Declare a global that the game has only in the data stage, such as `grams` or `util`, in [data-globals.d.ts](../src/types/data-globals.d.ts), when `typed-factorio` does not know it.

## Checked mistakes

`pnpm run check:ts` also finds the mistakes that [check-lua-rules.js](../scripts/check-lua-rules.js) finds in Lua code. A finding of the linter says what to do. The compiler does not, so do this:

| Message of the compiler | What to do |
|---|---|
| `Cannot find name 'game'`, or another global of Factorio | The [stage](../src/tsconfig.runtime.json) of this file does not have it. In the settings and data stage, read `mods["<name>"]` instead of `script.active_mods`, and in the data stage `data.raw` instead of `prototypes`. Move other code to `src/scripts/`, and call it from an event. At runtime, read `prototypes` instead of `data.raw`, and `script.active_mods` instead of `mods` |
| `Property 'global' does not exist on type 'SettingsGlobal'` | The data stage has only `settings.startup`. Read the other settings in `src/scripts/` |
| `Cannot assign to 'active' because it is a read-only property` | Write `disabled_by_script` instead: `true` freezes the entity, `false` releases it |
| A key does not exist on the type of `storage` | Add the key in the [storage module](#types-of-the-storage). Otherwise it is nil in a new game and in old saves. A key that `ensure()` removes is always nil in `src/scripts/` |

Each file in `src/` belongs to one stage: `settings*.ts`, `data*.ts` and `prototypes/`, `tests/`, and everything else to the runtime stage.

Our own lint rules are in [lint-rules.ts](../tooling/lint-rules.ts), with the prefix `mod/`. To add one, write it there, turn it on in [.oxlintrc.json](../.oxlintrc.json), and add an entry to `RULES` in [lint-rules.test.ts](../tooling/tests/lint-rules.test.ts). First look for a rule of oxlint or a type error that finds the mistake.

A comment that hides findings must be exact: `// @ts-expect-error` with a reason, or `// oxlint-disable-next-line` with the name of the rule. `@ts-ignore`, `@ts-nocheck`, and a comment without the name of a rule are errors.

No check finds these forms, so avoid them: a method of `script` or `game` through a variable (`script[name]`), a function that runs while the file loads and uses the game inside, also in `pcall` or `sort`, and an entity in a variable whose type has `active` without `readonly`.

### Imports of packages

A package is a folder in `scripts/`, except `util/`, which holds single modules. The rule `mod/package-interface` allows an import of the inside of a package only in the package itself and in its tests in `tests/<name>/`. This also applies to `import type`. So declare a type that other packages need in `module.ts`, and let the inner modules read it with `import type`.

- **A module that is still Lua** is imported by its Lua name. Once it is TypeScript, the linter refuses the Lua name, and the import needs a relative path.
- **The exceptions** are in `INNER_IMPORTS` in [lint-rules.ts](../tooling/lint-rules.ts). `pnpm run test:tooling` fails when code in Lua or TypeScript uses the inside of another package and is not in the list, also by a Lua name, and when an entry is not used any more. The list has two kinds of entries:
  - **Named by a spec.** Add a new entry only when a spec names it.
  - **From the Lua code before the port.** Six uses in tests are named by no spec. They are there because the [first step of a port](https://github.com/Xemrox/SquirrelTrouble/issues/2) keeps the structure. The second step of the imported package removes them. Do not add more of them.

### Types of the storage

[storage.ts](../src/scripts/storage.ts) declares `storage`, and names every stored key. The linter accepts a declaration only there and in `src/types/storage.d.ts`.

- **A new key** needs its type in `StoredTables` or `StoredNumbers`, and a line in `TABLES` or `NUMBERS`. When one of the two is missing, or when the function that drops the entries of a deleted surface does not fit the table, it is a type error. Write each name directly into `TABLES`, `NUMBERS` and `REMOVED`, because [check-lua-rules.js](../scripts/check-lua-rules.js) reads them there for the Lua code.
- **A key that `ensure()` removes** has no type. Only a test or a migration needs one. It uses `// @ts-expect-error` with the reason, or `const stored: Record<string, unknown> = storage`.
- **Shapes:** the types say what saves hold today. A field is optional when some saves lack it. A change needs a [migration](old-saves.md).
- **Tables with ids or texts as keys** are a `LuaMap`, or a `LuaSet` when each value is `true`. Read them with `storage.squirrels.get(id)`. Both are plain tables in Lua, their keys stay the same numbers, and TypeScript finds a key of the wrong kind. `delete` on a `Record` is slower, because it calls a helper of TypeScriptToLua. Only a list without gaps is an array.
- **The types of stored data stay in `storage.ts`**, also after the port of the module that owns the data. When you port that module, add `export` to its types there, and import them in the module with `import type`. Until then they have no `export`, because the Lua type check would find two classes with the same name. A ported module that needs such a type before then reads it from `storage` under the same name, without `export`, as [waves.ts](../src/scripts/retaliation/waves.ts) does with `Incident`.

## Traps

`pnpm run check:ts` finds the first four, and circular imports.

- **Conditions:** in Lua, `0` and `""` count as true. So compare numbers and strings: `count > 0`, not `count`.
- **`Map` and `Set`:** they are slow in Lua, and have a metatable, which a save does not keep. Use `LuaTable`, `LuaMap`, or `LuaSet`, which become plain tables.
- **Exported variables that change:** a module that imports the variable can keep the old value. Export a function that returns it.
- **The value of `??=`, `||=`, and `&&=`:** when code uses it, as in `const list = (find(id).list ??= [])`, the compiler runs the left side twice, so `find` runs twice. Write the assignment as a statement of its own, without brackets around it, and read the value after it.
- **Imported fields that change:** `import { a } from "scripts.b"` or `from "./b"` copies `a` once. When Lua code or a test sets the field later, for example `constants.debug_squirrel_selection_overlay` or `relocation.find_destination`, the copy keeps the old value, and no check finds it. For such a module, write `import * as b` and use `b.a` at each place. A test that sets such a constant first assigns the module to a variable with a type: `const changeable: { a: boolean } = b`. A function needs `this: void` in this type, for example `{ f: (this: void, name: string) => number }`. Otherwise the replacement gets its arguments shifted by one, and no check finds it. [coverage_test.ts](../src/tests/feeders/coverage_test.ts) is the example.
- **Circular imports:** they crash while the mod loads. Only `import type` may form a circle, because it does not reach the Lua code.
- **Lists:** they start at 0 in TypeScript and at 1 in Lua. The compiler changes the index of an array, but not a number that you store or pass to Lua code. A list with gaps needs `LuaTable`.
