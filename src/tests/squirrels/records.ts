// Records of squirrels for tests that need only some fields.

import type { SquirrelInAnyMode, SquirrelRecord } from "../../scripts/storage";

export function record_with(fields: Partial<SquirrelInAnyMode>): SquirrelRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code reads only these fields
  return fields as SquirrelRecord;
}
