// Feeder coverage: which feeders count as stocked for region health and which
// positions a stocked feeder protects from belt theft. Leaf module: region
// recompute requires it directly, because requiring feeders.module from there
// would cycle (feeders.module -> regions.module -> recompute).

import type { BoundingBox, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import { square_around } from "../util/position";
import * as inventory_ops from "./inventory";

/**
 * The same radius for every feeder tier for now. The data-stage placement
 * visualisation reads the constant directly, because it cannot call runtime code.
 */
export function protection_radius(_feeder_name: string): number {
  return constants.squirrel_feeder_protection_radius;
}

export interface FeederCredit {
  feeder_count: uint32;
  stocked_feeders: uint32;
  stocked_feeder_credit: number;
}

export function region_credit(surface: LuaSurface, area: BoundingBox): FeederCredit {
  const feeders = surface.find_entities_filtered({ area, name: constants.feeder_entity_names });

  let stocked_feeders = 0;
  let stocked_feeder_credit = 0;

  for (const feeder of feeders) {
    if (inventory_ops.is_stocked(inventory_ops.get_nut_count(feeder))) {
      stocked_feeders += 1;
      stocked_feeder_credit +=
        constants.stocked_feeder_bonus_by_name[feeder.name] ?? constants.stocked_feeder_bonus_per_feeder;
    }
  }

  return { feeder_count: feeders.length, stocked_feeders, stocked_feeder_credit };
}

function boxes_overlap(a: BoundingBox, b: BoundingBox): boolean {
  return (
    a.left_top.x <= b.right_bottom.x &&
    b.left_top.x <= a.right_bottom.x &&
    a.left_top.y <= b.right_bottom.y &&
    b.left_top.y <= a.right_bottom.y
  );
}

function largest_protection_radius(): number {
  let largest = 0;
  for (const name of constants.feeder_entity_names) largest = math.max(largest, protection_radius(name));
  return largest;
}

/**
 * Returns the stocked feeder that protects the position, or nil. Each feeder
 * protects a square with a half-size of its own protection radius. The search
 * uses the largest radius of all feeder names, then keeps only the feeders
 * whose own square reaches the position.
 */
export function find_protecting_feeder(surface_index: uint32, position: MapPosition): LuaEntity | undefined {
  const surface = game.surfaces[surface_index];
  if (!surface) return undefined;

  const candidates = surface.find_entities_filtered({
    area: square_around(position, largest_protection_radius()),
    name: constants.feeder_entity_names,
  });

  for (const feeder of candidates) {
    const own_area = square_around(position, protection_radius(feeder.name));
    if (boxes_overlap(own_area, feeder.bounding_box) && inventory_ops.is_stocked(inventory_ops.get_nut_count(feeder))) {
      return feeder;
    }
  }

  return undefined;
}
