// What a squirrel does next: when it is idle, when it arrives, and when its time for an action is over.
// All functions need a valid entity. All can replace it, so callers must read record.entity afterwards.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { SquirrelMode, SquirrelRecord } from "../storage";
import * as belt_theft from "./belt_theft";
import * as carrying_ops from "./carrying";
import * as chest_theft from "./chest_theft";
import * as cooldowns from "./cooldowns";
import * as excursion from "./excursion";
import * as feeder_visit from "./feeder_visit";
import * as flee from "./flee";
import * as modes from "./modes";
import * as position_ops from "./position";
import * as stash_ops from "./stash";
import * as state_ops from "./state";
import * as target_ops from "./target";
import * as targeting from "./targeting";

export function process_idle_decision(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  if (flee.flee_if_afraid(record, entity, tick)) return;

  const [state, report] = state_ops.squirrel_state_for_region(
    record.surface_index,
    record.region_x,
    record.region_y,
    tick,
  );
  record.state = state;

  if (record.carrying) {
    modes.start_retreat(record, entity, tick);
    return;
  }

  const [local_target, local_intent] = targeting.find_local_target(record, state, report, tick, entity.position);
  if (local_target) {
    modes.start_target_run(record, entity, local_target, local_intent, tick);
    return;
  }

  // Without an excursion target, the squirrel roams without a focus.
  const [excursion_target, excursion_intent] = targeting.find_excursion_target(
    record,
    state,
    report,
    tick,
    entity.position,
  );
  modes.start_roam(record, entity, tick, report, excursion_target, excursion_intent);
}

/** Returns whether the squirrel has reached the target of its excursion and now approaches it. */
function approach_excursion_target(record: SquirrelRecord, entity: LuaEntity, tick: uint32): boolean {
  const [target, intent] = excursion.target_on_arrival(record, entity, tick);
  if (!target) return false;

  modes.start_target_run(record, entity, target, intent, tick);
  return true;
}

function is_due(record: SquirrelRecord, entity: LuaEntity, tick: uint32): boolean {
  return tick >= record.action_due_tick || modes.has_arrived(record, entity);
}

/** A thief can have loot from the belt before. */
function give_up_target(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  if (record.carrying) {
    modes.start_retreat(record, entity, tick);
  } else {
    modes.send_home(record, entity, tick);
  }
}

/**
 * Also runs when the time for the walk is over. A squirrel that is still away from its target then gives up, and
 * squirrels leave the target alone for a while, because there may be no way to it.
 */
function arrive_at_target(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const target = record.target;
  const target_entity = target_ops.resolve_target_reference(record.surface_index, target);
  if (!target || !target_entity) {
    give_up_target(record, entity, tick);
    return;
  }

  if (!modes.has_arrived(record, entity)) {
    cooldowns.note_target_cooldown(target_entity, tick);
    give_up_target(record, entity, tick);
    return;
  }

  if (target.target_type === "belt") {
    belt_theft.start_belt_block(record, entity, target_entity, tick);
  } else if (target.target_type === "feeder") {
    feeder_visit.start_feeder_visit(record, entity, target_entity, tick);
  } else if (target.target_type === "chest" && record.intent === "steal") {
    chest_theft.perform_chest_theft(record, entity, tick);
  } else if (target.target_type === "chest") {
    modes.start_inspection(record, entity, tick);
  } else {
    give_up_target(record, entity, tick);
  }
}

/** The next step of a squirrel that sits on a belt or eats at a feeder. No intent means theft. */
function continue_blocking(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  if (record.intent === "inspect") {
    belt_theft.finish_belt_inspection(record, entity, tick);
  } else if (record.intent === "feed") {
    feeder_visit.perform_feeder_visit(record, entity, tick);
  } else {
    belt_theft.perform_belt_theft(record, entity, tick);
  }
}

/**
 * Loot must not jump into a stash that is far away. The stash can be another one than at the start of the retreat,
 * because that one can be full or gone.
 */
function finish_retreat(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const stash = record.carrying && stash_ops.ensure_stash(record, record.carrying, entity.position);
  const is_far = stash && !position_ops.reached_position(entity, stash.position, constants.squirrel_stash_reach);

  if (is_far && tick < record.action_due_tick) {
    modes.start_retreat(record, entity, tick);
  } else if (is_far) {
    // The squirrel cannot get there, so it drops the loot instead of trying forever.
    carrying_ops.spill(record, entity.surface, entity.position);
    modes.send_home(record, entity, tick);
  } else if (carrying_ops.deposit(record, entity)) {
    modes.send_home(record, entity, tick);
  } else {
    modes.enter_idle(record, entity, tick);
  }
}

type Arrival = (this: void, record: SquirrelRecord, entity: LuaEntity, tick: uint32) => void;

/** The update functions handle these modes themselves. */
type ModeWithoutArrival = "idle" | "flee";

/**
 * What a squirrel does in each mode when it arrives or when its time is over. The compiler reports a new mode that is
 * missing here.
 */
const ARRIVALS: Record<Exclude<SquirrelMode, ModeWithoutArrival>, Arrival> & { [Mode in ModeWithoutArrival]?: never } =
  {
    roam: modes.enter_idle,
    approach: arrive_at_target,
    inspect: modes.enter_idle,
    blocking: continue_blocking,
    retreat: finish_retreat,
  };

/** Call it in every tick. It does nothing unless the squirrel flees. */
export function update_fleeing_squirrel(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  if (record.mode !== "flee") return;

  const fear_position = flee.current_fear_position(record, tick);
  if (!fear_position) {
    process_idle_decision(record, entity, tick);
  } else if (flee.makes_no_progress(record, entity, tick) || is_due(record, entity, tick)) {
    flee.start_flee(record, entity, tick, fear_position);
  }
}

/** Call it every squirrel_update_interval ticks, after update_fleeing_squirrel. */
export function update_squirrel(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  if (record.mode === "idle") {
    if (tick >= record.next_decision_tick) process_idle_decision(record, entity, tick);
    return;
  }

  if (record.mode === "roam" && approach_excursion_target(record, entity, tick)) return;

  const arrive = ARRIVALS[record.mode];
  if (arrive && is_due(record, entity, tick)) arrive(record, entity, tick);
}
