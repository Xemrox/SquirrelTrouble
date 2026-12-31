// A squirrel sits on a belt and rides along: it inspects the belt, or it steals from it.

import type { LuaEntity, LuaItemStack, uint32 } from "factorio:runtime";
import * as cooldowns from "./cooldowns";
import * as targeting from "./targeting";
import * as constants from "../constants";
import * as feeders from "../feeders/module";
import type { SquirrelRecord } from "../storage";
import * as belt_ops from "./belt";
import * as carrying_ops from "./carrying";
import * as feeder_visit from "./feeder_visit";
import * as modes from "./modes";
import * as movement_ops from "./movement";
import * as render_ops from "./render";
import * as state_ops from "./state";
import * as target_ops from "./target";

/**
 * Without loot, the squirrel can take any quality. Loot from a save of an older version has no quality and is normal.
 */
function loot_quality(record: SquirrelRecord): string | undefined {
  return record.carrying ? (record.carrying.quality ?? "normal") : undefined;
}

/** Another squirrel of the region can have stolen since this one set out, or a feeder now protects the belt. */
function may_steal(record: SquirrelRecord, belt_entity: LuaEntity, tick: uint32): boolean {
  if (!record.carrying && !cooldowns.theft_is_available(record, tick)) return false;

  return !feeders.find_protecting_feeder(record.surface_index, belt_entity.position);
}

/** The first loot starts the wait for the next theft. */
function take_loot(
  record: SquirrelRecord,
  entity: LuaEntity,
  item_name: string,
  count: uint32,
  quality: string | undefined,
  tick: uint32,
): void {
  const is_first = !record.carrying;
  carrying_ops.set_carrying(record, entity, item_name, count, quality);
  if (is_first) cooldowns.note_theft(record, tick);
}

/**
 * The squirrel can give back the ammo or durability of an item, but no other extra data, such as the equipment in an
 * armor.
 */
function can_be_given_back(stack: LuaItemStack): boolean {
  return !stack.item || ((stack.is_ammo || stack.is_tool) && !stack.grid);
}

/** The place of the item that a thief wants, unless it may not steal now or cannot carry the whole stack. */
function wanted_place(
  record: SquirrelRecord,
  belt_entity: LuaEntity,
  line_index: uint32,
  tick: uint32,
): belt_ops.BeltPlace | undefined {
  const item_name = record.target && record.target.item_name;
  if (item_name === undefined || !may_steal(record, belt_entity, tick)) return undefined;

  const capacity = carrying_ops.carrying_remaining_capacity(record, item_name);
  const quality = loot_quality(record);
  return belt_ops.item_place(belt_entity, line_index, (stack) => {
    const has_quality = quality === undefined || stack.quality.name === quality;
    return stack.name === item_name && has_quality && stack.count <= capacity;
  });
}

/**
 * A thief sits down on the item that it wants. Every other squirrel prefers a free place, and sits down on an item only
 * when the belt has none.
 */
function choose_place(record: SquirrelRecord, belt_entity: LuaEntity, tick: uint32): belt_ops.BeltPlace | undefined {
  const line_index = (record.target && record.target.line_index) ?? 1;
  if (record.intent === "steal") {
    return wanted_place(record, belt_entity, line_index, tick) ?? belt_ops.free_place(belt_entity, line_index);
  }

  const place = belt_ops.free_place(belt_entity, line_index);
  // Robots are about to mine the belt, so the squirrel hops off at once.
  if (place || record.carrying || belt_entity.to_be_deconstructed()) return place;

  return belt_ops.item_place(belt_entity, line_index, can_be_given_back);
}

/**
 * The squirrel takes the items in its place. Only for a thief they are loot. Every other squirrel drops them beside the
 * belt when it leaves.
 */
function sit_down(record: SquirrelRecord, entity: LuaEntity, belt_entity: LuaEntity, tick: uint32): void {
  const place = choose_place(record, belt_entity, tick);
  const stack = place && place.stack;
  const is_thief = record.intent === "steal";
  if (stack) {
    if (is_thief) {
      take_loot(record, entity, stack.name, stack.count, stack.quality.name, tick);
    } else {
      carrying_ops.hold(record, entity, stack);
    }
    stack.clear();
  }
  belt_ops.begin_belt_ride(record, entity, belt_entity, place, stack !== undefined && !is_thief);
}

/**
 * Reads record.intent, where nil means "steal", and the item and the line of record.target, so set them first. Returns
 * the current entity, because the squirrel now has its sitting variant.
 */
export function start_belt_block(
  record: SquirrelRecord,
  entity: LuaEntity,
  belt_entity: LuaEntity,
  tick: uint32,
): LuaEntity {
  const intent = record.intent ?? "steal";
  const target = target_ops.target_of(belt_entity, "belt", record.target && record.target.item_name, 1);
  target.line_index = (record.target && record.target.line_index) ?? 1;
  entity = modes.begin(record, entity, "blocking", intent, target);
  const blocking_until_tick =
    tick + (intent === "inspect" ? constants.squirrel_belt_inspect_duration : constants.squirrel_belt_block_duration);
  record.blocking_until_tick = blocking_until_tick;
  record.action_due_tick = intent === "inspect" ? blocking_until_tick : tick;
  record.next_decision_tick = tick + constants.squirrel_decision_interval;
  sit_down(record, entity, belt_entity, tick);
  movement_ops.stop_entity(entity);
  render_ops.sync_render(record, entity);
  return entity;
}

export function finish_belt_inspection(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const belt_entity = target_ops.resolve_target_reference(record.surface_index, record.target);
  if (belt_entity) cooldowns.note_target_cooldown(belt_entity, tick);

  modes.send_home(record, entity, tick);
}

function wait_for_next_grab(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  record.intent = "steal";
  record.action_due_tick = tick + constants.squirrel_belt_grab_interval;
  movement_ops.stop_entity(entity);
}

function finish_theft(record: SquirrelRecord, entity: LuaEntity, belt_entity: LuaEntity, tick: uint32): void {
  cooldowns.note_target_cooldown(belt_entity, tick);
  modes.start_retreat(record, entity, tick);
}

function leave_protected_belt(
  record: SquirrelRecord,
  entity: LuaEntity,
  belt_entity: LuaEntity,
  feeder: LuaEntity,
  tick: uint32,
): void {
  cooldowns.note_target_cooldown(belt_entity, tick);
  if (record.carrying) {
    modes.start_retreat(record, entity, tick);
  } else {
    feeder_visit.start_feeder_visit(record, entity, feeder, tick);
  }
}

/**
 * The item is gone from the belt, for example because an inserter took it. The squirrel reaches into an underground belt
 * beside it, or walks to another belt and continues there with the full time. With loot, it does not walk to another
 * belt when its time is over.
 */
function look_for_item_nearby(
  record: SquirrelRecord,
  entity: LuaEntity,
  belt_entity: LuaEntity,
  item_name: string,
  tick: uint32,
): void {
  const report = state_ops.region_report(record.surface_index, record.region_x, record.region_y, tick);
  const replacement = targeting.find_nearby_belt_target(
    record,
    record.state,
    report,
    tick,
    entity.position,
    item_name,
    loot_quality(record),
  );
  if (replacement && replacement.entity.type === "underground-belt") {
    record.target = replacement;
    wait_for_next_grab(record, entity, tick);
  } else if (replacement && !(record.carrying && tick >= (record.blocking_until_tick ?? tick))) {
    modes.start_target_run(record, entity, replacement, "steal", tick);
  } else if (record.carrying) {
    finish_theft(record, entity, belt_entity, tick);
  } else {
    modes.send_home(record, entity, tick);
  }
}

/** Returns false when the belt has no item that the squirrel can take. */
function grab_items(
  record: SquirrelRecord,
  entity: LuaEntity,
  belt_entity: LuaEntity,
  item_name: string,
  capacity: uint32,
  tick: uint32,
): boolean {
  const count = math.min(constants.squirrel_belt_grab_amount, capacity);
  const [removed, quality] = belt_ops.remove_belt_item(belt_entity, item_name, count, loot_quality(record));
  if (removed <= 0) return false;

  take_loot(record, entity, item_name, removed, quality, tick);
  return true;
}

/**
 * One grab. Then the squirrel waits for the next grab, retreats, goes home, or visits a feeder.
 * Can replace the entity, so callers must read record.entity afterwards.
 */
export function perform_belt_theft(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const belt_entity = target_ops.resolve_target_reference(record.surface_index, record.target);
  const item_name = record.target && record.target.item_name;
  if (!belt_entity || item_name === undefined) {
    if (record.carrying) {
      modes.start_retreat(record, entity, tick);
    } else {
      modes.send_home(record, entity, tick);
    }
    return;
  }

  const feeder = feeders.find_protecting_feeder(record.surface_index, belt_entity.position);
  if (feeder) {
    leave_protected_belt(record, entity, belt_entity, feeder, tick);
    return;
  }

  // Another squirrel of the region can have stolen since this one set out.
  if (!record.carrying && !cooldowns.theft_is_available(record, tick)) {
    modes.send_home(record, entity, tick);
    return;
  }

  const capacity = carrying_ops.carrying_remaining_capacity(record, item_name);
  if (capacity <= 0) {
    finish_theft(record, entity, belt_entity, tick);
    return;
  }

  if (!grab_items(record, entity, belt_entity, item_name, capacity, tick)) {
    look_for_item_nearby(record, entity, belt_entity, item_name, tick);
    return;
  }

  // At the end of the belt, the squirrel has freed its place.
  const blocks_no_place = record.belt_ride !== undefined && record.belt_ride.placeholder_id === undefined;
  if (
    blocks_no_place ||
    carrying_ops.carrying_remaining_capacity(record, item_name) <= 0 ||
    tick >= (record.blocking_until_tick ?? tick)
  ) {
    finish_theft(record, entity, belt_entity, tick);
    return;
  }

  wait_for_next_grab(record, entity, tick);
}
