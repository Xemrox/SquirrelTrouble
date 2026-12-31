import type { LuaEntity, LuaInventory, uint32 } from "factorio:runtime";
import * as constants from "../constants";

export function is_feeder_name(name: string): boolean {
  return constants.is_feeder_name[name] === true;
}

export function get_inventory(entity: LuaEntity): LuaInventory | undefined {
  return entity.get_inventory(defines.inventory.chest);
}

/** A nut of any quality counts as one nut. */
export function get_nut_count(entity: LuaEntity): uint32 {
  const inventory = get_inventory(entity);
  if (!(inventory && inventory.valid)) return 0;

  let count = 0;
  for (const item of inventory.get_contents()) {
    if (item.name === constants.names.nut) count += item.count;
  }

  return count;
}

/** Removes one nut of the first quality that it finds. Returns false when there is no nut. */
export function remove_nut(entity: LuaEntity): boolean {
  const inventory = get_inventory(entity);
  if (!inventory) return false;

  for (const item of inventory.get_contents()) {
    if (item.name === constants.names.nut) {
      inventory.remove({ name: item.name, count: 1, quality: item.quality });
      return true;
    }
  }

  return false;
}

export function is_stocked(nut_count: uint32): boolean {
  return nut_count >= constants.stocked_feeder_threshold;
}

export function shows_nuts(nut_count: uint32): boolean {
  return nut_count >= constants.feeder_visual_stock_threshold;
}
