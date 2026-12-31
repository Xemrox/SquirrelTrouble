import type { int32, LuaEntity, uint32, uint64 } from "factorio:runtime";
import type {
  ForestStash,
  RegionActivity,
  RegionSquirrels,
  RegionStashes,
  SquirrelRecord,
  StorageBeforeEnsure,
} from "../storage";

// Squirrels can move before ensure() has completed an old save, so each function adds what is missing.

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
  const stored: StorageBeforeEnsure = storage;
  stored.squirrels ??= new LuaMap();
  return stored.squirrels;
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
  const stored: StorageBeforeEnsure = storage;
  const squirrel_id = stored.next_squirrel_id ?? 1;
  stored.next_squirrel_id = squirrel_id + 1;
  return squirrel_id;
}

/** The table of the surface. It is added when it is missing. */
function table_of_surface<Key extends string | uint32, Value>(
  tables: LuaMap<uint32, LuaMap<Key, Value>>,
  surface_index: uint32,
): LuaMap<Key, Value> {
  let of_surface = tables.get(surface_index);
  if (!of_surface) {
    of_surface = new LuaMap();
    tables.set(surface_index, of_surface);
  }
  return of_surface;
}

export function get_stashes(): LuaMap<uint32, LuaMap<uint32, ForestStash>> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_stashes ??= new LuaMap();
  return stored.squirrel_stashes;
}

export function get_surface_stashes(surface_index: uint32): LuaMap<uint32, ForestStash> {
  return table_of_surface(get_stashes(), surface_index);
}

export function next_stash_id(): uint32 {
  const stored: StorageBeforeEnsure = storage;
  const stash_id = stored.next_squirrel_stash_id ?? 1;
  stored.next_squirrel_stash_id = stash_id + 1;
  return stash_id;
}

export function get_surface_region_activity(surface_index: uint32): LuaMap<string, RegionActivity> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_region_activity ??= new LuaMap();
  return table_of_surface(stored.squirrel_region_activity, surface_index);
}

export function get_region_index(): LuaMap<uint32, LuaMap<string, RegionSquirrels>> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_region_index ??= new LuaMap();
  return stored.squirrel_region_index;
}

export function get_surface_region_index(surface_index: uint32): LuaMap<string, RegionSquirrels> {
  return table_of_surface(get_region_index(), surface_index);
}

export function get_region_squirrel_entry(surface_index: uint32, region_x: int32, region_y: int32): RegionSquirrels {
  const index = get_surface_region_index(surface_index);
  const key = region_key(region_x, region_y);
  let entry = index.get(key);
  if (!entry) {
    entry = { ids: new LuaMap(), count: 0 };
    index.set(key, entry);
  }
  return entry;
}

export function get_entity_squirrel_index(): LuaMap<uint64, uint32> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_entity_index ??= new LuaMap();
  return stored.squirrel_entity_index;
}

export function get_surface_stashes_by_region(surface_index: uint32): LuaMap<string, RegionStashes> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_stashes_by_region ??= new LuaMap();
  return table_of_surface(stored.squirrel_stashes_by_region, surface_index);
}

export function get_region_stash_entry(surface_index: uint32, region_x: int32, region_y: int32): RegionStashes {
  const index = get_surface_stashes_by_region(surface_index);
  const key = region_key(region_x, region_y);
  let entry = index.get(key);
  if (!entry) {
    entry = { ids: new LuaMap() };
    index.set(key, entry);
  }
  return entry;
}

export function get_stash_target_counts(): LuaMap<uint32, uint32> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_stash_target_counts ??= new LuaMap();
  return stored.squirrel_stash_target_counts;
}

export function get_target_cooldowns(): LuaMap<string, uint32> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_target_cooldowns ??= new LuaMap();
  return stored.squirrel_target_cooldowns;
}

export function get_active_belt_riders(): LuaMap<uint32, true> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_active_belt_riders ??= new LuaMap();
  return stored.squirrel_active_belt_riders;
}
