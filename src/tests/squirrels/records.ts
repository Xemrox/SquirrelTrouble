// Records of squirrels for tests that need only some fields, and the indexes that belong to records.

import type { LuaEntity, uint32, uint64 } from "factorio:runtime";
import type { RegionSquirrels, SquirrelInAnyMode, SquirrelMode, SquirrelRecord } from "../../scripts/storage";

export function record_with(fields: Partial<SquirrelInAnyMode>): SquirrelRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code reads only these fields
  return fields as SquirrelRecord;
}

/** Gives the record another mode, as `modes.begin` does. The other fields of the old mode stay. */
export function change_mode(record: SquirrelRecord, mode: SquirrelMode): void {
  const changeable: { mode: SquirrelMode } = record;
  changeable.mode = mode;
}

/** The entry of a region with these squirrels, as it is stored. */
export function region_of(...records: SquirrelRecord[]): RegionSquirrels {
  const ids = new LuaMap<uint32, true>();
  for (const record of records) ids.set(record.squirrel_id, true);
  return { ids, count: records.length };
}

/** The index of the entities, as it is stored for one squirrel. */
export function entity_index(entity: LuaEntity, squirrel_id: uint32): LuaMap<uint64, uint32> {
  const index = new LuaMap<uint64, uint32>();
  index.set(entity.unit_number!, squirrel_id);
  return index;
}
