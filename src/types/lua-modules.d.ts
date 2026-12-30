// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.retaliation.module" {
  import type { uint32 } from "factorio:runtime";

  export function process_feedback_expiry(tick: uint32): uint32;
}

declare module "scripts.squirrels.module" {
  import type { LuaEntity, uint32 } from "factorio:runtime";

  export function entity_for_squirrel_id(squirrel_id: uint32 | undefined): LuaEntity | undefined;
}
