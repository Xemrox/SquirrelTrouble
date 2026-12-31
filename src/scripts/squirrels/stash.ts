import type { BoundingBox, int32, LuaEntity, LuaInventory, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { CarriedItems, ForestStash, SquirrelRecord } from "../storage";
import * as position_util from "../util/position";
import * as position_ops from "./position";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

export function set_record_stash(record: SquirrelRecord | undefined, stash_id: uint32 | undefined): void {
  if (!record || record.stash_id === stash_id) return;

  const target_counts = storage_ops.get_stash_target_counts();
  if (record.stash_id !== undefined) {
    const remaining = (target_counts.get(record.stash_id) ?? 0) - 1;
    if (remaining > 0) {
      target_counts.set(record.stash_id, remaining);
    } else {
      target_counts.delete(record.stash_id);
    }
  }

  record.stash_id = stash_id;

  if (stash_id !== undefined) target_counts.set(stash_id, (target_counts.get(stash_id) ?? 0) + 1);
}

export type AvailableStash = {
  stash_id: uint32;
  entity: LuaEntity;
  region_x: int32;
  region_y: int32;
  position: MapPosition;
};

export function available_region_stashes(surface_index: uint32, region_x: int32, region_y: int32): AvailableStash[] {
  const matches: AvailableStash[] = [];

  for (const [stash_id] of storage_ops.get_region_stash_entry(surface_index, region_x, region_y).ids) {
    const stash = storage_ops.get_surface_stashes(surface_index).get(stash_id);
    if (stash) {
      const entity = target_ops.resolve_entity_reference(stash.entity);
      if (entity) {
        matches.push({
          stash_id,
          entity,
          region_x: stash.region_x,
          region_y: stash.region_y,
          position: position_ops.clone(entity.position),
        });
      } else {
        storage_ops.get_surface_stashes(surface_index).delete(stash_id);
        storage_ops.get_region_stash_entry(surface_index, region_x, region_y).ids.delete(stash_id);
      }
    }
  }

  table.sort(matches, (left, right) => left.stash_id < right.stash_id);

  return matches;
}

function store_stash(stash_id: uint32, entity: LuaEntity, region_x: int32, region_y: int32): void {
  const surface_index = entity.surface.index;
  storage_ops.get_surface_stashes(surface_index).set(stash_id, {
    stash_id,
    entity,
    surface_index,
    region_x,
    region_y,
    position: position_ops.clone(entity.position),
  });
  storage_ops.get_region_stash_entry(surface_index, region_x, region_y).ids.set(stash_id, true);
}

export function register_stash(entity: LuaEntity | undefined, region_x: int32, region_y: int32): uint32 | undefined {
  if (!(entity && entity.valid)) return undefined;

  const stash_id = storage_ops.next_stash_id();
  store_stash(stash_id, entity, region_x, region_y);
  return stash_id;
}

/** Saves from before 2026-04-10 have stashes, but not the index by region. */
export function index_all_stashes(): void {
  for (const [surface_index, stashes] of storage.squirrel_stashes) {
    for (const [stash_id, stash] of stashes) {
      storage_ops.get_region_stash_entry(surface_index, stash.region_x, stash.region_y).ids.set(stash_id, true);
    }
  }
}

/** Counts from zero, because current saves have counts already. A record can keep the id of a stash that is gone. */
export function recount_stash_targets(): void {
  const target_counts = new LuaMap<uint32, uint32>();
  for (const [, record] of storage_ops.get_squirrel_store()) {
    if (record.stash_id !== undefined) {
      const stash = storage_ops.get_surface_stashes(record.surface_index).get(record.stash_id);
      if (stash && target_ops.resolve_entity_reference(stash.entity)) {
        target_counts.set(record.stash_id, (target_counts.get(record.stash_id) ?? 0) + 1);
      }
    }
  }
  storage.squirrel_stash_target_counts = target_counts;
}

/** The table of the surface holds the stash. */
function remove_from_surface(surface_index: uint32, stash_id: uint32, stash: ForestStash): void {
  storage_ops.get_surface_stashes(surface_index).delete(stash_id);

  const region_entry = storage_ops.get_region_stash_entry(surface_index, stash.region_x, stash.region_y);
  region_entry.ids.delete(stash_id);
  const [other_id] = next(region_entry.ids);
  if (other_id === undefined) {
    const region_key = storage_ops.region_key(stash.region_x, stash.region_y);
    storage_ops.get_surface_stashes_by_region(surface_index).delete(region_key);
  }
}

export function unregister_stash(surface_index: uint32, stash_id: uint32): void {
  const stash = storage_ops.get_surface_stashes(surface_index).get(stash_id);
  if (!stash) return;

  remove_from_surface(surface_index, stash_id, stash);
  storage_ops.get_stash_target_counts().delete(stash_id);
}

/**
 * For a stash that another mod moved. It now belongs to the given region, and keeps its id. Returns the id, or nil when the
 * mod does not know the stash.
 */
export function move_stash(
  entity: LuaEntity,
  old_surface_index: uint32,
  region_x: int32,
  region_y: int32,
): uint32 | undefined {
  for (const [stash_id, stash] of storage_ops.get_surface_stashes(old_surface_index)) {
    if (stash.entity === entity) {
      remove_from_surface(old_surface_index, stash_id, stash);
      store_stash(stash_id, entity, region_x, region_y);
      return stash_id;
    }
  }

  return undefined;
}

export function stash_can_accept(entity: LuaEntity, item_stack: CarriedItems | undefined): boolean | undefined {
  const inventory = entity.get_inventory(defines.inventory.chest);
  const stack = item_stack ?? { name: constants.names.nut, count: 1 };
  return inventory && inventory.valid && inventory.can_insert(stack);
}

export function inventory_total_count(inventory: LuaInventory | undefined): uint32 {
  if (!(inventory && inventory.valid)) return 0;

  let total = 0;
  for (const item of inventory.get_contents()) total += item.count;

  return total;
}

/**
 * True when a tree trunk sits south of this spot close enough that its canopy would draw over a stash placed here.
 * can_place_entity only tests collision boxes, which tree sprites overhang by several tiles, so a colliding-free spot can
 * still be completely hidden.
 */
function is_canopy_occluded(surface: LuaSurface, position: MapPosition): boolean {
  const area: BoundingBox = {
    left_top: {
      x: position.x - constants.squirrel_stash_occlusion_width,
      y: position.y,
    },
    right_bottom: {
      x: position.x + constants.squirrel_stash_occlusion_width,
      y: position.y + constants.squirrel_stash_occlusion_reach,
    },
  };
  return surface.count_entities_filtered({ type: "tree", area, limit: 1 }) > 0;
}

export function find_stash_position(surface: LuaSurface, origin: MapPosition): MapPosition | undefined {
  function placeable(position: MapPosition): boolean {
    return surface.can_place_entity({ name: constants.names.stash, position, force: "neutral" });
  }

  let fallback: MapPosition | undefined;

  const visible = position_util.first_in_rings(origin, constants.squirrel_stash_search_radius, (position) => {
    if (!placeable(position)) return false;

    if (is_canopy_occluded(surface, position)) {
      fallback ??= position;
      return false;
    }

    return true;
  });
  if (visible) return visible;

  // Deep forest can leave no unoccluded spot at all. A hidden stash still beats no stash, so fall
  // back to the nearest merely-placeable position rather than losing the squirrel's hoard.
  return (
    fallback ??
    surface.find_non_colliding_position(
      constants.names.stash,
      origin,
      constants.squirrel_stash_search_radius,
      0.5,
      true,
    )
  );
}

function create_stash(surface: LuaSurface, record: SquirrelRecord, origin: MapPosition): LuaEntity | undefined {
  const position = find_stash_position(surface, origin);
  if (!position) return undefined;

  const created = surface.create_entity({
    name: constants.names.stash,
    position,
    force: "neutral",
    create_build_effect_smoke: false,
    spawn_decorations: false,
  });

  if (created && created.valid) {
    set_record_stash(record, register_stash(created, record.region_x, record.region_y));
    return created;
  }

  return undefined;
}

export function ensure_stash(
  record: SquirrelRecord,
  item_stack?: CarriedItems,
  origin_position?: MapPosition,
): LuaEntity | undefined {
  const surface = game.surfaces[record.surface_index];
  if (!surface) return undefined;

  const preferred =
    record.stash_id !== undefined
      ? storage_ops.get_surface_stashes(record.surface_index).get(record.stash_id)
      : undefined;
  // Another mod can move the stash to another region. Then it belongs to the squirrels there.
  const is_in_region = preferred && preferred.region_x === record.region_x && preferred.region_y === record.region_y;
  const preferred_entity = is_in_region ? target_ops.resolve_entity_reference(preferred.entity) : undefined;
  if (preferred_entity && stash_can_accept(preferred_entity, item_stack)) return preferred_entity;

  const region_stashes = available_region_stashes(record.surface_index, record.region_x, record.region_y);
  for (const stash of region_stashes) {
    if (stash_can_accept(stash.entity, item_stack)) {
      set_record_stash(record, stash.stash_id);
      return stash.entity;
    }
  }

  const allow_overflow = item_stack !== undefined;
  if (region_stashes.length >= constants.max_stashes_per_region && !allow_overflow) {
    const oldest = region_stashes[0];
    if (oldest) {
      set_record_stash(record, oldest.stash_id);
      return oldest.entity;
    }
    return undefined;
  }

  return create_stash(surface, record, origin_position ?? record.home_position);
}

export function cleanup_empty_stashes(surface_index?: uint32): uint32 {
  let destroyed = 0;

  for (const [current_surface_index, stashes] of storage_ops.get_stashes()) {
    if (surface_index === undefined || current_surface_index === surface_index) {
      for (const [stash_id, stash] of stashes) {
        const entity = target_ops.resolve_entity_reference(stash.entity);
        if (!entity) {
          unregister_stash(current_surface_index, stash_id);
        } else {
          const inventory = entity.get_inventory(defines.inventory.chest);
          if (inventory && inventory.valid && inventory.is_empty()) {
            if (!storage_ops.get_stash_target_counts().has(stash_id)) {
              entity.destroy();
              unregister_stash(current_surface_index, stash_id);
              destroyed += 1;
            }
          }
        }
      }
    }
  }

  return destroyed;
}
