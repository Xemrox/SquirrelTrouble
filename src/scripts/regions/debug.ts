// Region access only for the remote debug interface and for tests.
// Gameplay code uses scripts/regions/module.ts and must not import this file:
// these functions skip the refresh queue.

import type { int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import type { Region } from "../storage";
import * as math_ops from "./math";
import * as regions from "./module";
import type { RegionReport } from "./module";
import * as recompute from "./recompute";
import * as store from "./store";

/** Recomputes the region at position now, even when it is clean, and returns its report. */
export function force_recompute_at_position(surface: LuaSurface, position: MapPosition, tick?: uint32): RegionReport {
  const coord = store.position_to_region_coord(position);
  recompute.recompute_region(surface, coord.x, coord.y, tick);
  return regions.get_region_report_by_coord(surface, coord.x, coord.y);
}

/** Returns the stored region record at position, including its event lists. */
export function get_raw_region_at_position(surface: LuaSurface, position: MapPosition): Region {
  const coord = store.position_to_region_coord(position);
  return store.get_or_create(surface.index, coord.x, coord.y);
}

/**
 * Replaces the region with one that has these values. Every value that is not named gets its default. The region counts
 * as just calculated, so the mod uses the values as they are for constants.region_max_age ticks, or until something
 * changes the region.
 */
export function set_region(surface_index: uint32, region_x: int32, region_y: int32, values: Partial<Region>): void {
  const region = store.default_region(surface_index, region_x, region_y);
  const fields: { [Name in keyof Region]?: unknown } = region;
  for (const [name, value] of pairs(values)) {
    assert(fields[name] !== undefined, `a region has no value ${name}`);
    fields[name] = value;
  }
  region.dirty = false;
  region.last_updated_tick = game.tick;
  store.get_surface_regions(surface_index).set(math_ops.region_key(region_x, region_y), region);
}
