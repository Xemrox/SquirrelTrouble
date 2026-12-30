import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as constants from "../constants";
import type { SquirrelRecord, SquirrelState } from "../storage";
import * as position_ops from "./position";

export function roam_step_distance(record: SquirrelRecord): number {
  const step_span = math.max(0, constants.squirrel_roam_step_max_distance - constants.squirrel_roam_step_min_distance);
  const distance_seed = ((record.squirrel_id ?? 1) * 31 + record.roam_step! * 17) % 100;
  return constants.squirrel_roam_step_min_distance + (distance_seed / 100) * step_span;
}

export function excursion_step_distance(record: SquirrelRecord, state: SquirrelState): number {
  const step_span = math.max(
    0,
    constants.squirrel_excursion_step_max_distance - constants.squirrel_excursion_step_min_distance,
  );
  const distance_seed = ((record.squirrel_id ?? 1) * 43 + record.roam_step! * 29) % 100;
  let step_distance = constants.squirrel_excursion_step_min_distance + (distance_seed / 100) * step_span;

  if (state === "agitated") {
    step_distance += 0.75;
  } else if (state === "grieving") {
    step_distance += 1.25;
  } else if (state === "mischievous") {
    step_distance += 0.4;
  }

  return step_distance;
}

export function bounded_roam_destination(
  record: SquirrelRecord,
  entity: LuaEntity | undefined,
  max_home_distance: number | undefined,
  preferred_target_position: MapPosition | undefined,
  state: SquirrelState,
): MapPosition {
  const origin = entity && entity.valid ? entity.position : record.home_position;
  const angle_seed = (record.squirrel_id ?? 1) * 67 + record.roam_step! * 97;
  let angle = ((angle_seed % 360) / 180) * math.pi;
  let step_distance = roam_step_distance(record);

  if (preferred_target_position) {
    angle = math.atan2(preferred_target_position.y - origin.y, preferred_target_position.x - origin.x);
    const jitter_seed = ((record.squirrel_id ?? 1) * 17 + record.roam_step! * 11) % 7;
    angle += (jitter_seed - 3) * 0.12;
    step_distance = excursion_step_distance(record, state);
  }

  let candidate = position_ops.with_offset(origin, angle, step_distance);
  const allowed_distance = max_home_distance ?? constants.squirrel_home_wander_distance;
  const home_distance = position_math.distance(candidate, record.home_position);

  if (home_distance > allowed_distance) {
    const clamp_angle = math.atan2(candidate.y - record.home_position.y, candidate.x - record.home_position.x);
    candidate = position_ops.with_offset(
      record.home_position,
      clamp_angle,
      math.max(constants.squirrel_home_wander_min_distance, allowed_distance),
    );
  }

  return candidate;
}

export function idle_pause_duration(record: SquirrelRecord): uint32 {
  const pause_span = math.max(0, constants.squirrel_idle_pause_max - constants.squirrel_idle_pause_min);
  const pause_seed = ((record.squirrel_id ?? 1) * 19 + (record.roam_step ?? 0) * 23) % (pause_span + 1);
  const base_pause = constants.squirrel_idle_pause_min + pause_seed;
  const state = record.state ?? "calm";
  let multiplier = 1;

  if (state === "calm") {
    multiplier = 1.8;
  } else if (state === "curious") {
    multiplier = 1.5;
  } else if (state === "mischievous") {
    multiplier = 1.15;
  } else if (state === "agitated" || state === "grieving") {
    multiplier = 0.8;
  }

  return math.floor(base_pause * multiplier);
}
