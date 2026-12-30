// A squirrel steals from a chest.

import type { LuaEntity, LuaInventory, uint32 } from "factorio:runtime";
import * as cooldowns from "scripts.squirrels.cooldowns";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as carrying_ops from "./carrying";
import * as modes from "./modes";
import * as target_ops from "./target";

/** Takes items of one quality: the first that it finds. Returns the count and the quality. */
function take_item(
  inventory: LuaInventory,
  item_name: string,
  count: uint32,
): LuaMultiReturn<[removed: uint32, quality: string | undefined]> {
  for (const item of inventory.get_contents()) {
    if (item.name === item_name) {
      return $multi(inventory.remove({ name: item_name, count, quality: item.quality }), item.quality);
    }
  }

  return $multi(0, undefined);
}

/**
 * The whole theft in one call. Afterwards the squirrel retreats with its loot, or it goes home.
 * Can replace the entity, so callers must read record.entity afterwards.
 */
export function perform_chest_theft(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const chest = target_ops.resolve_target_reference(record.surface_index, record.target);
  const inventory = chest && chest.get_inventory(defines.inventory.chest);
  // Squirrels do not steal from a forest stash, but one from an old save can still be on its way to it.
  const is_stash = chest && chest.name === constants.names.stash;
  // Another squirrel of the region can have stolen since this one set out.
  if (is_stash || !(chest && inventory && cooldowns.theft_is_available(record, tick))) {
    modes.send_home(record, entity, tick);
    return;
  }

  const item_name = record.target!.item_name!;
  const [removed, quality] = take_item(inventory, item_name, record.target!.count ?? 1);
  if (removed <= 0) {
    modes.send_home(record, entity, tick);
    return;
  }

  carrying_ops.set_carrying(record, entity, item_name, removed, quality);
  cooldowns.note_theft(record, tick);
  cooldowns.note_target_cooldown(chest, tick);
  modes.start_retreat(record, entity, tick);
}
