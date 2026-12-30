// How long squirrels wait: before they come back to a target, and between two thefts.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { RegionActivity, SquirrelRecord } from "../storage";
import * as state_ops from "./state";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

export function target_is_on_cooldown(entity: LuaEntity, tick: uint32): boolean {
  const until_tick = storage_ops.get_target_cooldowns().get(target_ops.target_key(entity));
  return until_tick !== undefined && until_tick > tick;
}

export function note_target_cooldown(entity: LuaEntity, tick: uint32): void {
  storage_ops.get_target_cooldowns().set(target_ops.target_key(entity), tick + constants.squirrel_target_cooldown);
}

export function forget_expired_targets(tick: uint32): void {
  const target_cooldowns = storage_ops.get_target_cooldowns();
  for (const [key, until_tick] of target_cooldowns) {
    if (until_tick <= tick) target_cooldowns.delete(key);
  }
}

function region_from_record(record: SquirrelRecord): RegionActivity {
  return state_ops.get_region_activity(record.surface_index, record.region_x, record.region_y);
}

export function theft_is_available(record: SquirrelRecord, tick: uint32): boolean {
  if (tick < record.last_action_tick + constants.squirrel_action_cooldown) return false;

  const activity = region_from_record(record);
  return tick >= activity.last_theft_tick + constants.squirrel_region_action_cooldown;
}

/** From now on, the squirrel and its region wait before the next theft. */
export function note_theft(record: SquirrelRecord, tick: uint32): void {
  record.last_action_tick = tick;
  region_from_record(record).last_theft_tick = tick;
}
