# TypeScript — squirrel_madness

Factorio runs only Lua, so two compilers read our code: `tsrs`, written in Rust, checks the types, and TypeScriptToLua writes the Lua. TypeScriptToLua needs `typescript` in exactly version 6.0.2, so do not update that package alone.

The rules for the API of the game are in [factorio-guidelines.md](factorio-guidelines.md).

## Commands

They work on Windows, WSL, and Linux, after the [setup](../README.md#setup). [AGENTS.md](../AGENTS.md#checks) says which checks a change needs.

| Command | What it does |
|---|---|
| `pnpm run build` | Creates the mod in `dist/squirrel_madness/` from `src/` and `squirrel_madness/` |
| `pnpm run build:watch` | Builds, and builds again after each saved change |
| `pnpm run package` | Builds the mod in a folder of its own, and packs it as `dist/squirrel_madness_<version>.zip` for a [release](release-checklist.md) |
| `pnpm run check:ts` | Checks types, lint rules, and format |
| `pnpm run format` | Formats the code |
| `pnpm test` | Runs `test:node`, all runtime tests with the built mod, and `check:test-names` |
| `pnpm run test:node` | Builds the mod, and runs the [Node tests](#node-tests-of-the-built-mod) |
| `pnpm run test:tooling` | Tests the tools in `tooling/` |
| `node tooling/test-factorio.ts run "incidents"` | Builds the mod, and runs the runtime tests whose names match the text. It is a Lua pattern, so write `.` for a space |
| `pnpm run test:watch` | Builds the mod and runs the runtime tests, again after each saved change |
| `pnpm run test:gui` | Runs the runtime tests with a game window |
| `pnpm run translate-error` | Shows the [TypeScript lines](#lines-in-error-messages) of the error that stopped the game in the last test run |

### How the build works

1. It copies `squirrel_madness/`, which holds all files that are not code, such as graphics, sounds and locale, to a new folder in `dist/`.
2. TypeScriptToLua writes a Lua file there for each file in `src/`. A type error or a warning stops the build.
3. It adds each test file `src/tests/**/*_test.ts` to the list of tests. So you register no test yourself.
4. It checks that the [migrations](old-saves.md) use only what exists.
5. Only when all of this worked, it changes `dist/squirrel_madness/`. Factorio loads the mod from there. Never edit a file in `dist/`, because the next build replaces it.

When the build fails, no test starts. In the watch modes, the built mod keeps the old code. A build that was stopped can leave a folder `dist/squirrel_madness.new-*`, which a later build deletes when it is a day old.

### Stop a test run

Press Ctrl+C. On Linux, `kill <pid>` of the process `node tooling/...` also works: the build, FactorioTest, and the game end with it. A `kill` of `pnpm` can do nothing, because some installations of pnpm do not pass it on. Nothing can pass on `kill -9`, and on Windows, and maybe in WSL, ending only the command does not end the game. Nobody tried a stop on these two systems yet. When a game stays, look for a process with the name `factorio`, and end it.

## Folders and imports

Each file in `src/` belongs to one [stage](factorio-guidelines.md#stages): `settings*.ts`, `data*.ts` and `prototypes/`, `tests/`, and everything else to the runtime stage. Each stage has its own `src/tsconfig.<stage>.json`, so `pnpm run check:ts` finds a global of the wrong stage. The build and the editor know the globals of all stages, and do not find it.

- `src/scripts/<name>/` is a package, and its tests are in `src/tests/<name>/`. Other packages import only its `module.ts`, or `debug.ts` for debug functions. `src/scripts/util/` holds single modules instead. The exceptions are in `INNER_IMPORTS` in [lint-rules.ts](../tooling/lint-rules.ts). Add one only when a spec names it, and remove one that nothing uses any more. `pnpm run test:tooling` finds both.
- Declare a type that other packages need in `module.ts`, and let the inner modules read it with `import type`.
- Keep the tick loop of a package in `module.ts`. Split a module by cohesive subsystem: extract the part with the fewest callers first, and let the callers use the new module directly.
- When two modules need each other, move the function to its caller or to a third module. Only when neither is possible, let the caller pass the function in.
- Declare a Lua library of Factorio that `typed-factorio` does not describe, such as `math2d`, in [factorio-lualib.d.ts](../src/types/factorio-lualib.d.ts), and add its name to `noResolvePaths` in [tsconfig.json](../src/tsconfig.json). For the data stage, also add the file to `include` in `tsconfig.data.json`. Declare a global that only the data stage has, such as `util`, in [data-globals.d.ts](../src/types/data-globals.d.ts).
- In `tooling/` and `tools/tests/`, Node only removes the types. So imports need the ending `.ts`, and `enum` is an error.
- In these two folders, name the type of what you read from JSON: `JSON.parse<{ version: string }>(text)`. Nothing compares it with the content.

## Traps

`pnpm run check:ts` finds the first five.

- **Conditions:** in Lua, `0` and `""` count as true. So compare numbers and strings: `count > 0`, not `count`.
- **`Map` and `Set`:** they are slow in Lua, and have a metatable, which a save does not keep. Use `LuaTable`, `LuaMap`, or `LuaSet`, which become plain tables.
- **Exported variables that change:** a module that imports the variable can keep the old value. Export a function that returns it.
- **The value of `??=`, `||=`, and `&&=`:** when code uses it, the compiler runs the left side twice. Write the assignment as a statement of its own, and read the value after it.
- **Circular imports:** they crash while the mod loads. Only `import type` may form a circle.
- **Imported fields that a test replaces:** `import { a } from "./b"` copies `a` once, so the copy keeps the old value. For such a module, write `import * as b` and use `b.a` at each place. The test assigns the module to a variable with a type first: `const changeable: { a: boolean } = b`. A function needs `this: void` in this type, as in [coverage_test.ts](../src/tests/feeders/coverage_test.ts). Otherwise its arguments are shifted by one.
- **Lists:** they start at 0 in TypeScript and at 1 in Lua. The compiler changes the index of an array, but not a number that you store. A list with gaps needs `LuaTable`.
- **Pass on the functions of an object:** export each one as a constant with its type, as [feeder.ts](../src/scripts/selection/feeder.ts) does with its view: `export const clear: (this: void, player_index: uint32) => boolean = view.clear;`. Without `this: void`, the build stops.
- **A function with the result type `a is B`:** when it returns false, TypeScript assumes that `a` is no `B` at all. Use it only to check that `a` exists, as `is_supported_surface()` in [world.ts](../src/scripts/habitat/world.ts) does. Otherwise use `boolean`.
- **Code that runs while the file loads:** `game`, `storage`, and `rendering` are not ready. The linter does not see it when such code calls a function that uses them, also in `pcall` or `sort`.
- **Events and entities through a variable:** no check finds a method of `script` or `game` by a variable (`script[name]`), or an entity in a variable whose type has `active` without `readonly`.

How to write what Lua does in its own way:

- **Several results:** return `$multi(…)` with the type `LuaMultiReturn<[…]>`. A caller writes `const [first] = f()`, also when it needs only the first result.
- **Integers:** write `uint32`, or `int32` when the number can be negative, such as the coordinate of a region.
- **Texts with numbers:** a template such as `` `${x},${y}` `` calls `tostring()` for each number. In code that runs often, use a `LuaConcat`, as `region_key()` in [math.ts](../src/scripts/regions/math.ts) does.

### Findings of the compiler

A finding of the linter says what to do. The compiler does not, so do this:

| Message of the compiler | What to do |
|---|---|
| `Cannot find name 'game'`, or another global of Factorio | The [stage](factorio-guidelines.md#stages) of this file does not have it. In the settings and data stage, read `mods["<name>"]` instead of `script.active_mods`, and in the data stage `data.raw` instead of `prototypes`. Move other code to `src/scripts/`, and call it from an event. At runtime, read `prototypes` instead of `data.raw`, and `script.active_mods` instead of `mods` |
| `Property 'global' does not exist on type 'SettingsGlobal'` | The data stage has only `settings.startup`. Read the other settings in `src/scripts/` |
| `Cannot assign to 'active' because it is a read-only property` | Write `disabled_by_script` instead: `true` freezes the entity, `false` releases it. It has no effect on transport belts: their items keep moving, and the field still reads `false` (tried in 2.1.28) |
| A key does not exist on the type of `storage` | Add the key in the [storage module](#types-of-the-storage) |

Fix the cause of a finding. A comment that hides one must be exact: `// @ts-expect-error` with a reason, or `// oxlint-disable-next-line` with the name of the rule.

Our own lint rules are in [lint-rules.ts](../tooling/lint-rules.ts), with the prefix `mod/`. To add one, write it there, turn it on in [.oxlintrc.json](../.oxlintrc.json), and add an entry to `RULES` in [lint-rules.test.ts](../tooling/tests/lint-rules.test.ts). First look for a rule of oxlint or a type error that finds the mistake.

## Types of the storage

[storage.ts](../src/scripts/storage.ts) declares `storage`, and names every stored key. `on_init`, `on_configuration_changed`, and the periodic refresh call its `ensure()`, which adds what is missing.

- **A new key** needs its type in `StoredTables` or `StoredNumbers`, and a line in `TABLES` or `NUMBERS`. For a table, this line says how the entries of a deleted surface leave it.
- **A key that you remove** goes to `REMOVED`, so that old saves drop it. It has no type. A test or a migration that needs one uses `// @ts-expect-error` with the reason, or `const stored: Record<string, unknown> = storage`.
- **Shapes:** the types say what saves hold today. A field is optional when some saves lack it. A change needs a [migration](old-saves.md).
- **Tables with ids or texts as keys** are a `LuaMap`, or a `LuaSet` when each value is `true`. Do not use a `Record`: its `delete` is slower, because it calls a helper of TypeScriptToLua. Only a list without gaps is an array.

## Prototypes

The example is [recipes.ts](../src/prototypes/recipes.ts) with [its test](../src/tests/prototypes/recipes_test.ts). The rules of the game are in [prototype-guidelines.md](prototype-guidelines.md).

- Name the type of the prototypes: `data.extend<RecipePrototype>([...])`, or `<RecipePrototype | ItemPrototype>` for several types. Write the prototypes directly in this list, or give each variable and each result of a function its type. The compiler accepts a misspelled field in an object from elsewhere, for example from `map()`, and in `{…} as RecipePrototype`. Then only the [check of the game](prototype-guidelines.md#data-stage) finds it.
- To change a copy of a prototype of the base game, as [entities.ts](../src/prototypes/entities.ts) does, copy it with `table.deepcopy(data.raw.container["wooden-chest"])` after a check that it exists. Write `= undefined` to remove a field. Where a field can be an object or a list, ask for the inner field first: `"action_delivery" in action`.
- Write `name` directly after `type`. A Node test that searches for names stops when it finds another order.

## Tests

- [AGENTS.md](../AGENTS.md#tests) says where a test belongs.
- Test a module against real prototypes, entities, inventories, and `storage`. To reach a case that the real modules never cause, replace one function of a module for that test, and restore it in `after_each`.
- Destroy in `after_each` what `before_each` created, and reset the `storage` keys that the test uses. FactorioTest resets neither.
- Call a command of the debug remote as `remote.call(constants.mod_name, "<command>", …)`. [debug_commands.d.ts](../src/tests/debug_commands.d.ts) gives the result the type that the command has. With a misspelled command or a wrong value, the result has the type `any` instead, which the linter reports when a test stores the result or reads a field of it, but not when it goes directly into an `assert`.
- For behavior over several ticks, call `async(timeout_ticks)`, then `after_ticks(n, fn)` or `on_tick(fn)`, and `done()` at the end.
- Prepare the places of a test with [scene.ts](../src/tests/scene.ts), and read the messages to players with [player_messages.ts](../src/tests/player_messages.ts).
- Create a stand-in for a game object in one small function with `as`, and turn off the lint rule `no-unsafe-type-assertion` for that line, as [technologies_test.ts](../src/tests/util/technologies_test.ts) does.

### Node tests of the built mod

Some tests in `tools/tests/` check our files without the game, for example that each tip has a text. They read the built mod. A single test file, such as `node --test tools/tests/tips-locale.test.ts`, reads the last build and does not notice that it is old, so run `pnpm run build` before it.

## Lines in error messages

- **An error in a test**, also while a test file loads or in a handler of an event that the test raises, names the TypeScript file and line.
- **An error that stops the game** names the generated Lua file and line, for example while the mod loads or in an event during a tick. `pnpm run translate-error` prints it with the TypeScript lines.

| Command | What it reads |
|---|---|
| `pnpm run translate-error` | The log of the last test run, `../.factorio-test/factorio-current.log` |
| `pnpm run translate-error <file>` | Another log, or a file with a message. Without the test tools, the game writes `factorio-current.log` to `%APPDATA%\Factorio` on Windows and to `~/.factorio` on Linux, or to the game folder of a standalone game. In WSL, the folder of the Windows game is `/mnt/c/Users/<name>/AppData/Roaming/Factorio` |
| `pnpm run translate-error -` | A message that you paste. Then press Enter, and Ctrl+D on Linux and WSL, or Ctrl+Z and Enter on Windows |

Except for the last test run, the command reads the build that is in `dist/squirrel_madness/` now. So translate an error before you build again, and make sure that the game ran this build: builds for tests have other Lua lines than `pnpm run build`. With a log, the command warns when a file changed after the game started. For an error of a release, check out its tag, run `pnpm run build`, and ignore that warning.

When several TypeScript lines became one Lua line, the first of them is named. So when the line looks right, read the whole statement. After a call over several lines, such as `}).stocked_feeders`, it is usually the last argument, and the call returned nil.

## Debug TypeScript code

First [set up the debugger](../README.md#debugger). It does not know source maps, so a breakpoint in `src/` never stops. Set it in the generated file, which has the same path in `dist/squirrel_madness/`: for `src/scripts/util/position.ts`, open `dist/squirrel_madness/scripts/util/position.lua`.

- **Find the Lua line:** search for the name of the function or variable. The names and the order of the code stay the same.
- **Find the TypeScript line** of a Lua line: start `pnpm run translate-error -`, and paste for example `__squirrel_madness__/scripts/util/position.lua:17`.
- **Variables:** names that start with `____` come from the compiler. Lists start at 1.
- **After a change in `src/`**, start the debugger again. It builds the mod first, and the Lua lines can move, so check your breakpoints.

When the line is hard to find, write a temporary `debugadapter?.breakpoint();` into the TypeScript code. The game stops there, and the list of calls shows your function below `breakpoint`. Without the debugger, the line does nothing. Delete it before you commit.

## Comparison with the Lua version

The commit `c6a10cc` is the last one in which all utility modules were Lua. "The Lua version" means this commit. The [plan of the port](../planning/notes/typescript-port-plan-2026-12-30.md) has the reasons.

### Compare the names of the tests

`pnpm test` ends with `pnpm run check:test-names`. It fails when a runtime test of the Lua version is missing, or passed there and does not pass now. The name consists of the texts of `describe` and `it`, and the file does not count. When another test replaces an old one, add both names to `tools/replaced-tests.json`. The new test must cover the same behavior, exist, and pass:

```json
{ "old describe > old test": "new describe > new test" }
```

The check refuses a run of selected tests, a run with a game window, and a run that started before the last change of the code. Run `pnpm test` again then.

`tools/lua-record.json` holds the results of the tests of the Lua version, and the lines, branches, functions, and CRAP scores of each module. `pnpm run record:lua` creates it again (about 2 minutes), in new checkouts in `../.lua-version/`. Never edit it by hand. To compare merged modules, add up their numbers, and never average percentages.

### Benchmark

`pnpm run benchmark` compares the script time of today's code with the Lua version (about 80 seconds). No change needs it before a push: run it when you want to know whether something became slower. Today's code may be at most 10 % slower.

**Nothing else may run on the machine at the same time**, because the command cannot see everything that disturbs it. It plays 12 rounds, and each one is a game of 1,000 ticks with each version. The result is the median of the differences, and the range around it that holds the true one. Do not read more into a difference below 2.5 %, because two equal versions differed by that much.

| Exit code | Meaning |
|---|---|
| 0 | Passed, but only together with the line `Result: at most 10 % slower than Lua.` |
| 1 | Too slow: the whole range is above 10 %, per tick or in the periodic refresh of the regions |
| 2 | Undecided, or an error, or someone stopped the command. When it is undecided, end all other programs and measure longer, for example with `--rounds 30`. Do not repeat the short run until it passes |

It measures only `on_tick`, `on_nth_tick(600)`, `on_chunk_generated`, and `on_player_changed_position`. The handlers for building, mining, damage, death, and hotkeys can become slower without a finding. To check the benchmark itself, `--same` compares the Lua version with itself, and `--delay 30000` slows down today's code, which must fail.

The games start from a busy save, in which the mod has much to do. The benchmark creates it when it is missing (half a minute more), or `pnpm run create:busy-save` does. The Lua version plays it, with [create.lua](../tooling/busy-save/create.lua), and both versions must load it and keep the squirrels busy. When something is missing in it, the command keeps the folder in `../.lua-version/`, so that you can look at it.
