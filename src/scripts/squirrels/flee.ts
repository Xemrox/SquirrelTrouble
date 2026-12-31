// The fear of a squirrel, and its flight from the engineer who scared it.

import type { LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as modes from "./modes";
import * as movement_ops from "./movement";
import * as position_ops from "./position";
import * as render_ops from "./render";
import * as storage_ops from "./storage";

function squirrel_fear_is_active(record: SquirrelRecord, tick: uint32): boolean {
  return record.fear_until_tick !== undefined && tick < record.fear_until_tick;
}

function set_flight_goal(record: SquirrelRecord, goal: MapPosition | undefined): void {
  record.flight_goal_position = goal && position_ops.clone(goal);
  record.flight_nearest_goal_distance = undefined;
  record.flight_nearest_goal_tick = undefined;
  record.flight_goal_min_distance_squared = undefined;
}

export function clear_squirrel_fear(record: SquirrelRecord | undefined): void {
  if (!record) return;

  record.feared_player_index = undefined;
  record.fear_until_tick = undefined;
  record.fear_position = undefined;
  set_flight_goal(record, undefined);
}

export function current_fear_position(record: SquirrelRecord | undefined, tick: uint32): MapPosition | undefined {
  if (!(record && squirrel_fear_is_active(record, tick))) {
    clear_squirrel_fear(record);
    return undefined;
  }

  const player_position = position_ops.player_position_for_index(record.surface_index, record.feared_player_index);
  if (player_position) record.fear_position = position_ops.clone(player_position);

  return record.fear_position && position_ops.clone(record.fear_position);
}

export function set_squirrel_fear(
  record: SquirrelRecord | undefined,
  player: LuaPlayer | undefined,
  tick: uint32,
): uint32 | undefined {
  if (!(record && player && player.valid)) return undefined;

  record.feared_player_index = player.index;
  record.fear_until_tick = tick + constants.squirrel_fear_duration;
  record.fear_position = position_ops.clone(player.physical_position);
  return record.fear_until_tick;
}

function reset_flee_progress(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  record.flee_last_progress_tick = tick;
  record.flee_last_progress_position = entity.valid ? position_ops.clone(entity.position) : undefined;
}

function normalized_direction(from_position: MapPosition, to_position: MapPosition): MapPosition | undefined {
  const dx = to_position.x - from_position.x;
  const dy = to_position.y - from_position.y;
  const length = math.sqrt(dx * dx + dy * dy);

  if (length < 0.01) return undefined;

  return { x: dx / length, y: dy / length };
}

function flight_goal_in_direction(origin: MapPosition, direction: MapPosition): MapPosition {
  return {
    x: origin.x + direction.x * constants.squirrel_flight_goal_distance,
    y: origin.y + direction.y * constants.squirrel_flight_goal_distance,
  };
}

function compute_flight_goal_position(
  record: SquirrelRecord,
  entity: LuaEntity,
  avoid_position: MapPosition,
): MapPosition {
  const origin = entity.valid ? entity.position : record.home_position;
  const home_direction = normalized_direction(origin, record.home_position);
  const player_away_direction = normalized_direction(avoid_position, origin);
  let preferred_direction = home_direction ?? player_away_direction;

  if (!preferred_direction) {
    const angle = ((record.squirrel_id * 67 + (record.roam_step ?? 0) * 31) % 360) * (math.pi / 180);
    preferred_direction = { x: math.cos(angle), y: math.sin(angle) };
  }

  let goal = flight_goal_in_direction(origin, preferred_direction);

  if (position_math.distance_squared(goal, avoid_position) < constants.squirrel_flee_min_distance_from_player ** 2) {
    goal = flight_goal_in_direction(origin, player_away_direction ?? preferred_direction);
  }

  return goal;
}

/**
 * The place becomes the goal. When the engineer is already near, the squirrel flees again only when the engineer comes
 * closer than now.
 */
function rest_in_place(record: SquirrelRecord, origin: MapPosition, avoid_position: MapPosition): void {
  set_flight_goal(record, origin);
  record.flight_goal_min_distance_squared = math.min(
    constants.squirrel_flee_min_distance_from_player ** 2,
    position_math.distance_squared(origin, avoid_position),
  );
}

function flight_goal_position(record: SquirrelRecord, entity: LuaEntity, avoid_position: MapPosition): MapPosition {
  const current_goal = record.flight_goal_position;
  if (current_goal) {
    const min_distance_squared =
      record.flight_goal_min_distance_squared ?? constants.squirrel_flee_min_distance_from_player ** 2;
    if (position_math.distance_squared(current_goal, avoid_position) >= min_distance_squared) {
      return position_ops.clone(current_goal);
    }
  }

  const computed_goal = compute_flight_goal_position(record, entity, avoid_position);
  set_flight_goal(record, computed_goal);
  return computed_goal;
}

function next_flee_step(
  record: SquirrelRecord,
  origin: MapPosition,
  goal: MapPosition,
  avoid_position: MapPosition,
): MapPosition | undefined {
  const goal_direction = normalized_direction(origin, goal);
  if (!goal_direction) return undefined;

  const base_angle = math.atan2(goal_direction.y, goal_direction.x);
  const surface = game.surfaces[record.surface_index];
  const candidate_offsets = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4];
  let best_candidate: MapPosition | undefined;
  let best_score: number | undefined;

  for (const angle_offset of candidate_offsets) {
    const angle = base_angle + angle_offset;
    const candidate = position_ops.with_offset(origin, angle, constants.squirrel_flee_step_distance);
    if (!surface) return candidate;

    const resolved = surface.find_non_colliding_position(constants.names.squirrel, candidate, 1.5, 0.25, true);
    if (
      resolved &&
      position_math.distance_squared(resolved, avoid_position) >
        position_math.distance_squared(origin, avoid_position) &&
      position_math.distance_squared(resolved, origin) >= constants.squirrel_flee_min_step_distance ** 2
    ) {
      const score = position_math.distance_squared(resolved, goal);
      if (best_score === undefined || score < best_score) {
        best_candidate = resolved;
        best_score = score;
      }
    }
  }

  return best_candidate;
}

/** A detour around an obstacle brings the squirrel no nearer to its goal for a while. */
function detour_takes_too_long(record: SquirrelRecord, origin: MapPosition, goal: MapPosition, tick: uint32): boolean {
  const distance = position_math.distance(origin, goal);
  const nearest = record.flight_nearest_goal_distance;
  if (nearest === undefined || distance <= nearest - constants.squirrel_flee_progress_distance) {
    record.flight_nearest_goal_distance = distance;
    record.flight_nearest_goal_tick = tick;
    return false;
  }

  // It is there since the squirrel has a nearest distance.
  return tick >= assert(record.flight_nearest_goal_tick) + constants.squirrel_flee_detour_ticks;
}

function flee_destination(
  record: SquirrelRecord,
  entity: LuaEntity,
  avoid_position: MapPosition,
  tick: uint32,
): MapPosition | undefined {
  const origin = entity.valid ? entity.position : record.home_position;
  const goal = flight_goal_position(record, entity, avoid_position);
  if (position_math.distance_squared(origin, goal) < constants.squirrel_flee_step_distance ** 2) return undefined;

  if (detour_takes_too_long(record, origin, goal, tick)) {
    rest_in_place(record, origin, avoid_position);
    return undefined;
  }

  const destination = next_flee_step(record, origin, goal, avoid_position);
  const away_direction = normalized_direction(avoid_position, origin);
  if (destination || !away_direction) return destination;

  // Every step toward the goal is blocked or leads closer to the engineer.
  const away_goal = flight_goal_in_direction(origin, away_direction);
  set_flight_goal(record, away_goal);
  return next_flee_step(record, origin, away_goal, avoid_position);
}

/**
 * Returns whether a fleeing squirrel needs a new step because it has hardly moved for some ticks. Its flight goes on, so
 * this is not yet a blocked flight.
 */
export function makes_no_progress(
  record: SquirrelRecord | undefined,
  entity: LuaEntity | undefined,
  tick: uint32,
): boolean {
  if (!(record && entity && entity.valid && record.mode === "flee")) return false;

  const last_position = record.flee_last_progress_position;
  if (!last_position) {
    reset_flee_progress(record, entity, tick);
    return false;
  }

  if (
    position_math.distance_squared(entity.position, last_position) >=
    constants.squirrel_flee_progress_distance ** 2
  ) {
    reset_flee_progress(record, entity, tick);
    return false;
  }

  return tick >= record.flee_last_progress_tick + constants.squirrel_flee_no_progress_ticks;
}

export function start_flee(record: SquirrelRecord, entity: LuaEntity, tick: uint32, avoid_position: MapPosition): void {
  entity = modes.begin(record, entity, "flee");
  record.roam_step = (record.roam_step ?? 0) + 1;
  record.destination = flee_destination(record, entity, avoid_position, tick);
  record.arrival_distance = 0.6;
  record.action_due_tick = math.min(
    tick + constants.squirrel_flee_repath_interval,
    record.fear_until_tick ?? tick + constants.squirrel_flee_repath_interval,
  );
  record.next_decision_tick = record.action_due_tick;
  reset_flee_progress(record, entity, tick);
  if (!record.destination) {
    movement_ops.stop_entity(entity);
    render_ops.sync_render(record, entity);
    return;
  }

  movement_ops.move_entity(entity, record.destination);
  render_ops.sync_render(record, entity);
}

/** Returns whether the squirrel is afraid. Then its flight starts or goes on. Can replace the entity. */
export function flee_if_afraid(record: SquirrelRecord, entity: LuaEntity, tick: uint32): boolean {
  const fear_position = current_fear_position(record, tick);
  if (!fear_position) return false;

  start_flee(record, entity, tick, fear_position);
  return true;
}

/** The squirrel starts to fear the player, and its flight starts. Can replace the entity. */
export function scare(record: SquirrelRecord, entity: LuaEntity, player: LuaPlayer, tick: uint32): void {
  set_squirrel_fear(record, player, tick);
  flee_if_afraid(record, entity, tick);
}

export function was_just_scared_by(record: SquirrelRecord, player: LuaPlayer, tick: uint32): boolean {
  if (record.feared_player_index !== player.index) return false;

  // The fear of a player always has an end.
  const scared_tick = assert(record.fear_until_tick) - constants.squirrel_fear_duration;
  return tick < scared_tick + constants.squirrel_step_reaction_cooldown;
}

/** The names of the fields of a flight in saves of older versions. */
interface OldFlight {
  flee_goal_position?: MapPosition | undefined;
  flee_goal_min_distance_squared?: number | undefined;
  flee_nearest_goal_distance?: number | undefined;
  flee_nearest_goal_tick?: uint32 | undefined;
}

/** For squirrels from saves of older versions, which called the flight goal "flee goal". */
export function rename_flee_goals(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const old: SquirrelRecord & OldFlight = record;
    record.flight_goal_position = old.flee_goal_position;
    record.flight_goal_min_distance_squared = old.flee_goal_min_distance_squared;
    record.flight_nearest_goal_distance = old.flee_nearest_goal_distance;
    record.flight_nearest_goal_tick = old.flee_nearest_goal_tick;
    old.flee_goal_position = undefined;
    old.flee_goal_min_distance_squared = undefined;
    old.flee_nearest_goal_distance = undefined;
    old.flee_nearest_goal_tick = undefined;
  }
}
