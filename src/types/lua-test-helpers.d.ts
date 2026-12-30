// The test helpers that are still Lua, as far as TypeScript tests use them. A helper leaves this file when it is ported.

declare module "tests.squirrels.field" {
  import type { LuaEntity, LuaInventory, LuaSurface, MapPosition, uint32 } from "factorio:runtime";

  export const CENTER: MapPosition;
  export const TICK: uint32;
  export function surface(): LuaSurface;
  /** The place with this distance from the center. */
  export function at(dx: number, dy: number): MapPosition;
  export function set_up(): void;
  export function tear_down(): void;
  /** A region report with only the field that the squirrels read. */
  export function report(pressure: number): import("../scripts/regions/module").RegionReport;
  /** Without a position, it stands at the center. */
  export function place(name: string, position?: MapPosition): LuaEntity;
  /** Without a position, it stands at the center. */
  export function place_filled(
    name: string,
    item_name: string,
    count: uint32,
    position?: MapPosition,
  ): LuaMultiReturn<[container: LuaEntity, inventory: LuaInventory]>;
  /** The region of the center then has only this field. */
  export function set_habitat_pressure(pressure: number): void;
  /** Only for calls inside a test: a squirrel from before_each could walk before the test starts. */
  export function spawn_squirrel(
    position: MapPosition,
    home_position: MapPosition,
  ): import("../scripts/storage").SquirrelRecord;
}
