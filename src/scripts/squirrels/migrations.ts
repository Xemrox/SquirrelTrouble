// What only the files in src/migrations/ and their tests call. Each function brings the squirrels of an old save up to date.
// Gameplay code uses scripts/squirrels/module.ts and must not import this file.

import * as belt_ops from "./belt";
import * as flee from "./flee";
import * as record_ops from "./record";
import * as stash_ops from "./stash";
import * as target_ops from "./target";

export const end_old_belt_rides: (this: void) => void = belt_ops.end_old_rides;
export const rename_flee_goals: (this: void) => void = flee.rename_flee_goals;
export const rename_old_feeders: (this: void) => void = target_ops.rename_old_feeders;

export function rebuild_indexes(): void {
  record_ops.index_all_records();
  stash_ops.index_all_stashes();
  stash_ops.recount_stash_targets();
}
