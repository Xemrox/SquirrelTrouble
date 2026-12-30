// The events that a region remembers, and how long each kind counts.

import type { uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { Region, RegionEvent } from "../storage";
import * as math_ops from "./math";

export type RegionEventField =
  | "tree_loss_events"
  | "squirrel_death_events"
  | "rough_handling_events"
  | "relocation_events";

const WINDOWS: Record<RegionEventField, uint32> = {
  tree_loss_events: constants.recent_tree_loss_window,
  squirrel_death_events: constants.squirrel_conflict_window,
  rough_handling_events: constants.squirrel_conflict_window,
  relocation_events: constants.squirrel_conflict_window,
};

// The loop over all regions uses the index for two lists. With a LuaTable, it is the same number in Lua.
const FIELDS = new LuaTable<number, RegionEventField>();
for (const [field] of pairs(WINDOWS)) FIELDS.set(FIELDS.length() + 1, field);

function prune(events: RegionEvent[], cutoff_tick: uint32): number {
  // Without the events that no longer count, the end of the list is empty.
  const kept: (RegionEvent | undefined)[] = events;
  let total = 0;
  let write_index = 0;

  for (const read_index of $range(0, events.length - 1)) {
    const entry = events[read_index]!;
    if (entry.tick >= cutoff_tick) {
      kept[write_index] = entry;
      write_index += 1;
      total += entry.amount ?? 0;
    }
  }

  for (const index of $range(write_index, events.length - 1)) kept[index] = undefined;

  return total;
}

/** A region from an old save can lack a list. */
export function ensure_lists(region: Partial<Region>): void {
  for (const [field] of pairs(WINDOWS)) region[field] = region[field] ?? [];
}

export function note(region: Region, field: RegionEventField, amount?: number, tick?: uint32): void {
  region[field].push({ tick: tick ?? game.tick, amount: amount ?? 1 });
}

/** Also removes the events that no longer count. */
export function recent_total(region: Region, field: RegionEventField, tick: uint32): number {
  return math_ops.round_tenths(prune(region[field], tick - WINDOWS[field]));
}

/**
 * A recompute removes old events too, but only regions near a player are recomputed.
 * The first event of a list is the oldest, so a list with a recent first event needs no call. This check runs
 * for every region, so it stands directly in the loop.
 */
export function forget_expired(tick: uint32): void {
  const cutoff_ticks = new LuaTable<number, uint32>();
  for (const index of $range(1, FIELDS.length())) cutoff_ticks.set(index, tick - WINDOWS[FIELDS.get(index)]);

  for (const [, surface_regions] of storage.regions) {
    for (const [, region] of surface_regions) {
      for (const index of $range(1, FIELDS.length())) {
        const events = region[FIELDS.get(index)];
        const oldest = events && events[0];
        if (oldest && oldest.tick < cutoff_ticks.get(index)) prune(events, cutoff_ticks.get(index));
      }
    }
  }
}
