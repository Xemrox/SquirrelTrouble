// What a squirrel does next: idle, go home, retreat, roam, or approach a target. The caller has already decided. Each of
// these functions ends what the squirrel did before. All can replace the entity, so never keep it across a call: read it
// from the record again.
// The other files that start an activity also use begin, so that nothing of the old one stays behind.

import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as excursion from "./excursion";
import * as variant_ops from "./variant";
import * as constants from "../constants";
import type { RegionReport } from "../regions/module";
import type { SquirrelInAnyMode, SquirrelIntent, SquirrelMode, SquirrelRecord, SquirrelTarget } from "../storage";
import * as belt_ops from "./belt";
import * as intent_ops from "./intent";
import * as movement_ops from "./movement";
import * as position_ops from "./position";
import * as render_ops from "./render";
import * as roam_ops from "./roam";
import * as stash_ops from "./stash";
import * as target_ops from "./target";

/**
 * Ends what the squirrel did before and gives it the variant for what comes next: it sits only on a belt.
 * The caller sets the times, and the destination of a walk.
 */
export function begin(
  record: SquirrelRecord,
  mode: SquirrelMode,
  intent?: SquirrelIntent,
  target?: SquirrelTarget,
): void {
  // The only place that changes the mode, so the record is of no single mode here.
  const changeable: SquirrelInAnyMode = record;
  belt_ops.clear_belt_ride(record);
  excursion.set_excursion_focus(record, undefined, undefined);
  changeable.feeder_nibbles_remaining = undefined;
  changeable.blocking_until_tick = undefined;
  changeable.destination = undefined;
  changeable.arrival_distance = undefined;
  changeable.mode = mode;
  changeable.intent = intent;
  changeable.target = target;

  if (mode === "blocking" && target && target.target_type === "belt") {
    variant_ops.ensure_entity_variant(record, constants.names.squirrel_sitting, target.entity.direction);
  } else {
    variant_ops.ensure_entity_variant(record, constants.names.squirrel);
  }
}

/** The squirrel has the time to run straight to the destination, and the usual time for detours. */
function walk_to(
  record: SquirrelRecord,
  destination: MapPosition,
  arrival_distance: number,
  tick: uint32,
  target?: LuaEntity,
  radius?: number,
): void {
  const entity = record.entity;
  // Every unit has a speed. The type does not say so, because it is the same for all entities.
  const straight_run = math.ceil(position_math.distance(entity.position, destination) / assert(entity.speed));
  record.destination = position_ops.clone(destination);
  record.arrival_distance = arrival_distance;
  record.action_due_tick = tick + constants.squirrel_move_timeout + straight_run;
  record.next_decision_tick = tick + constants.squirrel_decision_interval;
  movement_ops.move_entity(entity, destination, target, radius);
}

// Where the walk to a target ends. The game stops up to 0.7 tiles farther from the edge than the radius, and then the
// squirrel wanders off. The reach is a little larger, so that the next update still finds the squirrel there. A squirrel
// can walk onto a belt. Beside other entities, it finds no way to a chest with a smaller radius.
const BELT_WALK = { radius: 0, reach: 0.8 };
const WALK = { radius: 0.8, reach: 1.6 };

/** Whether the squirrel is where its walk leads. */
export function has_arrived(record: SquirrelRecord): boolean {
  if (!record.destination) return false;

  if (record.mode === "approach") {
    const target = target_ops.resolve_target_reference(record.surface_index, record.target);
    if (target) return position_ops.distance_to_edge(record.entity, target) <= record.arrival_distance;
  }

  return position_ops.reached_position(record.entity, record.destination, record.arrival_distance);
}

export function enter_idle(record: SquirrelRecord, tick: uint32): void {
  begin(record, "idle");
  record.action_due_tick = tick + roam_ops.idle_pause_duration(record);
  record.next_decision_tick = record.action_due_tick;
  movement_ops.stop_entity(record.entity);
  render_ops.sync_render(record);
}

export function send_home(record: SquirrelRecord, tick: uint32): void {
  begin(record, "roam");
  stash_ops.set_record_stash(record, undefined);
  walk_to(record, record.home_position, 0.8, tick);
  render_ops.sync_render(record);
}

export function start_retreat(record: SquirrelRecord, tick: uint32): void {
  const stash = stash_ops.ensure_stash(record, record.carrying, record.home_position);
  begin(record, "retreat", "deposit", target_ops.serialize_target(stash, "stash"));
  const destination = stash ? stash.position : record.home_position;
  walk_to(record, destination, constants.squirrel_stash_reach, tick, stash);
  render_ops.sync_render(record);
}

/** Reads record.state, so set it first. With a focus, the squirrel roams towards it. */
export function start_roam(
  record: SquirrelRecord,
  tick: uint32,
  report?: RegionReport,
  focus?: SquirrelTarget,
  focus_intent?: SquirrelIntent,
): void {
  begin(record, "roam");
  record.roam_step = (record.roam_step ?? 0) + 1;
  let destination = roam_ops.bounded_roam_destination(
    record,
    intent_ops.state_wander_distance(record.state, report),
    focus && focus.position,
    record.state,
  );

  const surface = game.surfaces[record.surface_index];
  if (surface) {
    destination =
      surface.find_non_colliding_position(constants.names.squirrel, destination, 4, 0.5, true) ?? destination;
  }

  excursion.set_excursion_focus(record, focus, focus_intent);
  walk_to(record, destination, 0.8, tick);
}

export function start_target_run(
  record: SquirrelRecord,
  target: SquirrelTarget,
  intent: SquirrelIntent | undefined,
  tick: uint32,
): void {
  begin(record, "approach", intent, target);
  const walk = target.target_type === "belt" ? BELT_WALK : WALK;
  walk_to(record, target.position, walk.reach, tick, target.entity, walk.radius);
}

/** The squirrel looks at a chest without a theft. */
export function start_inspection(record: SquirrelRecord, tick: uint32): void {
  begin(record, "inspect", record.intent, record.target);
  record.action_due_tick = tick + constants.squirrel_curious_pause_duration;
  movement_ops.stop_entity(record.entity);
}
