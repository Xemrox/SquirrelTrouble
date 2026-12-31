import type { int32, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import type { RegionReport } from "../regions/module";
import type { RegionActivity, SquirrelState } from "../storage";
import * as storage_ops from "./storage";

export function get_region_activity(surface_index: uint32, region_x: int32, region_y: int32): RegionActivity {
  const activities = storage_ops.get_surface_region_activity(surface_index);
  const key = storage_ops.region_key(region_x, region_y);
  let activity = activities.get(key);
  if (!activity) {
    activity = { last_theft_tick: 0, grief_until_tick: 0, last_spawn_tick: 0 };
    activities.set(key, activity);
  }
  return activity;
}

export function region_report(
  surface_index: uint32,
  region_x: int32,
  region_y: int32,
  tick: uint32,
  fresh?: boolean,
): RegionReport | undefined {
  const surface = game.surfaces[surface_index];
  if (!surface) return undefined;

  if (fresh) return regions.get_region_report_by_coord(surface, region_x, region_y, { fresh: true, tick });

  return regions.get_region_report_by_coord(surface, region_x, region_y);
}

export function squirrel_state_for_region(
  surface_index: uint32,
  region_x: int32,
  region_y: int32,
  tick: uint32,
  fresh?: boolean,
): LuaMultiReturn<[state: SquirrelState, report: RegionReport | undefined]> {
  const report = region_report(surface_index, region_x, region_y, tick, fresh);
  if (!report) return $multi("calm", undefined);

  const activity = get_region_activity(surface_index, region_x, region_y);
  if (activity.grief_until_tick > tick) return $multi("grieving", report);

  if (report.habitat_pressure >= constants.squirrel_agitated_pressure || report.squirrel_unrest >= 75) {
    return $multi("agitated", report);
  }

  if (report.habitat_pressure >= constants.squirrel_mischief_pressure || report.squirrel_unrest >= 45) {
    return $multi("mischievous", report);
  }

  if (
    report.habitat_pressure >= constants.squirrel_curious_pressure ||
    report.recent_tree_loss > 0 ||
    report.instant_pollution > 0
  ) {
    return $multi("curious", report);
  }

  return $multi("calm", report);
}
