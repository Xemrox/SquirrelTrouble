import type { int32, LuaEntity, uint32, uint64 } from "factorio:runtime";
import type { ForestStash, RegionActivity, RegionSquirrels, RegionStashes, SquirrelRecord } from "../storage";

// Joins texts and numbers with `..`. A template such as `${region_x},` also calls tostring() for each number.
declare const concat: LuaConcat<int32 | string, int32 | string, string>;

export function region_key(region_x: int32, region_y: int32): string {
  return concat(region_x, concat(",", region_y));
}

export function parse_region_key(
  key: string | undefined,
): LuaMultiReturn<[region_x: int32 | undefined, region_y: int32 | undefined]> {
  const [region_x, region_y] = string.match(key ?? "", "^(%-?%d+),(%-?%d+)$");
  return $multi(tonumber(region_x), tonumber(region_y));
}

export function get_squirrel_store(): LuaMap<uint32, SquirrelRecord> {
  storage.squirrels ??= new LuaMap();
  return storage.squirrels;
}

/** The record stays while its entity is gone, until the next cleanup. Then the entity is nil. */
export function find_squirrel(
  squirrel_id: uint32 | undefined,
): LuaMultiReturn<[record: SquirrelRecord | undefined, entity: LuaEntity | undefined]> {
  const record = squirrel_id !== undefined ? get_squirrel_store().get(squirrel_id) : undefined;
  const entity = record && record.entity;
  return $multi(record, entity && entity.valid ? entity : undefined);
}

export function next_squirrel_id(): uint32 {
  storage.next_squirrel_id ??= 1;
  const squirrel_id = storage.next_squirrel_id;
  storage.next_squirrel_id = squirrel_id + 1;
  return squirrel_id;
}

export function get_surface_stashes(surface_index: uint32): LuaMap<uint32, ForestStash> {
  storage.squirrel_stashes ??= new LuaMap();
  storage.squirrel_stashes.set(surface_index, storage.squirrel_stashes.get(surface_index) ?? new LuaMap());
  return storage.squirrel_stashes.get(surface_index)!;
}

export function next_stash_id(): uint32 {
  storage.next_squirrel_stash_id ??= 1;
  const stash_id = storage.next_squirrel_stash_id;
  storage.next_squirrel_stash_id = stash_id + 1;
  return stash_id;
}

export function get_surface_region_activity(surface_index: uint32): LuaMap<string, RegionActivity> {
  storage.squirrel_region_activity ??= new LuaMap();
  storage.squirrel_region_activity.set(
    surface_index,
    storage.squirrel_region_activity.get(surface_index) ?? new LuaMap(),
  );
  return storage.squirrel_region_activity.get(surface_index)!;
}

export function get_surface_region_index(surface_index: uint32): LuaMap<string, RegionSquirrels> {
  storage.squirrel_region_index ??= new LuaMap();
  storage.squirrel_region_index.set(surface_index, storage.squirrel_region_index.get(surface_index) ?? new LuaMap());
  return storage.squirrel_region_index.get(surface_index)!;
}

export function get_region_squirrel_entry(surface_index: uint32, region_x: int32, region_y: int32): RegionSquirrels {
  const index = get_surface_region_index(surface_index);
  const key = region_key(region_x, region_y);
  index.set(key, index.get(key) ?? { ids: new LuaMap(), count: 0 });
  return index.get(key)!;
}

export function get_entity_squirrel_index(): LuaMap<uint64, uint32> {
  storage.squirrel_entity_index ??= new LuaMap();
  return storage.squirrel_entity_index;
}

export function get_surface_stashes_by_region(surface_index: uint32): LuaMap<string, RegionStashes> {
  storage.squirrel_stashes_by_region ??= new LuaMap();
  storage.squirrel_stashes_by_region.set(
    surface_index,
    storage.squirrel_stashes_by_region.get(surface_index) ?? new LuaMap(),
  );
  return storage.squirrel_stashes_by_region.get(surface_index)!;
}

export function get_region_stash_entry(surface_index: uint32, region_x: int32, region_y: int32): RegionStashes {
  const index = get_surface_stashes_by_region(surface_index);
  const key = region_key(region_x, region_y);
  index.set(key, index.get(key) ?? { ids: new LuaMap() });
  return index.get(key)!;
}

export function get_stash_target_counts(): LuaMap<uint32, uint32> {
  storage.squirrel_stash_target_counts ??= new LuaMap();
  return storage.squirrel_stash_target_counts;
}

export function get_target_cooldowns(): LuaMap<string, uint32> {
  storage.squirrel_target_cooldowns ??= new LuaMap();
  return storage.squirrel_target_cooldowns;
}

export function get_active_belt_riders(): LuaMap<uint32, true> {
  storage.squirrel_active_belt_riders ??= new LuaMap();
  return storage.squirrel_active_belt_riders;
}

export function get_belt_block_counts(): LuaMap<string, uint32> {
  storage.squirrel_belt_block_counts ??= new LuaMap();
  return storage.squirrel_belt_block_counts;
}
