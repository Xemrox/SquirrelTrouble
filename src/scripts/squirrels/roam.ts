import type { MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as constants from "../constants";
import type { SquirrelRecord, SquirrelState } from "../storage";
import * as position_ops from "./position";
import * as target_ops from "./target";

const PAUSE_MULTIPLIERS: Record<SquirrelState, number> = {
  calm: 1.8,
  curious: 1.5,
  mischievous: 1.15,
  agitated: 0.8,
  grieving: 0.8,
};

/** What decides how long a squirrel rests. */
interface RestingSquirrel {
  squirrel_id: uint32;
  /** It is missing in the oldest saves until the squirrel roams. */
  roam_step?: uint32;
  /** When it is missing, the squirrel rests like a calm one. */
  state?: SquirrelState;
}

/** Looks random, but is the same for the same squirrel and step. */
function seed_of(record: RestingSquirrel, squirrel_factor: number, step_factor: number): number {
  return record.squirrel_id * squirrel_factor + (record.roam_step ?? 0) * step_factor;
}

export function roam_step_distance(record: SquirrelRecord): number {
  const step_span = math.max(0, constants.squirrel_roam_step_max_distance - constants.squirrel_roam_step_min_distance);
  const distance_seed = seed_of(record, 31, 17) % 100;
  return constants.squirrel_roam_step_min_distance + (distance_seed / 100) * step_span;
}

export function excursion_step_distance(record: SquirrelRecord, state: SquirrelState): number {
  const step_span = math.max(
    0,
    constants.squirrel_excursion_step_max_distance - constants.squirrel_excursion_step_min_distance,
  );
  const distance_seed = seed_of(record, 43, 29) % 100;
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
  max_home_distance: number | undefined,
  preferred_target_position: MapPosition | undefined,
  state: SquirrelState,
): MapPosition {
  const entity = target_ops.resolve_entity_reference(record.entity);
  const origin = entity ? entity.position : record.home_position;
  const angle_seed = seed_of(record, 67, 97);
  let angle = ((angle_seed % 360) / 180) * math.pi;
  let step_distance = roam_step_distance(record);

  if (preferred_target_position) {
    angle = math.atan2(preferred_target_position.y - origin.y, preferred_target_position.x - origin.x);
    const jitter_seed = seed_of(record, 17, 11) % 7;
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

export function idle_pause_duration(record: RestingSquirrel): uint32 {
  const pause_span = math.max(0, constants.squirrel_idle_pause_max - constants.squirrel_idle_pause_min);
  const pause_seed = seed_of(record, 19, 23) % (pause_span + 1);
  const base_pause = constants.squirrel_idle_pause_min + pause_seed;
  return math.floor(base_pause * PAUSE_MULTIPLIERS[record.state ?? "calm"]);
}
