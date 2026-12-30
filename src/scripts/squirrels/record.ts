import type { int32, LuaEntity, LuaForce, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as belt_ops from "./belt";
import * as movement_ops from "./movement";
import * as position_ops from "./position";
import * as render_ops from "./render";
import * as stash_ops from "./stash";
import * as state_ops from "./state";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

export function is_squirrel_entity(entity: LuaEntity | undefined): entity is LuaEntity {
  return entity !== undefined && entity.valid && constants.squirrel_entity_names[entity.name] === true;
}

export function id_for_entity(entity: LuaEntity | undefined): uint32 | undefined {
  if (!(is_squirrel_entity(entity) && entity.unit_number !== undefined)) return undefined;

  return storage_ops.get_entity_squirrel_index().get(entity.unit_number);
}

export function for_entity(entity: LuaEntity | undefined): SquirrelRecord | undefined {
  const [record] = storage_ops.find_squirrel(id_for_entity(entity));
  return record;
}

export function ensure_squirrel_force(): LuaForce {
  const force = game.forces[constants.squirrel_force_name] ?? game.create_force(constants.squirrel_force_name);

  for (const [, other_force] of game.forces) {
    if (other_force.valid && other_force.name !== force.name) {
      const allied = other_force.name === "enemy" || other_force.name === "neutral";
      force.set_friend(other_force, allied);
      other_force.set_friend(force, allied);
      force.set_cease_fire(other_force, allied);
      other_force.set_cease_fire(force, allied);
    }
  }

  return force;
}

export function replace_record_entity(
  record: SquirrelRecord | undefined,
  replacement: LuaEntity | undefined,
): LuaEntity | undefined {
  if (!(record && replacement && replacement.valid && replacement.unit_number !== undefined)) return undefined;

  const old_unit_number = record.entity_unit_number;
  if (old_unit_number !== undefined) storage_ops.get_entity_squirrel_index().delete(old_unit_number);

  record.entity = replacement;
  record.entity_unit_number = replacement.unit_number;
  storage_ops.get_entity_squirrel_index().set(replacement.unit_number, record.squirrel_id);
  return replacement;
}

export function index_record(record: SquirrelRecord | undefined): void {
  if (!record) return;

  const region_entry = storage_ops.get_region_squirrel_entry(record.surface_index, record.region_x, record.region_y);
  if (!region_entry.ids.has(record.squirrel_id)) {
    region_entry.ids.set(record.squirrel_id, true);
    region_entry.count += 1;
  }

  if (record.entity_unit_number !== undefined) {
    storage_ops.get_entity_squirrel_index().set(record.entity_unit_number, record.squirrel_id);
  }
}

/**
 * Saves from before 2026-04-10 have squirrels, but not the two indexes. A squirrel whose entity is gone goes in too:
 * it leaves with its record, after its loot is dropped.
 */
export function index_all_records(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const entity = target_ops.resolve_entity_reference(record.entity);
    if (entity) record.entity_unit_number = entity.unit_number;
    index_record(record);
  }
}

export function unindex_record(record: SquirrelRecord | undefined): void {
  if (!record) return;

  const surface_index = record.surface_index;
  const region_x = record.region_x;
  const region_y = record.region_y;
  const region_entry = storage_ops.get_region_squirrel_entry(surface_index, region_x, region_y);

  if (region_entry.ids.has(record.squirrel_id)) {
    region_entry.ids.delete(record.squirrel_id);
    region_entry.count = math.max(0, region_entry.count - 1);
  }

  if (region_entry.count === 0) {
    storage_ops.get_surface_region_index(surface_index).delete(storage_ops.region_key(region_x, region_y));
  }

  if (record.entity_unit_number !== undefined) {
    storage_ops.get_entity_squirrel_index().delete(record.entity_unit_number);
  }

  stash_ops.set_record_stash(record, undefined);
}

export function remove_record(squirrel_id: uint32): void {
  const records = storage_ops.get_squirrel_store();
  const record = records.get(squirrel_id);
  if (!record) return;

  belt_ops.clear_belt_ride(record);
  render_ops.destroy_render(record);
  unindex_record(record);
  records.delete(squirrel_id);
}

export function create_record(
  entity: LuaEntity | undefined,
  home_position: MapPosition,
  region_x: int32,
  region_y: int32,
  tick: uint32,
): SquirrelRecord | undefined {
  if (!(entity && entity.valid)) return undefined;

  const squirrel_id = storage_ops.next_squirrel_id();
  const record: SquirrelRecord = {
    squirrel_id,
    entity,
    entity_unit_number: entity.unit_number,
    surface_index: entity.surface.index,
    home_position: position_ops.clone(home_position),
    region_x,
    region_y,
    state: "calm",
    mode: "idle",
    intent: undefined,
    target: undefined,
    carrying: undefined,
    destination: undefined,
    excursion_target: undefined,
    excursion_intent: undefined,
    next_decision_tick: tick,
    action_due_tick: tick,
    last_action_tick: 0,
    last_loot_name: undefined,
    stash_id: undefined,
    render_id: undefined,
    render_count_id: undefined,
    roam_step: 0,
    arrival_distance: undefined,
    blocking_until_tick: undefined,
    feeder_nibbles_remaining: undefined,
    belt_ride: undefined,
    feared_player_index: undefined,
    fear_until_tick: undefined,
    fear_position: undefined,
  };

  storage_ops.get_squirrel_store().set(squirrel_id, record);
  index_record(record);
  state_ops.get_region_activity(entity.surface.index, region_x, region_y).last_spawn_tick = tick;
  movement_ops.stop_entity(entity);
  return record;
}
