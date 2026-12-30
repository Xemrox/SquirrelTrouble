// What a squirrel does in each state: how far it goes from home, how far it looks for targets,
// and what it may do with them.

import * as constants from "../constants";
import type { RegionReport } from "../regions/module";
import type { SquirrelIntent, SquirrelState, SquirrelTargetType } from "../storage";

export function state_wander_distance(state: SquirrelState, report: RegionReport | undefined): number {
  let base: number = constants.squirrel_home_wander_distance;

  if (state === "curious") {
    base = constants.squirrel_curious_wander_distance;
  } else if (state === "mischievous") {
    base = constants.squirrel_mischievous_wander_distance;
  } else if (state === "agitated") {
    base = constants.squirrel_agitated_wander_distance;
  } else if (state === "grieving") {
    base = constants.squirrel_grieving_wander_distance;
  }

  if (report) base += math.min(report.habitat_pressure / 30, 6);

  return base;
}

export function state_local_target_radius(state: SquirrelState): number | undefined {
  if (state === "calm") return constants.squirrel_calm_local_target_radius;
  if (state === "curious") return constants.squirrel_curious_local_target_radius;
  if (state === "mischievous") return constants.squirrel_mischievous_local_target_radius;
  if (state === "agitated") return constants.squirrel_agitated_local_target_radius;
  if (state === "grieving") return constants.squirrel_grieving_local_target_radius;
  return undefined;
}

/**
 * What the squirrel does with the target ("feed", "inspect", or "steal"), or nil when it leaves the target alone.
 * theft_available is the answer of cooldowns.theft_is_available; the state and the habitat pressure are checked here.
 */
export function local_target_intent(
  state: SquirrelState,
  report: RegionReport | undefined,
  target_type: SquirrelTargetType,
  theft_available: boolean,
): SquirrelIntent | undefined {
  if (target_type === "feeder") return "feed";

  if (state === "calm" || state === "curious") return target_type === "belt" ? "inspect" : undefined;

  if (theft_available) {
    if (target_type === "belt") return "steal";

    if (target_type === "chest" && report && report.habitat_pressure >= constants.squirrel_chest_pressure_threshold) {
      return "steal";
    }
  }

  return target_type === "belt" ? "inspect" : undefined;
}
