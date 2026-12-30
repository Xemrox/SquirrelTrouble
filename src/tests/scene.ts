// Prepares places for a test and cleans up after it. A place is an area of grass around a position
// that the test chooses, with no entities within CLEAR_RADIUS and no pollution.
// set_up and tear_down also reset the storage of the mod. For tests with two surfaces, create_second_surface
// adds one.

import type { BoundingBoxArray, int32, LuaEntity, LuaSurface, MapPosition, TileWrite, uint32 } from "factorio:runtime";
import { region_key } from "../scripts/regions/math";
import { region_area } from "../scripts/regions/module";
import { default_region, get_surface_regions } from "../scripts/regions/store";
import { ensure, type Region } from "../scripts/storage";

const TREE_NAME = "tree-01";
const GRASS_RADIUS = 32;
// Larger than the grass, because squirrels walk away and natural trees near the place count as forest.
const CLEAR_RADIUS = 64;
// FactorioTest keeps the state of the running tests in our storage.
const FACTORIO_TEST_KEY = "__factorio_test";

let places: MapPosition[] = [];
let tracked_entities: LuaEntity[] = [];
let second_surface: LuaSurface | undefined;

export function surface(): LuaSurface {
  return game.surfaces["nauvis"]!;
}

function generate_chunks(position: MapPosition, chunk_radius: uint32): void {
  surface().request_to_generate_chunks(position, chunk_radius);
  surface().force_generate_chunk_requests();
}

function area_around(position: MapPosition, radius: number): BoundingBoxArray {
  return [
    [position.x - radius, position.y - radius],
    [position.x + radius, position.y + radius],
  ];
}

/** Changes only the other tiles, because most set-ups find the grass of an earlier test. */
function lay_grass(place: MapPosition): void {
  const tiles: TileWrite[] = [];
  for (const tile of surface().find_tiles_filtered({
    area: area_around(place, GRASS_RADIUS),
    name: "grass-1",
    invert: true,
  })) {
    tiles.push({ name: "grass-1", position: tile.position });
  }
  surface().set_tiles(tiles, true);
}

/** Leaves the places without entities, pollution, and storage from before. */
function clear(): void {
  for (const place of places) {
    for (const entity of surface().find_entities_filtered({ area: area_around(place, CLEAR_RADIUS) })) {
      if (entity.valid && entity.type !== "character") entity.destroy();
    }
  }
  surface().clear_pollution();

  const stored: Record<string, unknown> = storage;
  for (const [key] of pairs(stored)) {
    if (key !== FACTORIO_TEST_KEY) stored[key] = undefined;
  }
  ensure();
}

export function set_up(...new_places: MapPosition[]): void {
  places = new_places;
  tracked_entities = [];
  for (const place of places) {
    generate_chunks(place, 2);
    lay_grass(place);
  }
  clear();
}

export function tear_down(): void {
  for (const entity of tracked_entities) {
    if (entity.valid) entity.destroy();
  }
  if (second_surface) {
    game.delete_surface(second_surface);
    second_surface = undefined;
  }
  clear();
}

/**
 * Creates a surface that `tear_down` deletes, with chunks around the position if there is one. Its index is higher than the
 * index of the surface of the scene.
 */
export function create_second_surface(position?: MapPosition): LuaSurface {
  assert(!second_surface, "the test has a second surface already");
  second_surface = game.create_surface(`second-test-surface-${game.tick}`);
  if (position) {
    second_surface.request_to_generate_chunks(position, 1);
    second_surface.force_generate_chunk_requests();
  }
  return second_surface;
}

/** Lets `tear_down` remove an entity that can be outside of the places, and returns it. */
export function track_entity(entity: LuaEntity): LuaEntity;
export function track_entity(entity: LuaEntity | undefined): LuaEntity | undefined;
export function track_entity(entity: LuaEntity | undefined): LuaEntity | undefined {
  if (entity) tracked_entities.push(entity);

  return entity;
}

function plant_tree(position: MapPosition): LuaEntity {
  return track_entity(surface().create_entity({ name: TREE_NAME, position }))!;
}

/** Plants rows of six trees, from the origin to the east and south. */
export function spawn_forest(count: uint32, origin: MapPosition): LuaEntity[] {
  const trees: LuaEntity[] = [];

  for (const index of $range(1, count)) {
    const x = origin.x + ((index - 1) % 6) * 4;
    const y = origin.y + math.floor((index - 1) / 6) * 4;
    trees.push(plant_tree({ x, y }));
  }

  return trees;
}

/** Plants trees in the whole region, which can be outside of the places. */
export function fill_region_with_forest(region_x: int32, region_y: int32, spacing: number): LuaEntity[] {
  const area = region_area(region_x, region_y);
  const trees: LuaEntity[] = [];

  generate_chunks(
    {
      x: (area.left_top.x + area.right_bottom.x) / 2,
      y: (area.left_top.y + area.right_bottom.y) / 2,
    },
    1,
  );
  for (const x of $range(area.left_top.x + 4, area.right_bottom.x - 4, spacing)) {
    for (const y of $range(area.left_top.y + 4, area.right_bottom.y - 4, spacing)) {
      trees.push(plant_tree({ x, y }));
    }
  }

  return trees;
}

/**
 * Sets the values of a region, so that a test of a decision needs no trees. Every value that is not named
 * gets its default. The region counts as just calculated, so the mod uses the values as they are for
 * constants.region_update_interval ticks, or until something changes the region.
 */
export function set_region_values(region_x: int32, region_y: int32, values: Partial<Region>): void {
  const surface_index = surface().index;
  const region = default_region(surface_index, region_x, region_y);
  const fields: { [Name in keyof Region]?: unknown } = region;
  for (const [name, value] of pairs(values)) {
    assert(fields[name] !== undefined, `a region has no value ${name}`);
    fields[name] = value;
  }
  region.dirty = false;
  region.last_updated_tick = game.tick;
  get_surface_regions(surface_index).set(region_key(region_x, region_y), region);
}
