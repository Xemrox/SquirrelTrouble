import type { int32, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as living_trees from "../living_trees";
import type { TreeCounts } from "../living_trees";
import type { Region } from "../storage";
import type { Area } from "../util/position";
import * as events from "./events";
import * as factors from "./factors";
import * as math_ops from "./math";

export interface RegionCoord {
  x: int32;
  y: int32;
}

export function position_to_region_coord(position: MapPosition): RegionCoord {
  return {
    x: math.floor(position.x / constants.region_tile_span),
    y: math.floor(position.y / constants.region_tile_span),
  };
}

export function region_area(region_x: int32, region_y: int32): Area {
  const left = region_x * constants.region_tile_span;
  const top = region_y * constants.region_tile_span;

  return {
    left_top: { x: left, y: top },
    right_bottom: { x: left + constants.region_tile_span, y: top + constants.region_tile_span },
  };
}

export function region_intersects_circle(
  region_x: int32,
  region_y: int32,
  position: MapPosition,
  radius: number,
): boolean {
  const area = region_area(region_x, region_y);
  const nearest_x = math.max(area.left_top.x, math.min(position.x, area.right_bottom.x));
  const nearest_y = math.max(area.left_top.y, math.min(position.y, area.right_bottom.y));
  const dx = position.x - nearest_x;
  const dy = position.y - nearest_y;
  return dx * dx + dy * dy <= radius * radius;
}

/** A region of an old save has only some fields, until get_or_create() adds the others. */
export function get_surface_regions(surface_index: uint32): LuaMap<string, Partial<Region>> {
  const known = storage.regions.get(surface_index);
  if (known) return known;

  const created = new LuaMap<string, Partial<Region>>();
  storage.regions.set(surface_index, created);
  return created;
}

export function region_cluster_weight(region: TreeCounts): number {
  return math.max(living_trees.forest_mass(region), 1);
}

export function region_is_cluster_candidate(region: TreeCounts): boolean {
  return living_trees.forest_mass(region) >= constants.survey_cluster_min_tree_count;
}

export function ensure_region_shape(
  region: Partial<Region>,
  surface_index: uint32,
  region_x: int32,
  region_y: int32,
): Region {
  region.surface_index = region.surface_index ?? surface_index;
  region.region_x = region.region_x ?? region_x;
  region.region_y = region.region_y ?? region_y;
  factors.apply_defaults(region);
  region.last_updated_tick = region.last_updated_tick ?? 0;
  region.dirty = region.dirty !== false;
  events.ensure_lists(region);
  region.pollution_samples = region.pollution_samples ?? [];
  region.drivers = region.drivers ?? [];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the lines above have added all missing fields
  return region as Region;
}

export function default_region(surface_index: uint32, region_x: int32, region_y: int32): Region {
  return ensure_region_shape({}, surface_index, region_x, region_y);
}

export function get_or_create(surface_index: uint32, region_x: int32, region_y: int32): Region {
  const surface_regions = get_surface_regions(surface_index);
  const key = math_ops.region_key(region_x, region_y);
  const known = surface_regions.get(key);
  if (known) return ensure_region_shape(known, surface_index, region_x, region_y);

  const created = default_region(surface_index, region_x, region_y);
  surface_regions.set(key, created);
  return created;
}
