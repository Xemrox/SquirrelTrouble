// The record of one feeder: what counts as a feeder, and how its record follows its nuts. Inside of the package,
// because other packages update all feeders through feeders.module.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as regions from "../regions/module";
import type { FeederRecord } from "../storage";
import * as position_util from "../util/position";
import * as inventory_ops from "./inventory";
import * as nut_overlay from "./nut_overlay";

export function is_feeder(entity: LuaEntity): boolean {
  return entity.valid && inventory_ops.is_feeder_name(entity.name);
}

export function upsert_record(entity: LuaEntity, nuts: uint32): FeederRecord | undefined {
  if (entity.unit_number === undefined) return undefined;

  const previous = storage.feeders.get(entity.unit_number);
  const record: FeederRecord = {
    surface_index: entity.surface.index,
    position: position_util.clone(entity.position),
    nut_count: nuts,
    stocked: inventory_ops.is_stocked(nuts),
    nuts_drawing: previous && previous.nuts_drawing,
  };
  storage.feeders.set(entity.unit_number, record);
  return record;
}

export function sync_entity(
  entity: LuaEntity | undefined,
): LuaMultiReturn<[entity: LuaEntity | undefined, changed_visual: boolean, changed_stocked: boolean]> {
  if (!(entity && is_feeder(entity))) return $multi(undefined, false, false);

  const record = entity.unit_number !== undefined ? storage.feeders.get(entity.unit_number) : undefined;
  const nuts = inventory_ops.get_nut_count(entity);
  let stocked_before = inventory_ops.is_stocked(nuts);
  if (record) stocked_before = record.stocked;

  const stocked_after = inventory_ops.is_stocked(nuts);
  const current = upsert_record(entity, nuts);
  const changed_visual = current !== undefined && nut_overlay.sync(current, entity, inventory_ops.shows_nuts(nuts));

  if (stocked_before !== stocked_after) regions.mark_dirty(entity.surface.index, entity.position);

  return $multi(entity, changed_visual, stocked_before !== stocked_after);
}
