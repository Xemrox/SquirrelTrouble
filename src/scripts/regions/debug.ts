// Debug-only region access for the remote debug interface and for tests.
// Gameplay code reads regions through the report functions in
// scripts/regions/module.ts and must not require this file: these functions
// skip the refresh queue.

import type { LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import type { Region } from "../storage";
import type { RegionReport } from "./factors";
import * as regions from "./module";
import * as recompute from "./recompute";
import * as store from "./store";

/** Recomputes the region at position now, even when it is clean, and returns its report. */
export function force_recompute_at_position(surface: LuaSurface, position: MapPosition, tick?: uint32): RegionReport {
  const coord = store.position_to_region_coord(position);
  return regions.serialize(recompute.recompute_region(surface, coord.x, coord.y, tick));
}

/** Returns the stored region record at position, including its event lists. */
export function get_raw_region_at_position(surface: LuaSurface, position: MapPosition): Region {
  const coord = store.position_to_region_coord(position);
  return store.get_or_create(surface.index, coord.x, coord.y);
}
