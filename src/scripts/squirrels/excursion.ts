// The focus of an excursion: the target that a squirrel saw from far away and roams towards.

import type { LuaEntity, uint32 } from "factorio:runtime";
import type { SquirrelIntent, SquirrelRecord, SquirrelTarget } from "../storage";
import * as cooldowns from "./cooldowns";
import * as item_choice from "./item_choice";
import * as position_ops from "./position";
import * as state_ops from "./state";
import * as target_ops from "./target";
import * as targeting from "./targeting";

export function set_excursion_focus(
  record: SquirrelRecord,
  target: SquirrelTarget | undefined,
  intent: SquirrelIntent | undefined,
): void {
  record.excursion_target = target && {
    target_type: target.target_type,
    item_name: target.item_name,
    count: target.count,
    position: position_ops.clone(target.position),
    entity: target.entity,
    unit_number: target.unit_number,
    name: target.name,
  };
  record.excursion_intent = target && intent;
}

/**
 * Returns the target and what the squirrel does there, or nil while it does not act on its focus:
 * it has not arrived yet, or it gives up and forgets the focus. The caller starts the approach.
 */
export function target_on_arrival(
  record: SquirrelRecord,
  entity: LuaEntity,
  tick: uint32,
): LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]> {
  const focus = record.excursion_target;
  if (record.mode !== "roam" || !(focus && record.excursion_intent !== undefined)) return $multi(undefined, undefined);

  const target_entity = target_ops.resolve_target_reference(record.surface_index, focus);
  if (!target_entity || cooldowns.target_is_on_cooldown(target_entity, tick)) {
    set_excursion_focus(record, undefined, undefined);
    return $multi(undefined, undefined);
  }

  if (!position_ops.reached_position(entity, target_entity.position, 1.4)) return $multi(undefined, undefined);

  const [state, report] = state_ops.squirrel_state_for_region(
    record.surface_index,
    record.region_x,
    record.region_y,
    tick,
  );
  record.state = state;

  const intent = targeting.intent_at(record, state, report, target_entity, focus.target_type, tick);
  const target =
    intent !== undefined ? item_choice.choose_item(target_entity, focus.target_type, focus.item_name) : undefined;
  if (!target) {
    set_excursion_focus(record, undefined, undefined);
    return $multi(undefined, undefined);
  }

  return $multi(target, intent);
}
