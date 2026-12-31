import type { BoundingBox, LuaEntity, LuaSurface, MapPosition, uint32, uint64 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import type { FeederRecord } from "../storage";
import * as position_util from "../util/position";
import * as coverage from "./coverage";
import type { FeederCredit } from "./coverage";
import * as inventory_ops from "./inventory";
import * as nut_overlay from "./nut_overlay";

// The functions themselves, so that a call through this module costs nothing more.
export const region_credit: (this: void, surface: LuaSurface, area: BoundingBox) => FeederCredit =
  coverage.region_credit;
export const find_protecting_feeder: (
  this: void,
  surface_index: uint32,
  position: MapPosition,
) => LuaEntity | undefined = coverage.find_protecting_feeder;
export const protection_radius: (this: void, feeder_name: string) => number = coverage.protection_radius;

function find_feeder_at(surface: LuaSurface, position: MapPosition): LuaEntity | undefined {
  return surface.find_entities_filtered({
    area: position_util.square_around(position, 0.2),
    name: constants.feeder_entity_names,
    limit: 1,
  })[0];
}

function upsert_record(entity: LuaEntity, nuts: uint32): FeederRecord | undefined {
  if (entity.unit_number === undefined) return undefined;

  const previous = storage.feeders.get(entity.unit_number);
  const record: FeederRecord = {
    surface_index: entity.surface.index,
    position: position_util.clone(entity.position),
    nut_count: nuts,
    stocked: inventory_ops.is_stocked(nuts),
    nuts_drawing: previous && previous.nuts_drawing,
  };
  storage.feeders.set(entity.unit_number, record);
  return record;
}

function is_feeder(entity: LuaEntity): boolean {
  return entity.valid && inventory_ops.is_feeder_name(entity.name);
}

export function is_feeder_entity(entity: LuaEntity | undefined): boolean | undefined {
  return entity && is_feeder(entity);
}

export function register(entity: LuaEntity | undefined): FeederRecord | undefined {
  if (!(entity && is_feeder(entity))) return undefined;

  regions.mark_dirty(entity.surface.index, entity.position);
  return upsert_record(entity, inventory_ops.get_nut_count(entity));
}

/** Takes the feeder or its unit number. */
export function unregister(entity: LuaEntity | uint64 | undefined): void {
  const unit_number = typeof entity === "number" ? entity : entity && entity.unit_number;
  if (unit_number === undefined) return;

  const record = storage.feeders.get(unit_number);
  if (record) {
    nut_overlay.remove(record);
    storage.feeders.delete(unit_number);
    regions.mark_dirty(record.surface_index, record.position);
  }
}

export function nut_count(entity: LuaEntity): uint32 {
  return inventory_ops.get_nut_count(entity);
}

/** A squirrel eats one nut. Returns false when the feeder has no nut. */
export function take_nut(entity: LuaEntity): boolean {
  if (!inventory_ops.remove_nut(entity)) return false;

  regions.mark_dirty(entity.surface.index, entity.position);
  return true;
}

export function rebuild_tracking(surface_index?: uint32): void {
  if (surface_index !== undefined) {
    for (const [unit_number, record] of storage.feeders) {
      if (record.surface_index === surface_index) {
        nut_overlay.remove(record);
        storage.feeders.delete(unit_number);
      }
    }

    const surface = game.surfaces[surface_index];
    if (!surface) return;

    for (const entity of surface.find_entities_filtered({ name: constants.feeder_entity_names })) register(entity);

    return;
  }

  for (const [, record] of storage.feeders) nut_overlay.remove(record);
  storage.feeders = new LuaMap();

  for (const [, surface] of game.surfaces) {
    for (const entity of surface.find_entities_filtered({ name: constants.feeder_entity_names })) register(entity);
  }
}

export function sync_entity(
  entity: LuaEntity | undefined,
): LuaMultiReturn<[entity: LuaEntity | undefined, changed_visual: boolean, changed_stocked: boolean]> {
  if (!(entity && is_feeder(entity))) return $multi(undefined, false, false);

  const record = entity.unit_number !== undefined ? storage.feeders.get(entity.unit_number) : undefined;
  const nuts = inventory_ops.get_nut_count(entity);
  let stocked_before = inventory_ops.is_stocked(nuts);
  if (record) stocked_before = record.stocked;

  const stocked_after = inventory_ops.is_stocked(nuts);
  const current = upsert_record(entity, nuts);
  const changed_visual = current !== undefined && nut_overlay.sync(current, entity, inventory_ops.shows_nuts(nuts));

  if (stocked_before !== stocked_after) regions.mark_dirty(entity.surface.index, entity.position);

  return $multi(entity, changed_visual, stocked_before !== stocked_after);
}

/** Returns how many feeders changed their look. */
export function sync_registered(surface_index?: uint32): uint32 {
  const unit_numbers: uint64[] = [];
  let changed = 0;

  for (const [unit_number] of storage.feeders) unit_numbers.push(unit_number);

  for (const unit_number of unit_numbers) {
    const record = storage.feeders.get(unit_number);
    if (record && (surface_index === undefined || record.surface_index === surface_index)) {
      const surface = game.surfaces[record.surface_index];
      const entity = surface && find_feeder_at(surface, record.position);

      if (!(entity && entity.valid)) {
        unregister(unit_number);
      } else {
        if (entity.unit_number !== undefined && entity.unit_number !== unit_number) {
          // Another feeder stands there now. The old one can still exist elsewhere, with the drawing.
          unregister(unit_number);
          storage.feeders.set(entity.unit_number, storage.feeders.get(entity.unit_number) ?? record);
        }

        const [, changed_visual] = sync_entity(entity);
        if (changed_visual) changed += 1;
      }
    }
  }

  return changed;
}

export interface FeederDebugState {
  name: string;
  nut_count: uint32;
  stocked: boolean;
  inventory_size: uint32;
}

export function debug_state(surface_index: uint32, position: MapPosition): FeederDebugState | undefined {
  const surface = game.surfaces[surface_index];
  if (!surface) return undefined;

  const entity = find_feeder_at(surface, position);
  if (!(entity && entity.valid)) return undefined;

  const nuts = inventory_ops.get_nut_count(entity);
  const inventory = inventory_ops.get_inventory(entity);

  return {
    name: entity.name,
    nut_count: nuts,
    stocked: inventory_ops.is_stocked(nuts),
    inventory_size: inventory ? inventory.length : 0,
  };
}
