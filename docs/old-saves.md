# Changing Old Saves — squirrel_madness

How new or repaired data reaches a save that already exists. First read `auxiliary/data-lifecycle.html` in the [local docs](lua-guidelines.md#looking-up-the-api): it says when each handler and migration runs. To rename a prototype, read `auxiliary/migrations.html`.

- `on_configuration_changed` does not run when only Lua code changed. To test changed code in that handler with an existing save, raise the version in `info.json`.
- When a repair must reach every existing save, add a migration:
  1. Write `src/migrations/<date>-<what it does>.ts`, as the files there do. The build makes a Lua file with the same name from it. A JSON migration has no code, so it goes to `squirrel_madness/migrations/`. Import only the `module` file of a package: the older files that import other files are exceptions in [lint-rules.ts](../tooling/lint-rules.ts).
  2. Add the name of the built file, with the ending `.lua` or `.json`, to the list in [migrations.test.js](../tools/tests/migrations.test.js).
- Never rename or delete a migration that players have. A save remembers the names of the files that ran, so the game runs a renamed file again, and that can delete data. `pnpm run test:node` compares the names in the built mod with the list.
- A Lua migration alone does not trigger `on_configuration_changed` in 2.1.28, although the API docs say so. Call what you need, for example `ensure()`, in the migration itself. A JSON migration does trigger it.
- A JSON migration does not change a prototype name that the mod stores as a string. Change it in a Lua migration, because the game raises an error for a search with an unknown name.
- A JSON migration does not reach exported blueprint strings: on import, the game leaves out entities with an old name.
- No runtime test runs a migration. So the build reads the Lua code of all migrations in the built mod, and fails when one loads a module that does not exist, or uses a function that the module does not have. When you rename or remove such a function, change the migration too. [check-migrations.ts](../tooling/check-migrations.ts) also fails for what it cannot follow. So in a migration, call the functions of an imported module directly, and in a module that is still Lua, write these functions into its table outside of conditions, loops, and functions. The check knows only the files of our mod, so a Lua library of Factorio such as `math2d` counts as missing.
