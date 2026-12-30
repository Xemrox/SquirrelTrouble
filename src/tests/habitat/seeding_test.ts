// Behavioral tests for scripts/habitat/seeding.ts: which trees of real forests
// become nut trees and how many, the places of the starting grove, the
// unsupported-surface guard, and the seeded-chunk dedupe key bookkeeping.

import type { LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as habitat from "../../scripts/habitat/module";
import * as seeding from "../../scripts/habitat/seeding";
import * as world from "../../scripts/habitat/world";
import * as regions from "../../scripts/regions/module";
import type { Area } from "../../scripts/util/position";

/** The fields of a region report that these tests read. */
interface Report {
  nut_tree_count: number;
  forest_health: number;
}

/** Without `this: void`, a replacement gets its arguments shifted by one. */
type CreateEntity = (
  this: void,
  surface: LuaSurface,
  name: string,
  position: MapPosition,
  raise_built: boolean,
) => LuaEntity | undefined;

const surface = scene.surface;
const ORIGIN = { x: 1500, y: 1500 };
// A chunk inside of the place around ORIGIN.
const CHUNK_POSITION = { x: 47, y: 47 };
const CHUNK_AREA = {
  left_top: { x: CHUNK_POSITION.x * constants.chunk_size, y: CHUNK_POSITION.y * constants.chunk_size },
  right_bottom: {
    x: (CHUNK_POSITION.x + 1) * constants.chunk_size,
    y: (CHUNK_POSITION.y + 1) * constants.chunk_size,
  },
};
const CHUNK_FOREST_ORIGIN = { x: CHUNK_AREA.left_top.x + 2, y: CHUNK_AREA.left_top.y + 2 };

function area_around(center: MapPosition, radius: number): Area {
  return {
    left_top: { x: center.x - radius, y: center.y - radius },
    right_bottom: { x: center.x + radius, y: center.y + radius },
  };
}

/** A stand-in for a surface where no squirrels live. */
function unsupported_surface(): LuaSurface {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the check reads only these fields
  return { valid: true, name: "elsewhere", index: 999 } as LuaSurface;
}

/** A stand-in for the surface of the squirrels, on which the game lists exactly these trees in this order. */
function surface_that_lists(trees: LuaEntity[]): LuaSurface {
  const { valid, name, index } = surface();
  const find_entities_filtered = (): LuaEntity[] => trees;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the seeding uses only these fields
  return { valid, name, index, find_entities_filtered } as unknown as LuaSurface;
}

/** Lets the mod create its next entities with another function, until the test ends. */
function replace_create_entity(create: (real_create: CreateEntity) => CreateEntity): void {
  const changeable: { create_neutral_entity: CreateEntity } = world;
  const real_create = changeable.create_neutral_entity;
  changeable.create_neutral_entity = create(real_create);
  after_test(() => {
    changeable.create_neutral_entity = real_create;
  });
}

function nut_trees_in(area: Area): LuaEntity[] {
  return surface().find_entities_filtered({ area, name: constants.names.nut_tree });
}

function count_nut_trees(area: Area): uint32 {
  return surface().count_entities_filtered({ area, name: constants.names.nut_tree });
}

function remove_trees(area: Area): void {
  for (const tree of surface().find_entities_filtered({ area, type: "tree" })) tree.destroy();
}

/** Plants one regular tree at each offset, in the order of the list. */
function plant_trees(origin: MapPosition, offsets: readonly (readonly [dx: number, dy: number])[]): LuaEntity[] {
  const trees: LuaEntity[] = [];
  for (const [dx, dy] of offsets) trees.push(scene.spawn_forest(1, { x: origin.x + dx, y: origin.y + dy })[0]!);
  return trees;
}

/** The numbers of the trees that are gone, because seeding replaced them. The first tree has the number 1. */
function replaced(trees: LuaEntity[]): uint32[] {
  const numbers: uint32[] = [];
  trees.forEach((tree, index) => {
    if (!tree.valid) numbers.push(index + 1);
  });
  return numbers;
}

/** The report that other modules get, recomputed only when the region was marked as changed. */
function reported_nut_trees(position: MapPosition): number {
  return regions.get_region_report_at_position(surface(), position, { fresh: true }).nut_tree_count;
}

function ensure_grove_with_command(): uint32 {
  return remote.call<(surface_index: uint32) => uint32>(constants.mod_name, "ensure_starting_grove", surface().index);
}

describe("habitat.seeding submodule", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  it("refuses to seed on an unsupported surface", () => {
    assert.equal(0, seeding.seed_nut_trees_in_area(unsupported_surface(), area_around(ORIGIN, 24), 3, true));
  });

  it("returns zero when the area holds no convertible trees", () => {
    const empty_area = area_around({ x: ORIGIN.x + 200, y: ORIGIN.y + 200 }, 16);
    assert.equal(0, seeding.seed_nut_trees_in_area(surface(), empty_area, 3, true));
  });

  it("converts an explicit count of regular trees into nut trees", () => {
    scene.spawn_forest(6, ORIGIN);
    const seeded = seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2, true);

    assert.equal(2, seeded);
    assert.equal(2, count_nut_trees(area_around(ORIGIN, 32)));
  });

  it("does not turn dead trunks into nut trees", () => {
    const area = area_around(ORIGIN, 32);
    const trunks: LuaEntity[] = [];
    let x = ORIGIN.x;
    for (const name of constants.dead_tree_entity_names) {
      x += 4;
      const trunk = surface().create_entity({ name, position: { x, y: ORIGIN.y } });
      assert.is_not_nil(trunk);
      trunks.push(trunk!);
    }

    assert.equal(0, seeding.seed_nut_trees_in_area(surface(), area, 2, true));
    for (const trunk of trunks) assert.is_true(trunk.valid);
  });

  it("marks a chunk seeded even when sparse forest yields no nut trees", () => {
    // below nut_tree_seed_min_regular_trees and not allow_sparse_patch
    scene.spawn_forest(4, CHUNK_FOREST_ORIGIN);

    const seeded = seeding.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA);

    assert.equal(0, seeded);
    assert.equal(0, count_nut_trees(CHUNK_AREA));
    // the chunk is still flagged so it is not retried
    assert.same({ "47,47": true }, storage.seeded_chunks.get(surface().index));
  });

  it("seeds natural nut trees into dense forest areas", () => {
    scene.spawn_forest(24, ORIGIN);
    const area = area_around(ORIGIN, 32);

    const seeded = remote.call<(...values: number[]) => uint32>(
      constants.mod_name,
      "seed_nut_trees_in_area",
      surface().index,
      area.left_top.x,
      area.left_top.y,
      area.right_bottom.x,
      area.right_bottom.y,
      2,
    );
    const report = remote.call<(surface_index: uint32, x: number, y: number) => Report>(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y,
    );

    assert.equal(2, seeded);
    assert.equal(2, report.nut_tree_count);
    assert.is_true(report.forest_health > 0);
  });

  it("clamps explicit seeding to the available candidate trees", () => {
    scene.spawn_forest(2, ORIGIN);

    const seeded = habitat.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 24), 5, true);

    assert.equal(2, seeded);
    assert.equal(2, count_nut_trees(area_around(ORIGIN, 24)));
  });

  it("seeds each chunk only once", () => {
    scene.spawn_forest(18, CHUNK_FOREST_ORIGIN);

    const first = habitat.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA);
    const second = habitat.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA);

    assert.equal(1, first);
    assert.equal(0, second);
    assert.equal(1, count_nut_trees(CHUNK_AREA));
  });

  it("remembers all chunks that it seeded", () => {
    for (const x of [46, 47, 46]) seeding.seed_chunk(surface(), { x, y: 47 });

    assert.same({ "46,47": true, "47,47": true }, storage.seeded_chunks.get(surface().index));
  });

  it("seeds only the chunk itself when the caller gives no area", () => {
    scene.spawn_forest(18, CHUNK_FOREST_ORIGIN);
    const neighbours = scene.spawn_forest(30, { x: CHUNK_FOREST_ORIGIN.x, y: CHUNK_AREA.left_top.y - 24 });

    assert.equal(1, seeding.seed_chunk(surface(), CHUNK_POSITION));
    assert.equal(1, nut_trees_in(CHUNK_AREA).length);
    assert.same([], replaced(neighbours));
  });

  it("does not remember chunks of an unsupported surface", () => {
    const fake_surface = unsupported_surface();

    assert.equal(0, seeding.seed_chunk(fake_surface, CHUNK_POSITION, CHUNK_AREA));
    assert.is_nil(storage.seeded_chunks.get(fake_surface.index));
  });

  it("spreads the nut trees over the forest", () => {
    const row = plant_trees(ORIGIN, [
      [0, 0],
      [3, 0],
      [6, 0],
      [9, 0],
      [12, 0],
      [15, 0],
      [18, 0],
      [21, 0],
    ]);

    assert.equal(2, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2));

    // Two regular trees remain before, between, and after the nut trees.
    assert.same([3, 6], replaced(row));
  });

  it("chooses the same trees no matter in which order they appeared", () => {
    // Numbered from north to south, and from west to east in a row. The columns are not straight.
    const offsets = [
      [4, 0],
      [12, 0],
      [20, 0],
      [0, 4],
      [8, 4],
      [16, 4],
      [6, 8],
      [14, 8],
      [22, 8],
      [2, 12],
      [10, 12],
      [18, 12],
    ] as const;
    for (const planting_order of [
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
      [7, 2, 11, 4, 9, 1, 12, 6, 3, 10, 5, 8],
    ]) {
      const trees = new LuaTable<uint32, LuaEntity>();
      for (const number of planting_order) {
        trees.set(number, plant_trees(ORIGIN, [offsets[number - 1]!])[0]!);
      }

      seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2);

      const gone = planting_order.filter((number) => !trees.get(number).valid);
      table.sort(gone);
      assert.same([4, 8], gone);
      remove_trees(area_around(ORIGIN, 32));
    }
  });

  it("chooses the same trees no matter in which order the game lists them", () => {
    for (const listed of [
      [0, 1, 2, 3, 4, 5, 6, 7],
      [1, 2, 3, 4, 5, 6, 7, 0],
      [4, 0, 1, 5, 6, 7, 2, 3],
    ]) {
      const rows = plant_trees(ORIGIN, [
        [4, 0],
        [8, 0],
        [12, 0],
        [16, 0],
        [0, 4],
        [6, 4],
        [10, 4],
        [14, 4],
      ]);
      const trees = listed.map((index) => rows[index]!);

      assert.equal(2, seeding.seed_nut_trees_in_area(surface_that_lists(trees), area_around(ORIGIN, 32), 2));

      assert.same([3, 6], replaced(rows));
      remove_trees(area_around(ORIGIN, 32));
    }
  });

  it("does not choose full or picked nut trees again", () => {
    const nut_trees: LuaEntity[] = [];
    let x = ORIGIN.x;
    for (const name of [constants.names.nut_tree, constants.names.nut_tree_harvested]) {
      x += 4;
      const nut_tree = scene.track_entity(surface().create_entity({ name, position: { x, y: ORIGIN.y } }));
      nut_trees.push(nut_tree!);
    }
    const regular = plant_trees(ORIGIN, [[12, 0]]);

    assert.equal(1, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 3));

    assert.same([1], replaced(regular));
    assert.same([], replaced(nut_trees));
  });

  it("gives larger forests more nut trees, up to the limit", () => {
    const minimum = constants.nut_tree_seed_min_regular_trees;
    const per_nut_tree = constants.nut_trees_per_chunk_divisor;
    const limit = constants.max_nut_trees_per_chunk;
    const place = area_around(ORIGIN, 64);

    for (const { trees, nut_trees } of [
      { trees: minimum - 1, nut_trees: 0 },
      { trees: minimum, nut_trees: 1 },
      { trees: 2 * per_nut_tree - 1, nut_trees: 1 },
      { trees: 2 * per_nut_tree, nut_trees: 2 },
      { trees: (limit + 1) * per_nut_tree, nut_trees: limit },
    ]) {
      scene.spawn_forest(trees, { x: ORIGIN.x - 32, y: ORIGIN.y - 32 });

      const message = `${trees} trees`;
      assert.equal(nut_trees, seeding.seed_nut_trees_in_area(surface(), place), message);
      assert.equal(nut_trees, nut_trees_in(place).length, message);

      remove_trees(place);
    }
  });

  it("gives a small forest a nut tree when the caller allows it", () => {
    scene.spawn_forest(constants.nut_tree_seed_min_regular_trees - 1, ORIGIN);

    assert.equal(1, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), undefined, true));
  });

  it("does not count a nut tree that the game does not create", () => {
    scene.spawn_forest(1, ORIGIN);
    const region = regions.mark_dirty(surface().index, ORIGIN);
    region.dirty = false;
    replace_create_entity(() => () => undefined);

    assert.equal(0, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 8), 1));

    assert.is_false(region.dirty);
  });

  it("updates the region of a new nut tree", () => {
    scene.spawn_forest(1, ORIGIN);
    assert.equal(0, reported_nut_trees(ORIGIN));

    seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 8), 1);

    assert.equal(1, reported_nut_trees(ORIGIN));
  });
});

describe("habitat.seeding of the starting grove", () => {
  // Not the origin of the map, so that the grove must follow the start position.
  const spawn = { x: 1500, y: 1200 };
  const grove_area = area_around(spawn, constants.starting_grove_radius);
  let saved_spawn_position: MapPosition;

  before_each(() => {
    const force = game.forces.player!;
    saved_spawn_position = force.get_spawn_position(surface());
    force.set_spawn_position(spawn, surface());

    // One place is smaller than the grove, four places cover it. The fifth lays grass in the middle.
    const offset = constants.starting_grove_radius / 2;
    scene.set_up(
      spawn,
      { x: spawn.x - offset, y: spawn.y - offset },
      { x: spawn.x + offset, y: spawn.y - offset },
      { x: spawn.x - offset, y: spawn.y + offset },
      { x: spawn.x + offset, y: spawn.y + offset },
    );
  });

  after_each(() => {
    scene.tear_down();
    game.forces.player!.set_spawn_position(saved_spawn_position, surface());
  });

  function place_nut_tree(offset_x: number): void {
    assert.is_not_nil(
      surface().create_entity({ name: constants.names.nut_tree, position: { x: spawn.x + offset_x, y: spawn.y } }),
    );
  }

  it("guarantees a starting grove once and does not duplicate it later", () => {
    const first = ensure_grove_with_command();
    const after_first = count_nut_trees(grove_area);
    const second = ensure_grove_with_command();
    const after_second = count_nut_trees(grove_area);

    assert.is_true(first > 0);
    assert.is_true(after_first >= constants.starting_grove_target);
    assert.equal(0, second);
    assert.equal(after_first, after_second);
  });

  it("does nothing on an unsupported surface", () => {
    assert.equal(0, seeding.ensure_starting_grove(unsupported_surface()));
  });

  it("counts the nut trees that are already there and takes the others from the forest", () => {
    place_nut_tree(-20);
    place_nut_tree(20);
    const forest = scene.spawn_forest(4 * constants.starting_grove_target, { x: spawn.x, y: spawn.y - 80 });

    const created = seeding.ensure_starting_grove(surface());

    assert.equal(constants.starting_grove_target - 2, created);
    assert.equal(created, replaced(forest).length);
    assert.equal(constants.starting_grove_target, nut_trees_in(grove_area).length);
  });

  it("plants the missing nut trees when the forest is too small", () => {
    place_nut_tree(-20);
    const forest = scene.spawn_forest(2, { x: spawn.x, y: spawn.y - 80 });

    assert.equal(constants.starting_grove_target - 1, seeding.ensure_starting_grove(surface()));

    assert.same([1, 2], replaced(forest));
    assert.equal(constants.starting_grove_target, nut_trees_in(grove_area).length);
  });

  it("leaves trees outside of the grove alone", () => {
    const outside = constants.starting_grove_radius + 4;
    const trees = plant_trees(spawn, [
      [-outside, 0],
      [outside, 0],
      [0, -outside],
      [0, outside],
    ]);

    seeding.ensure_starting_grove(surface());

    assert.same([], replaced(trees));
    assert.equal(constants.starting_grove_target, nut_trees_in(grove_area).length);
  });

  it("plants the grove in a spiral that starts south of the east and turns to the south", () => {
    seeding.ensure_starting_grove(surface());

    for (const attempt of $range(1, constants.starting_grove_target)) {
      const angle = (attempt / constants.starting_grove_fallback_attempts) * 2 * math.pi;
      const distance = 18 + 4 * attempt;
      const position = { x: spawn.x + math.cos(angle) * distance, y: spawn.y + math.sin(angle) * distance };
      assert.equal(1, count_nut_trees(area_around(position, 1.5)), `tree ${attempt}`);
    }
  });

  it("plants each nut tree in the middle of a tile", () => {
    seeding.ensure_starting_grove(surface());

    for (const { position } of nut_trees_in(grove_area)) {
      assert.same({ x: math.floor(position.x) + 0.5, y: math.floor(position.y) + 0.5 }, position);
    }
  });

  it("leaves out a place without room and plants all nut trees elsewhere", () => {
    // Water around the first place of the spiral, wider than the search for a free tile.
    const lake = area_around({ x: spawn.x + 20, y: spawn.y + 8 }, 16);
    const tiles: { name: string; position: MapPosition }[] = [];
    for (const x of $range(lake.left_top.x, lake.right_bottom.x)) {
      for (const y of $range(lake.left_top.y, lake.right_bottom.y)) tiles.push({ name: "water", position: { x, y } });
    }
    surface().set_tiles(tiles);
    after_test(() => {
      for (const tile of tiles) tile.name = "grass-1";
      surface().set_tiles(tiles);
    });

    assert.equal(constants.starting_grove_target, seeding.ensure_starting_grove(surface()));

    assert.equal(0, count_nut_trees(lake));
    assert.equal(constants.starting_grove_target, count_nut_trees(grove_area));
  });

  it("plants the nut trees that the game did not create at other places", () => {
    let failures = 0;
    replace_create_entity((real_create) => (...values) => {
      if (failures < 2) {
        failures += 1;
        return undefined;
      }
      return real_create(...values);
    });

    assert.equal(constants.starting_grove_target, seeding.ensure_starting_grove(surface()));

    assert.equal(constants.starting_grove_target, count_nut_trees(grove_area));
  });

  it("raises no event for the nut trees of the forest and the others", () => {
    const raised: boolean[] = [];
    replace_create_entity((real_create) => (on_surface, name, position, raise_built) => {
      raised.push(raise_built);
      return real_create(on_surface, name, position, raise_built);
    });
    scene.spawn_forest(1, { x: spawn.x, y: spawn.y - 80 });

    seeding.ensure_starting_grove(surface());

    assert.same([false, false, false, false, false, false], raised);
  });

  it("plants the grove around the start position when there is no forest", () => {
    // Each region of the grove has a report from before the trees.
    const first = regions.position_to_region_coord(grove_area.left_top);
    const last = regions.position_to_region_coord(grove_area.right_bottom);
    for (const region_x of $range(first.x, last.x)) {
      for (const region_y of $range(first.y, last.y)) {
        assert.equal(0, reported_nut_trees(regions.region_area(region_x, region_y).left_top));
      }
    }

    seeding.ensure_starting_grove(surface());

    let nearest = math.huge;
    let farthest = 0;
    let on_different_sides = false;
    const nut_trees = nut_trees_in(grove_area);
    for (const tree of nut_trees) {
      assert.is_true(reported_nut_trees(tree.position) > 0, "the region knows its new nut tree");
      const x = tree.position.x - spawn.x;
      const y = tree.position.y - spawn.y;
      const distance = math.sqrt(x * x + y * y);
      nearest = math.min(nearest, distance);
      farthest = math.max(farthest, distance);
      for (const other of nut_trees) {
        // Negative when the start position sees the two trees more than a quarter turn apart.
        if (x * (other.position.x - spawn.x) + y * (other.position.y - spawn.y) < 0) on_different_sides = true;
      }
    }

    assert.equal(constants.starting_grove_target, nut_trees.length);
    assert.is_true(nearest >= 20, `the start position stays free, nearest tree at ${nearest}`);
    assert.is_true(farthest - nearest >= 10, "the trees do not stand on one circle");
    assert.is_true(on_different_sides, "the trees do not stand on one side only");
  });
});
