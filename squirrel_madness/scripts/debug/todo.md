# debug/ — cleanup TODOs

> Captured during the mechanical extraction from runtime.lua. None of these are required for the move to be correct; each is a follow-up improvement.

## High value

### 1. Avoid runtime `require()` — Factorio forbids it
- **Where:** any future edit to `src/scripts/debug/module.ts` or planned sub-modules
- **Action:** Put cross-module requires at the top of the file, not inside function bodies. If a cycle would form, restructure ownership rather than using a lazy require.
- **Why:** Factorio crashes on first invocation of any function containing an inline `require()`. Already followed in this module — listed here as a permanent constraint for future edits.

### 2. Extract `with_surface` helper to remove boilerplate
- **Where:** every `game.surfaces[surface_index]` guard in `src/scripts/debug/module.ts` that returns `nil`; a few guards return `0` and must keep that
- **Action:** Define a local helper that finds the surface, returns `nil` without one, and otherwise calls a function with it. `install` already calls `storage_lib.ensure()` before every command.
- **Why:** The guard appears about 15 times.

### 4. Split into domain sub-modules
- **Where:** `src/scripts/debug/module.ts`
- **Action:** Extract four sub-modules — `debug/regions.ts` (region/survey methods: `get_region_at_position`, `debug_resolve_survey`, `debug_get_survey_*`, `debug_show_survey_*`, `force_recompute_at_position`, `get_region_by_coord`, `debug_enqueue_active_regions`, `debug_process_region_refresh_queue`), `debug/squirrels.ts` (squirrel-state methods: `debug_spawn_squirrel`, `debug_kill_squirrel`, `debug_clear_surface_squirrels`, `debug_get_squirrel_*`, `debug_force_*`, `debug_squirrel_*`, `debug_advance_squirrel_runtime`, `debug_cleanup_empty_stashes`, `debug_refresh_*`), `debug/feeders.ts` (`debug_sync_feeders`, `debug_get_feeder_*`, `debug_show_feeder_*`, `debug_clear_feeder_*`, `seed_nut_trees_in_area`, `ensure_starting_grove`, `force_mature_all_saplings`, `force_recover_all_harvested_nut_trees`), `debug/retaliation.ts` (`debug_handle_player_step`, `debug_get_squirrel_incidents`, `debug_get_retaliation_*`, `debug_process_retaliation_*`). Keep `module.ts` as a thin aggregator that merges the four tables and calls `remote.add_interface`.
- **Why:** This is the largest extracted sub-module; the four concerns (region/survey, squirrel state, feeders/habitat, retaliation/feedback) have no intra-group coupling and mirror the domain split already used in `selection/`.

## Low value / nice-to-have

### 6. `module.install` returns nothing
- **Where:** `src/scripts/debug/module.ts`, `module.install`
- **Action:** Return the count of methods registered (e.g. `return table_size(interface_table)`) so tests can assert the interface was populated.
- **Why:** A return value lets an automated test verify that `install` ran and registered a non-zero number of methods without depending on `remote.interfaces` state.

### 7. No key grouping in the remote interface table
- **Where:** `src/scripts/debug/module.ts`, the interface table
- **Action:** After the split in item 4, each domain file returns its own method table; grouping becomes structural automatically. No manual reordering needed now.
- **Why:** Methods are currently listed in historical addition order; the split resolves this without a separate sorting pass.
