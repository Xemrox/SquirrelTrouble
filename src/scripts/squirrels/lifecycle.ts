// How a squirrel enters the world and how it leaves. Each way out has its own rule for the stolen loot.

import type { int32, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as belt_ops from "./belt";
import * as carrying_ops from "./carrying";
import * as record_ops from "./record";
import * as target_ops from "./target";

/** The position becomes the home of the squirrel. */
export function spawn(
  surface: LuaSurface,
  position: MapPosition,
  region_x: int32,
  region_y: int32,
  tick: uint32,
): SquirrelRecord | undefined {
  const entity = surface.create_entity({
    name: constants.names.squirrel,
    position,
    force: record_ops.ensure_squirrel_force(),
    create_build_effect_smoke: false,
    spawn_decorations: false,
  });
  return record_ops.create_record(entity, position, region_x, region_y, tick);
}

/** For a squirrel without a player near it. The loot goes into a stash, or on the ground when no stash can take it. */
export function put_away(record: SquirrelRecord, entity: LuaEntity): void {
  // An item from its place on a belt is no loot, so it drops there.
  belt_ops.clear_belt_ride(record);
  carrying_ops.deposit_or_spill(record, entity);
  entity.destroy();
  record_ops.remove_record(record.squirrel_id);
}

/** For a squirrel that is killed or mined. The loot drops where it was. */
export function remove_killed(record: SquirrelRecord, entity: LuaEntity): void {
  carrying_ops.spill(record, entity.surface, entity.position);
  record_ops.remove_record(record.squirrel_id);
}

/**
 * For a squirrel whose entity vanished without a removal event. LuaEntity.destroy() does not raise one unless the
 * caller passes raise_destroy, so a console command, another mod, or a deleted chunk can strand a record with loot
 * still on it. Stolen goods must be recoverable, so they drop at the home. They are lost only when the ground there
 * was deleted and no other ground is near.
 */
export function remove_vanished(record: SquirrelRecord): void {
  // An item from its place on a belt is no loot, so it drops there.
  belt_ops.clear_belt_ride(record);
  const surface = game.surfaces[record.surface_index];
  if (surface && surface.valid) carrying_ops.spill(record, surface, record.home_position);
  record_ops.remove_record(record.squirrel_id);
}

/**
 * For a surface that is gone, and for debug commands. The loot goes with the squirrel.
 * Returns whether the squirrel still had an entity.
 */
export function discard(record: SquirrelRecord): boolean {
  const entity = target_ops.resolve_entity_reference(record.entity);
  if (entity) entity.destroy();
  record.carrying = undefined;
  record_ops.remove_record(record.squirrel_id);
  return entity !== undefined;
}
