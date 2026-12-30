// A squirrel visits a feeder and eats nuts there. Eating is not theft.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as feeders from "../feeders/module";
import type { RegionReport } from "../regions/module";
import type { SquirrelRecord } from "../storage";
import * as modes from "./modes";
import * as movement_ops from "./movement";
import * as state_ops from "./state";
import * as target_ops from "./target";

function feeder_nibble_target(report: RegionReport | undefined): uint32 {
  const habitat_pressure = (report && report.habitat_pressure) ?? 0;
  return math.max(1, 1 + math.floor(habitat_pressure / 35));
}

/** Can replace the entity, so callers must read record.entity afterwards. */
export function start_feeder_visit(
  record: SquirrelRecord,
  entity: LuaEntity,
  feeder_entity: LuaEntity,
  tick: uint32,
): void {
  const report = state_ops.region_report(record.surface_index, record.region_x, record.region_y, tick);

  const target = target_ops.serialize_target(feeder_entity, "feeder", constants.names.nut, 1);
  entity = modes.begin(record, entity, "blocking", "feed", target);
  record.feeder_nibbles_remaining = feeder_nibble_target(report);
  record.blocking_until_tick = tick + constants.squirrel_feeder_visit_duration;
  record.action_due_tick = tick;
  record.next_decision_tick = tick + constants.squirrel_decision_interval;
  movement_ops.stop_entity(entity);
}

/** One step of a visit: the squirrel eats one nut and waits, or it goes home. Call it when the action is due. */
export function perform_feeder_visit(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const feeder = target_ops.resolve_target_reference(record.surface_index, record.target);
  const nibbles = record.feeder_nibbles_remaining ?? 0;
  if (!feeder || nibbles <= 0 || tick >= (record.blocking_until_tick ?? tick) || !feeders.take_nut(feeder)) {
    modes.send_home(record, entity, tick);
    return;
  }

  record.feeder_nibbles_remaining = nibbles - 1;
  if (nibbles <= 1) {
    modes.send_home(record, entity, tick);
    return;
  }

  record.action_due_tick = tick + constants.squirrel_feeder_nibble_interval;
  movement_ops.stop_entity(entity);
}
