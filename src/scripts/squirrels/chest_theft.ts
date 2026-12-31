// A squirrel steals from a chest.

import type { ItemWithQualityCount, LuaEntity, LuaInventory, uint32 } from "factorio:runtime";
import * as cooldowns from "./cooldowns";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as carrying_ops from "./carrying";
import * as modes from "./modes";
import * as target_ops from "./target";

/** The items of one quality: the first that it finds. */
function find_item(inventory: LuaInventory, item_name: string | undefined): ItemWithQualityCount | undefined {
  for (const item of inventory.get_contents()) {
    if (item.name === item_name) return item;
  }

  return undefined;
}

/**
 * The whole theft in one call. Afterwards the squirrel retreats with its loot, or it goes home.
 * Can replace the entity, so callers must read record.entity afterwards.
 */
export function perform_chest_theft(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const target = record.target;
  const chest = target_ops.resolve_target_reference(record.surface_index, target);
  const inventory = chest && chest.get_inventory(defines.inventory.chest);
  // Squirrels do not steal from a forest stash, but one from an old save can still be on its way to it.
  const is_stash = chest && chest.name === constants.names.stash;
  // Another squirrel of the region can have stolen since this one set out.
  if (is_stash || !(chest && inventory && target && cooldowns.theft_is_available(record, tick))) {
    modes.send_home(record, entity, tick);
    return;
  }

  const item = find_item(inventory, target.item_name);
  if (!item) {
    modes.send_home(record, entity, tick);
    return;
  }

  const removed = inventory.remove({ name: item.name, count: target.count, quality: item.quality });
  carrying_ops.set_carrying(record, entity, item.name, removed, item.quality);
  cooldowns.note_theft(record, tick);
  cooldowns.note_target_cooldown(chest, tick);
  modes.start_retreat(record, entity, tick);
}
