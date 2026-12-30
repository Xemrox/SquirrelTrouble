// The test helpers that are still Lua, as far as TypeScript tests use them. A helper leaves this file when it is ported.

declare module "tests.player_messages" {
  import type { LocalisedString, LuaForce, LuaPlayer } from "factorio:runtime";

  /** Returns a stand-in that adds the key of each printed message to `shown`. */
  export function noting(
    original: LuaPlayer | LuaForce,
    shown: string[],
  ): { print: (this: void, message: LocalisedString) => void };
  /** Runs the action, and returns the keys of the messages to the first player and to its force. */
  export function during(action: (this: void) => void): string[];
}

declare module "tests.scene" {
  import type { int32, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";

  export function surface(): LuaSurface;
  export function set_up(...places: MapPosition[]): void;
  export function tear_down(): void;
  /** Creates a surface that `tear_down` deletes, with chunks around the position if there is one. */
  export function create_second_surface(position?: MapPosition): LuaSurface;
  /** Plants rows of six trees, from the origin to the east and south. */
  export function spawn_forest(count: uint32, origin: MapPosition): LuaEntity[];
  /** Plants trees in the whole region, which can be outside of the places. */
  export function fill_region_with_forest(region_x: int32, region_y: int32, spacing: number): LuaEntity[];
  /** Every value that is not named gets its default. The region counts as just calculated. */
  export function set_region_values(
    region_x: int32,
    region_y: int32,
    values: Partial<import("../scripts/storage").Region>,
  ): void;
  /** Lets `tear_down` remove an entity that can be outside of the places, and returns it. */
  export function track_entity<T extends LuaEntity | undefined>(entity: T): T;
}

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
