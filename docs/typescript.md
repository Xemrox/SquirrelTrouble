# TypeScript — squirrel_madness

The mod is being ported from Lua to TypeScript. The [plan](../planning/notes/typescript-port-plan-2026-12-30.md) has the reasons and the steps. Until a module is ported, its Lua file in `squirrel_madness/` is the source.

Factorio runs only Lua, so two compilers read our code: `tsrs`, written in Rust, checks the types, and TypeScriptToLua writes the Lua. TypeScriptToLua needs `typescript` in exactly version 6.0.2, so do not update that package alone.

## Commands

They work on Windows, WSL, and Linux, after `pnpm install` with Node.js 22.18 or newer.

| Command | What it does |
|---|---|
| `pnpm run build` | Creates the mod in `dist/squirrel_madness/` from the Lua code and the TypeScript code |
| `pnpm run build:watch` | Builds, and builds again after each change to a file in `src/` or `squirrel_madness/` |
| `pnpm run check:ts` | Checks types, lint rules, and format |
| `pnpm run format` | Formats the TypeScript code |
| `pnpm run test:tooling` | Tests the tools in `tooling/` |
| `pnpm test` | Runs the Node tests, builds the mod, and runs all runtime tests with the built mod |
| `node scripts/test-factorio.js run "TypeScript.in"` | Builds the mod and runs one group of tests. The text is a Lua pattern, so write `.` for a space |
| `pnpm run test:watch` | Builds the mod and runs the runtime tests, again after each saved change. A build that fails prints its errors, and the built mod keeps the old code |
| `pnpm run test:gui` | Builds the mod and runs the runtime tests with a game window |

When the build fails, no test starts. `pnpm run check:crap`, `pnpm run test:branches`, and the mutation tests still load the Lua code in `squirrel_madness/` alone, without `src/`.

## Rules

- A file exists in Lua or in TypeScript, never in both. The build stops otherwise.
- Import a module that is still Lua by its Lua name, for example `scripts.util.position`, and declare the functions that you use in [lua-modules.d.ts](../src/types/lua-modules.d.ts). The compiler cannot compare this file with the Lua code, so read the Lua code first.
- Lua code cannot require a TypeScript module while the CRAP check, the branch coverage, and the mutation tests load the Lua code alone. So these must use the built mod before the first module is ported.
- In Lua, `0` and `""` count as true. So compare numbers and strings in a condition: `count > 0`, not `count`.
- The build registers each file `src/tests/**/*_test.ts`. Do not add it to `scripts/tests.lua`.
- In `tooling/`, Node only removes the types. So imports need the ending `.ts`, and `enum` is an error.

The CRAP check, the coverage, and the mutation tests do not measure TypeScript yet.
