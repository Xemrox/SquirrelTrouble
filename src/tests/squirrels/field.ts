// A small field with grass and nothing else, where the squirrel tests put belts, chests, and feeders
// around one center. No forest and no player are near, so nothing happens there on its own.

import type { LuaEntity, LuaInventory, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import type { RegionReport } from "../../scripts/regions/module";
import * as record_ops from "../../scripts/squirrels/record";
import * as storage_ops from "../../scripts/squirrels/storage";
import type { Region, SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";

export const CENTER: MapPosition = { x: 5400.5, y: 5200.5 };
export const TICK: uint32 = 100000;

export const surface: (this: void) => LuaSurface = scene.surface;

/** The place with this distance from the center. */
export function at(dx: number, dy: number): MapPosition {
  return { x: CENTER.x + dx, y: CENTER.y + dy };
}

export function set_up(): void {
  scene.set_up(CENTER);
}

export const tear_down: (this: void) => void = scene.tear_down;

/** The region of the center then has only this field. */
export function set_habitat_pressure(pressure: number): void {
  const coord = regions.position_to_region_coord(CENTER);
  const by_place = new LuaMap<string, Partial<Region>>();
  by_place.set(storage_ops.region_key(coord.x, coord.y), { habitat_pressure: pressure });
  storage.regions.set(surface().index, by_place);
}

/** A region report with only the field that the squirrels read. */
export function report(pressure: number): RegionReport {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the squirrels read only this field
  return { habitat_pressure: pressure } as RegionReport;
}

/** Without a position, it stands at the center. */
export function place(name: string, position: MapPosition = CENTER): LuaEntity {
  const entity = surface().create_entity({ name, position, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

/** Without a position, it stands at the center. */
export function place_filled(
  name: string,
  item_name: string,
  count: uint32,
  position?: MapPosition,
): LuaMultiReturn<[container: LuaEntity, inventory: LuaInventory]> {
  const container = place(name, position);
  const inventory = container.get_inventory(defines.inventory.chest)!;
  assert.equal(count, inventory.insert({ name: item_name, count }));
  return $multi(container, inventory);
}

/** Only for calls inside a test: a squirrel from before_each could walk before the test starts. */
export function spawn_squirrel(position: MapPosition, home_position: MapPosition): SquirrelRecord {
  const coord = regions.position_to_region_coord(CENTER);
  const squirrel = surface().create_entity({ name: constants.names.squirrel, position, force: "neutral" });
  assert.is_not_nil(squirrel);
  return record_ops.create_record(squirrel, home_position, coord.x, coord.y, TICK - 1000)!;
}
