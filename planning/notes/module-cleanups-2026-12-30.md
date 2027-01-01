# Possible cleanups in the modules

From the three `todo.md` files that lay beside the Lua modules. None of them changes the behavior, and none is needed.

## `src/scripts/debug/module.ts`

1. **Get the surface in one place.** 15 commands start with `game.surfaces[surface_index]` and return when there is none. A helper could find the surface and call a function with it. Most of the commands return `undefined` without a surface, but a few return `0` and must keep that.
2. **Split the file by domain:** regions with the survey, squirrels, feeders with the habitat, and retaliation. Each part returns its own commands, and `module.ts` joins them and calls `remote.add_interface`. This also groups the commands, which are now in the order in which they were added.
3. **Let `install()` return the number of commands**, so that a test can check it without `remote.interfaces`.
4. **Done in #84, except that the debug entry point still exports `storage_feedback()`, for the tests and the count of the expiry command.** Give the command `debug_get_retaliation_feedback` a reporting function of the retaliation. It is the only code outside of the tests that needs `storage_feedback()`, which hands out the stored entries. After that, nothing exports them any more.

## `src/scripts/incidents/module.ts`

5. **Check the technology in `runtime.ts`.** `relocate_selected_squirrel()` asks whether the force has researched the relocation. When the handler of the hotkey asks this instead, the function is easier to test and to call from another place.
