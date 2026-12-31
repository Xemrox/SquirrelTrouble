import type { LuaEntity, LuaItemStack, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { CarriedItems, SquirrelRecord } from "../storage";
import * as render_ops from "./render";
import * as stash_ops from "./stash";
import * as storage_ops from "./storage";

function clear_carrying(record: SquirrelRecord, entity: LuaEntity | undefined): void {
  record.carrying = undefined;
  render_ops.sync_render(record, entity);
}

export function carrying_stack_size(item_name: string): uint32 {
  const prototype = prototypes.item[item_name];
  return (prototype && prototype.stack_size) ?? 1;
}

export function carrying_count(record: SquirrelRecord, item_name: string): uint32 {
  if (record.carrying && record.carrying.name === item_name) return record.carrying.count ?? 0;

  return 0;
}

export function carrying_remaining_capacity(record: SquirrelRecord, item_name: string): uint32 {
  return math.max(0, carrying_stack_size(item_name) - carrying_count(record, item_name));
}

/**
 * Puts the loot into the stash. Returns false when no stash can take all of
 * it. The squirrel then keeps the rest.
 */
export function deposit(record: SquirrelRecord, entity: LuaEntity): boolean {
  if (!record.carrying) return true;

  const stash = stash_ops.ensure_stash(record, record.carrying, entity.position);
  const surface = game.surfaces[record.surface_index];
  if (!surface) return false;

  if (stash && stash.valid) {
    const inventory = stash.get_inventory(defines.inventory.chest);
    if (inventory && inventory.valid) {
      record.carrying.count = record.carrying.count - inventory.insert(record.carrying);
      if (record.carrying.count === 0) {
        clear_carrying(record, entity);
        return true;
      }
      render_ops.sync_render(record, entity);
    }
  }

  return false;
}

/**
 * Drops the carried items on the ground. Call it when a squirrel leaves the place
 * where it carries them, so that the items are not lost. They are lost
 * only when the ground there was deleted and no other ground is near.
 */
export function spill(record: SquirrelRecord, surface: LuaSurface, position: MapPosition): void {
  if (!record.carrying) return;

  // When the ground at the position was deleted, the game searches all other chunks, and forever if there are none.
  // So the loot goes to the nearest ground within one region, or is lost.
  const has_ground = surface.is_chunk_generated([
    math.floor(position.x / constants.chunk_size),
    math.floor(position.y / constants.chunk_size),
  ]);
  const spilled: Writable<Parameters<LuaSurface["spill_item_stack"]>[0]> = {
    position,
    stack: record.carrying,
    enable_looted: true,
    allow_belts: false,
    use_start_position_on_failure: has_ground,
  };
  if (!has_ground) spilled.max_radius = constants.region_tile_span;
  surface.spill_item_stack(spilled);
  clear_carrying(record, undefined);
}

export function deposit_or_spill(record: SquirrelRecord, entity: LuaEntity): void {
  if (!deposit(record, entity)) spill(record, entity.surface, entity.position);
}

/**
 * For a save in which the player removed a mod: loot from this mod is gone, and loot in a quality from it becomes normal.
 * Otherwise the game raises an error when the squirrel stores, drops, or shows the loot.
 */
export function forget_unknown_loot(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const loot = record.carrying;
    if (loot && !prototypes.item[loot.name]) {
      clear_carrying(record, undefined);
    } else if (loot && loot.quality !== undefined && !prototypes.quality[loot.quality]) {
      remove_field(loot, "quality");
    }
  }
}

/**
 * The squirrel only holds the items for a while, so they are no loot that it looks for again, and they come back as they
 * were.
 */
export function hold(record: SquirrelRecord, entity: LuaEntity, stack: LuaItemStack): void {
  const held: CarriedItems = { name: stack.name, count: stack.count, quality: stack.quality.name };
  if (stack.health < 1) held.health = stack.health;
  if (stack.is_ammo) held.ammo = stack.ammo;
  if (stack.is_tool) held.durability = stack.durability;
  if (stack.spoil_percent > 0) held.spoil_percent = stack.spoil_percent;
  record.carrying = held;
  render_ops.sync_render(record, entity);
}

/**
 * A squirrel carries one quality at a time, so more of the same item must
 * have the quality of the loot.
 */
export function set_carrying(
  record: SquirrelRecord,
  entity: LuaEntity | undefined,
  item_name: string,
  count: uint32,
  quality?: string,
): void {
  let total = count;

  if (record.carrying && record.carrying.name === item_name) total = record.carrying.count + count;

  record.carrying = { name: item_name, count: total };
  if (quality !== undefined) record.carrying.quality = quality;
  record.last_loot_name = item_name;
  render_ops.sync_render(record, entity);
}
