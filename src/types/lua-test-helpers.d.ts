// The test helpers that are still Lua, as far as TypeScript tests use them. A helper leaves this file when it is ported.

declare module "tests.squirrels.field" {
  import type { LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";

  export const CENTER: MapPosition;
  export function surface(): LuaSurface;
  /** The place with this distance from the center. */
  export function at(dx: number, dy: number): MapPosition;
  export function set_up(): void;
  export function tear_down(): void;
  /** A region report with only the field that the squirrels read. */
  export function report(pressure: number): import("../scripts/regions/module").RegionReport;
  /** Without a position, it stands at the center. */
  export function place(name: string, position?: MapPosition): LuaEntity;
  /** Only for calls inside a test: a squirrel from before_each could walk before the test starts. */
  export function spawn_squirrel(
    position: MapPosition,
    home_position: MapPosition,
  ): import("../scripts/storage").SquirrelRecord;
}

declare module "tests.squirrels.theft_scene" {
  import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";

  /** Builds belts to the east, and puts the items on them. `tear_down` of `tests.scene` removes the belts. */
  export function create_belt_line(
    origin: MapPosition,
    length: uint32,
    item_name: string,
    item_count: uint32,
  ): LuaEntity[];
}
