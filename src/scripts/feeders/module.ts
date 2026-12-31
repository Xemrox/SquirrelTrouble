import type { LuaEntity, LuaSurface, MapPosition, uint32, uint64 } from "factorio:runtime";
import * as constants from "../constants";
import { handlers_of, named, tell_builder, type EntityKind } from "../entity_kinds";
import type { Handlers } from "../event_binding";
import * as regions from "../regions/module";
import type { FeederRecord } from "../storage";
import * as position_util from "../util/position";
import * as coverage from "./coverage";
import * as inventory_ops from "./inventory";
import * as nut_overlay from "./nut_overlay";
import * as records from "./records";

// The functions themselves, so that a call through this module costs nothing more.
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

export function is_feeder_entity(entity: LuaEntity | undefined): boolean | undefined {
  return entity && records.is_feeder(entity);
}

export function register(entity: LuaEntity | undefined): FeederRecord | undefined {
  if (!(entity && records.is_feeder(entity))) return undefined;

  regions.mark_dirty(entity.surface.index, entity.position);
  return records.upsert_record(entity, inventory_ops.get_nut_count(entity));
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

export const kind: EntityKind = {
  matches: named(constants.feeder_entity_names),
  built(feeder, event) {
    register(feeder);
    tell_builder(event, "message.squirrel-madness-feeder-placed");
  },
  removed: unregister,
  cloned: register,
  moved(feeder, event) {
    register(feeder);
    regions.mark_dirty(event.old_surface_index, event.old_position);
  },
};

export const handlers: Handlers = { events: handlers_of(kind) };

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

        const [, changed_visual] = records.sync_entity(entity);
        if (changed_visual) changed += 1;
      }
    }
  }

  return changed;
}

export interface FeederOverlayState {
  name: string;
  nut_count: uint32;
  stocked: boolean;
  inventory_size: uint32;
}

export function overlay_state(surface_index: uint32, position: MapPosition): FeederOverlayState | undefined {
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
