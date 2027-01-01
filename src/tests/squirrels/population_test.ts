// Behavioral tests for scripts/squirrels/population.ts: the places where squirrels appear, how many
// live in a region, their relocation, and the removal of distant squirrels, with real entities, trees, and storage.
// The tests "in the game" run ensure_population_in_region and seed_chunk_population through the debug remote.

import type {
  ChunkPosition,
  int32,
  LuaEntity,
  LuaForce,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  TileWrite,
  uint32,
} from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import type { SquirrelDebugReport } from "../../scripts/squirrels/debug";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import * as modes from "../../scripts/squirrels/modes";
import * as population from "../../scripts/squirrels/population";
import * as position_ops from "../../scripts/squirrels/position";
import * as record_ops from "../../scripts/squirrels/record";
import * as storage_ops from "../../scripts/squirrels/storage";
import type { Region, SquirrelInAnyMode, SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";
import * as theft_scene from "./theft_scene";

const AREA: MapPosition = { x: 300, y: 300 };
const TREE_NAME = "tree-01";
const surface = scene.surface;

function player(): LuaPlayer {
  return game.players[1]!;
}

function player_force(): LuaForce {
  return game.forces["player"]!;
}

function move_player(position: MapPosition): void {
  assert.is_true(player().teleport(position, surface()));
}

function distance(left: MapPosition, right: MapPosition): number {
  return math.sqrt((left.x - right.x) ** 2 + (left.y - right.y) ** 2);
}

function plant(position: MapPosition): void {
  assert.is_not_nil(scene.track_entity(surface().create_entity({ name: TREE_NAME, position })));
}

function lay_tiles(name: string, middle: MapPosition, half_size: uint32): void {
  const tiles: TileWrite[] = [];
  for (const x of $range(middle.x - half_size, middle.x + half_size - 1)) {
    for (const y of $range(middle.y - half_size, middle.y + half_size - 1)) tiles.push({ name, position: { x, y } });
  }
  surface().set_tiles(tiles, false);
}

function raise_island(position: MapPosition): void {
  lay_tiles("grass-1", position, 1);
}

function records(): SquirrelRecord[] {
  const list: SquirrelRecord[] = [];
  for (const [, record] of storage.squirrels) list.push(record);
  table.sort(list, (left, right) => left.squirrel_id < right.squirrel_id);
  return list;
}

function plant_in_chunk(target: LuaSurface, chunk: ChunkPosition, count: uint32): void {
  for (const index of $range(1, count)) {
    const position = { x: chunk.x * constants.chunk_size + index * 4, y: chunk.y * constants.chunk_size + 16 };
    assert.is_not_nil(target.create_entity({ name: TREE_NAME, position }));
  }
}

function place_tree(name: string, position: MapPosition): void {
  assert.is_not_nil(surface().create_entity({ name, position }));
}

function create_squirrel_in_region_9(): LuaMultiReturn<[record: SquirrelRecord, entity: LuaEntity]> {
  const position = { x: AREA.x + 5, y: AREA.y + 5 };
  const entity = surface().create_entity({ name: constants.names.squirrel, position, force: "neutral" });
  assert.is_not_nil(entity);
  return $multi(record_ops.create_record(entity, entity!.position, 9, 9, game.tick)!, entity!);
}

function force_region_squirrels(position: MapPosition): uint32 {
  return remote.call(constants.mod_name, "debug_force_region_squirrels", surface().index, position.x, position.y);
}

function squirrel_report(): SquirrelDebugReport {
  return remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index);
}

describe("squirrels.population submodule", () => {
  before_each(() => {
    scene.set_up(AREA);
  });

  after_each(scene.tear_down);

  it("finds a spawnable position near a clear anchor", () => {
    const position = population.spawn_position_near_anchor(surface(), AREA, 8, player_force(), undefined);

    assert.is_not_nil(position);
    assert.is_number(position!.x);
    assert.is_number(position!.y);
  });

  it("places a spawn near forest trees in a region", () => {
    for (const index of $range(1, 6)) {
      surface().create_entity({ name: TREE_NAME, position: { x: AREA.x + index * 2, y: AREA.y } });
    }

    const coord = regions.position_to_region_coord(AREA);
    const position = population.eligible_spawn_position(surface(), coord.x, coord.y, 0, player_force());

    assert.is_not_nil(position);
  });

  it("places every spawn near the living tree and none near saplings or dead trunks", () => {
    const coord = regions.position_to_region_coord(AREA);
    const area = regions.region_area(coord.x, coord.y);
    const living = { x: area.left_top.x + 8, y: area.left_top.y + 8 };
    place_tree(TREE_NAME, living);
    place_tree(constants.names.nut_sapling, { x: area.right_bottom.x - 8, y: area.right_bottom.y - 8 });
    let x = area.right_bottom.x - 8;
    for (const name of constants.dead_tree_entity_names) {
      x -= 4;
      place_tree(name, { x, y: area.right_bottom.y - 8 });
    }

    for (const existing_count of $range(0, 3)) {
      const position = population.eligible_spawn_position(surface(), coord.x, coord.y, existing_count, player_force());
      assert.is_not_nil(position);
      const dx = position!.x - living.x;
      const dy = position!.y - living.y;
      assert.is_true(dx * dx + dy * dy <= 15 * 15);
    }
  });

  it("seeds no squirrel in a new chunk that has only saplings and dead trunks", () => {
    const chunk = { x: math.floor(AREA.x / constants.chunk_size), y: math.floor(AREA.y / constants.chunk_size) };
    const area = {
      left_top: { x: chunk.x * constants.chunk_size, y: chunk.y * constants.chunk_size },
      right_bottom: { x: (chunk.x + 1) * constants.chunk_size, y: (chunk.y + 1) * constants.chunk_size },
    };
    for (const column of $range(1, constants.squirrel_chunk_seed_min_tree_count)) {
      place_tree("dry-tree", { x: area.left_top.x + column * 4, y: area.left_top.y + 8 });
      place_tree(constants.names.nut_sapling, { x: area.left_top.x + column * 4, y: area.left_top.y + 16 });
    }

    population.seed_chunk_population(surface(), chunk, area, game.tick);
    assert.equal(0, surface().count_entities_filtered({ area, name: constants.names.squirrel }));
  });

  it("counts squirrels recorded in a region index entry", () => {
    const entry = storage_ops.get_region_squirrel_entry(surface().index, 9, 9);
    entry.count = 3;

    assert.equal(3, population.count_region_squirrels(surface().index, 9, 9));
  });

  it("tells apart regions whose numbers look alike in a row", () => {
    // Without separators, the active regions and the regions of the squirrels would have the same names.
    const cases = [
      { active: { surface_index: 1, region_x: 1, region_y: 11 }, own: { surface_index: 1, region_x: 11, region_y: 1 } },
      { active: { surface_index: 1, region_x: 11, region_y: 1 }, own: { surface_index: 11, region_x: 1, region_y: 1 } },
    ];
    for (const { active, own } of cases) {
      const [record, entity] = create_squirrel_in_region_9();
      record_ops.unindex_record(record);
      record.surface_index = own.surface_index;
      record.region_x = own.region_x;
      record.region_y = own.region_y;
      record_ops.index_record(record);

      population.remove_distant_squirrels([active]);

      assert.is_nil(storage.squirrels.get(record.squirrel_id));
      assert.is_false(entity.valid);
    }
  });

  it("ignores a region index entry with a broken key", () => {
    const [record] = create_squirrel_in_region_9();
    const ids = new LuaMap<uint32, true>();
    ids.set(record.squirrel_id, true);
    storage_ops.get_surface_region_index(surface().index).set("broken", { ids, count: 1 });

    population.remove_distant_squirrels([{ surface_index: surface().index, region_x: 9, region_y: 9 }]);

    assert.equal(record, storage.squirrels.get(record.squirrel_id));
  });

  it("removes squirrels in regions that are not active", () => {
    const [record, entity] = create_squirrel_in_region_9();

    population.remove_distant_squirrels([]);

    assert.is_nil(storage.squirrels.get(record.squirrel_id));
    assert.equal(0, population.count_region_squirrels(surface().index, 9, 9));
    assert.is_false(entity.valid);
  });

  it("keeps squirrels whose region is in the active set", () => {
    const [record, entity] = create_squirrel_in_region_9();

    population.remove_distant_squirrels([{ surface_index: surface().index, region_x: 9, region_y: 9 }]);

    assert.equal(record, storage.squirrels.get(record.squirrel_id));
    assert.is_true(entity.valid);
  });

  it("treats the engineer and the map view as active places", () => {
    const engineer = player().character!;
    const engineer_position = player().physical_position;
    player().set_controller({ type: defines.controllers.remote, surface: surface(), position: AREA });
    const coords = population.active_region_coords();
    const near_engineer = position_ops.position_respects_player_buffer(surface().index, engineer_position, 10);
    const near_view = position_ops.position_respects_player_buffer(surface().index, AREA, 10);
    player().set_controller({ type: defines.controllers.character, character: engineer });

    const active = new LuaSet<string>();
    for (const coord of coords) active.add(`${coord.region_x}:${coord.region_y}`);
    const engineer_region = regions.position_to_region_coord(engineer_position);
    const view_region = regions.position_to_region_coord(AREA);
    assert.is_true(active.has(`${engineer_region.x}:${engineer_region.y}`));
    assert.is_true(active.has(`${view_region.x}:${view_region.y}`));
    assert.is_false(near_engineer);
    assert.is_false(near_view);
  });
});

describe("squirrels.population in the game", () => {
  const BELT_ORIGIN = theft_scene.BELT_ORIGIN;
  const CHEST_ORIGIN = theft_scene.CHEST_ORIGIN;
  const { fill_region_with_forest, spawn_forest, track_entity } = scene;

  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("seeds initial squirrel presence during chunk generation for forested chunks", () => {
    const chunk_x = math.floor(BELT_ORIGIN.x / constants.chunk_size);
    const chunk_y = math.floor(BELT_ORIGIN.y / constants.chunk_size);

    for (const x of $range(4, constants.chunk_size - 4, 5)) {
      for (const y of $range(4, constants.chunk_size - 4, 5)) {
        track_entity(
          surface().create_entity({
            name: TREE_NAME,
            position: { x: chunk_x * constants.chunk_size + x, y: chunk_y * constants.chunk_size + y },
          }),
        );
      }
    }

    const created = remote.call(constants.mod_name, "debug_seed_squirrel_chunk", surface().index, chunk_x, chunk_y);

    assert.equal(1, created);
    assert.equal(1, squirrel_report().squirrels.length);
  });

  it("spawns visible squirrels only in eligible forest-edge regions", () => {
    const barren = force_region_squirrels(CHEST_ORIGIN);

    spawn_forest(18, BELT_ORIGIN);
    const created = force_region_squirrels(BELT_ORIGIN);

    assert.equal(0, barren);
    assert.is_true(created >= 2);
    assert.equal(created, squirrel_report().squirrels.length);
  });

  it("scales regional squirrel population with forest density", () => {
    spawn_forest(12, CHEST_ORIGIN);

    const dense_coord = regions.position_to_region_coord(BELT_ORIGIN);
    fill_region_with_forest(dense_coord.x, dense_coord.y, 5);

    const sparse_created = force_region_squirrels(CHEST_ORIGIN);
    const dense_created = force_region_squirrels(BELT_ORIGIN);

    assert.is_true(sparse_created >= 2);
    assert.is_true(dense_created > sparse_created);
  });

  it("prefers spawning squirrels outside the player's immediate view when the forest has space", () => {
    const coord = regions.position_to_region_coord(BELT_ORIGIN);

    fill_region_with_forest(coord.x, coord.y, 6);
    player().teleport({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y + 8 }, surface());

    const created = force_region_squirrels(BELT_ORIGIN);
    const report = squirrel_report();

    assert.is_true(created >= 1);
    assert.is_true(report.squirrels.length >= 1);

    for (const squirrel of report.squirrels) {
      const dx = squirrel.position.x - player().position.x;
      const dy = squirrel.position.y - player().position.y;

      assert.is_true(dx * dx + dy * dy >= constants.squirrel_spawn_relaxed_player_buffer ** 2);
    }
  });

  it("replenishes regional squirrel population after a squirrel is removed", () => {
    spawn_forest(24, BELT_ORIGIN);
    player().teleport(BELT_ORIGIN, surface());
    force_region_squirrels(BELT_ORIGIN);

    const before = squirrel_report();

    assert.is_true(before.squirrels.length >= 2);
    const { character, force } = player();
    assert.is_true(squirrels.entity_for_squirrel_id(before.squirrels[0]!.squirrel_id)!.die(force, character));

    const after_loss = squirrel_report();
    const replenished = force_region_squirrels(BELT_ORIGIN);
    const final = squirrel_report();

    assert.equal(before.squirrels.length - 1, after_loss.squirrels.length);
    assert.equal(1, replenished);
    assert.equal(before.squirrels.length, final.squirrels.length);
  });
});

describe("squirrels.population in one region", () => {
  const REGION_X = 4;
  const REGION_Y = 4;
  // The middle of the region. The grass of tests/scene.ts around it covers exactly the region.
  const CENTER: MapPosition = {
    x: (REGION_X + 0.5) * constants.region_tile_span,
    y: (REGION_Y + 0.5) * constants.region_tile_span,
  };
  const MIN_TREES = constants.squirrel_min_tree_count;
  const STABLE_TREES = constants.squirrel_stable_tree_count;
  const DENSE_TREES = constants.squirrel_dense_tree_count;
  const MIN_HEALTH = constants.squirrel_min_forest_health;
  const LIMIT = constants.max_visible_squirrels_per_region;
  const DIAGONALS: { x: number; y: number }[] = [
    { x: 1, y: 1 },
    { x: -1, y: 1 },
    { x: 1, y: -1 },
    { x: -1, y: -1 },
  ];
  let player_position: MapPosition;
  /** The ground before the flood. */
  let flooded_tiles: TileWrite[] = [];

  before_each(() => {
    scene.set_up(CENTER);
    player_position = player().position;
  });
  after_each(() => {
    player().teleport(player_position, surface());
    surface().set_tiles(flooded_tiles, false);
    flooded_tiles = [];
    scene.tear_down();
  });

  function from_center(dx: number, dy: number): MapPosition {
    return { x: CENTER.x + dx, y: CENTER.y + dy };
  }

  /** Also floods the land around the region, because the search reaches a few tiles over its edge. */
  function flood_region(): void {
    const half_size = constants.region_tile_span / 2 + 16;
    if (flooded_tiles.length === 0) {
      const dry_tiles = surface().find_tiles_filtered({
        area: [from_center(-half_size, -half_size), from_center(half_size, half_size)],
      });
      for (const tile of dry_tiles) flooded_tiles.push({ name: tile.name, position: tile.position });
    }
    lay_tiles("water", CENTER, half_size);
  }

  function spawn_position(existing_count?: uint32): MapPosition {
    const position = population.eligible_spawn_position(surface(), REGION_X, REGION_Y, existing_count, player_force());
    assert.is_not_nil(position);
    return position!;
  }

  /** Runs the updates of the region until no more squirrels appear, and removes the squirrels again. */
  function squirrels_after_updates(values: Partial<Region>): uint32 {
    scene.set_region_values(REGION_X, REGION_Y, {
      tree_count: MIN_TREES,
      forest_health: MIN_HEALTH,
      squirrel_trust: 0,
      habitat_pressure: 0,
      squirrel_unrest: 0,
      ...values,
    });
    for (const _ of $range(1, LIMIT + 2)) {
      population.ensure_population_in_region(surface(), REGION_X, REGION_Y, game.tick);
    }
    const count = population.count_region_squirrels(surface().index, REGION_X, REGION_Y);
    population.remove_distant_squirrels([]);
    return count;
  }

  function assert_counts(value_name: keyof Region, cases: [value: number, expected: uint32][]): void {
    for (const [value, expected] of cases) {
      const count = squirrels_after_updates({ [value_name]: value });
      assert(count === expected, `${value_name} ${value} gives ${count} squirrels, not ${expected}`);
    }
  }

  describe("number of squirrels", () => {
    it("is zero with too few trees or too little forest health", () => {
      assert.equal(1, squirrels_after_updates({}));
      assert.equal(0, squirrels_after_updates({ tree_count: MIN_TREES - 1, forest_health: 100 }));
      assert.equal(0, squirrels_after_updates({ tree_count: DENSE_TREES, forest_health: MIN_HEALTH - 1 }));
    });

    it("grows with the number of trees", () => {
      const step = constants.squirrel_tree_count_per_population_step;
      // The first step of the tree count ends at the dense forest, so two squirrels come at once there.
      assert.equal(DENSE_TREES, MIN_TREES + step);
      assert_counts("tree_count", [
        [STABLE_TREES - 1, 1],
        [STABLE_TREES, 2],
        [DENSE_TREES - 1, 2],
        [DENSE_TREES, 4],
        [DENSE_TREES + step - 1, 4],
        [DENSE_TREES + step, 5],
      ]);
    });

    it("grows with forest health", () => {
      assert_counts("forest_health", [
        [24, 1],
        [25, 2],
        [39, 2],
        [40, 3],
        [100, 3],
      ]);
    });

    it("grows with the trust of the squirrels", () => {
      assert_counts("squirrel_trust", [
        [34, 1],
        [35, 2],
        [49, 2],
        [50, 3],
        [100, 3],
      ]);
    });

    it("grows with habitat pressure", () => {
      assert_counts("habitat_pressure", [
        [39, 1],
        [40, 2],
        [59, 2],
        [60, 3],
        [100, 3],
      ]);
    });

    it("grows with the unrest of the squirrels", () => {
      assert_counts("squirrel_unrest", [
        [34, 1],
        [35, 2],
        [54, 2],
        [55, 3],
        [100, 3],
      ]);
    });

    it("stops at the limit for a region", () => {
      const step = constants.squirrel_tree_count_per_population_step;
      // With high pressure, the dense forest has six squirrels. Two more steps of trees reach the limit.
      const at_limit = DENSE_TREES + 2 * step;
      assert.equal(LIMIT - 1, squirrels_after_updates({ tree_count: at_limit - 1, habitat_pressure: 100 }));
      assert.equal(LIMIT, squirrels_after_updates({ tree_count: at_limit, habitat_pressure: 100 }));
      assert.equal(LIMIT, squirrels_after_updates({ tree_count: at_limit + step, habitat_pressure: 100 }));
    });
  });

  describe("place near an anchor", () => {
    it("is on the side away from the player, whatever that side is", () => {
      const buffer = constants.squirrel_spawn_player_buffer;
      const radius = 8;
      for (const step of $range(0, 7)) {
        const angle = (step * math.pi) / 4;
        move_player(from_center(12 * math.cos(angle), 12 * math.sin(angle)));
        const found = population.spawn_position_near_anchor(surface(), CENTER, radius, player_force(), buffer);
        assert(found, `no place with the player at direction ${step}`);
        const position = found!;
        assert.is_true(distance(position, player().position) >= buffer);
        assert.is_true(distance(position, CENTER) <= radius + 0.01);
      }
    });

    it("is searched up to the given radius and not closer to the player than allowed", () => {
      move_player(CENTER);
      const buffer = constants.squirrel_spawn_relaxed_player_buffer;
      const force = player_force();
      const position = population.spawn_position_near_anchor(surface(), CENTER, buffer + 2, force, buffer);
      assert.is_not_nil(position);
      assert.is_true(distance(position!, CENTER) >= buffer);
      assert.is_nil(population.spawn_position_near_anchor(surface(), CENTER, buffer - 2, force, buffer));
    });
  });

  describe("place in the region", () => {
    it("is at the trees farthest from the player, and each squirrel gets another tree", () => {
      const offsets = [-25, -15, -5, 5, 15, 25];
      for (const dx of offsets) plant(from_center(dx, 0));

      function nearest_offset(position: MapPosition): number {
        let nearest = offsets[0]!;
        for (const dx of offsets) {
          if (distance(position, from_center(dx, 0)) < distance(position, from_center(nearest, 0))) nearest = dx;
        }
        return nearest;
      }

      for (const side of [-1, 1]) {
        move_player(from_center(side * 50, 0));
        const used: number[] = [];
        for (const existing_count of $range(0, 4)) used.push(nearest_offset(spawn_position(existing_count)));
        // Only the four farthest trees count, so the fifth squirrel is at the first tree again.
        assert.same([side * -25, side * -15, side * -5, side * 5, side * -25], used);
      }
    });

    it("is close to the tree when only a place diagonal to it is free", () => {
      for (const side of DIAGONALS) {
        flood_region();
        plant(CENTER);
        const near = from_center(side.x * 12, side.y * 12);
        raise_island(near);
        for (const corner of DIAGONALS) raise_island(from_center(corner.x * 24, corner.y * 24));
        assert.is_true(distance(spawn_position(), near) <= 2);
      }
    });

    it("is found in every part of a region without trees", () => {
      flood_region();
      for (const dx of [-30, 0, 30]) {
        for (const dy of [-30, 0, 30]) {
          const island = from_center(dx, dy);
          raise_island(island);
          assert.is_true(distance(spawn_position(), island) <= 2);
          lay_tiles("water", island, 1);
        }
      }
      assert.is_nil(population.eligible_spawn_position(surface(), REGION_X, REGION_Y, 0, player_force()));
    });

    it("is in the quarter opposite to the player in a region without trees", () => {
      for (const side of DIAGONALS) {
        move_player(from_center(side.x * 24, side.y * 24));
        const position = spawn_position();
        assert.is_true((position.x - CENTER.x) * side.x < 0);
        assert.is_true((position.y - CENTER.y) * side.y < 0);
      }
    });
  });

  it("fills the regions around the player in an update, and puts distant squirrels away", () => {
    move_player(CENTER);
    plant(from_center(-10, 0));
    scene.set_region_values(REGION_X, REGION_Y, { tree_count: DENSE_TREES, forest_health: 100 });
    const distant = record_ops.create_record(
      surface().create_entity({ name: constants.names.squirrel, position: from_center(10, 10), force: "neutral" }),
      CENTER,
      REGION_X + constants.squirrel_active_region_radius + 1,
      REGION_Y,
      game.tick,
    )!;

    population.update(game.tick);

    assert.is_nil(storage.squirrels.get(distant.squirrel_id));
    assert.is_false(distant.entity.valid);
    assert.equal(1, population.count_region_squirrels(surface().index, REGION_X, REGION_Y));
  });

  it("adds one squirrel in an update, and a full region uses different trees", () => {
    for (const dx of [-25, -15, -5, 5, 15, 25]) {
      for (const dy of [-20, 0, 20]) plant(from_center(dx, dy));
    }
    scene.set_region_values(REGION_X, REGION_Y, { tree_count: DENSE_TREES, forest_health: 100 });

    assert.equal(1, population.ensure_population_in_region(surface(), REGION_X, REGION_Y, game.tick));
    assert.is_true(population.ensure_population_in_region(surface(), REGION_X, REGION_Y, game.tick, true) >= 3);

    const found = records();
    for (const first of $range(0, 3)) {
      for (const second of $range(first + 1, 3)) {
        assert.is_true(distance(found[first]!.home_position, found[second]!.home_position) > 5);
      }
    }
  });

  it("lets a new squirrel make its first decision at once", () => {
    plant(from_center(0, 0));
    scene.set_region_values(REGION_X, REGION_Y, { tree_count: DENSE_TREES, forest_health: 100 });

    population.ensure_population_in_region(surface(), REGION_X, REGION_Y, game.tick);

    assert.equal("roam", records()[0]!.mode);
  });

  it("adds no squirrel to a healthy region under water", () => {
    flood_region();
    scene.set_region_values(REGION_X, REGION_Y, { tree_count: DENSE_TREES, forest_health: 100 });

    assert.equal(0, population.ensure_population_in_region(surface(), REGION_X, REGION_Y, game.tick));
    assert.same({}, storage.squirrels);
  });

  it("uses the first trees that it finds when no player is on the surface", () => {
    for (const dx of [-25, -15, -5, 5, 15, 25]) plant(from_center(dx, 0));
    const area = regions.region_area(REGION_X, REGION_Y);
    const trees = surface().find_entities_filtered({ area, name: TREE_NAME });
    assert.equal(6, trees.length);
    assert.is_true(player().teleport({ x: 0, y: 0 }, scene.create_second_surface({ x: 0, y: 0 })));

    for (const existing_count of $range(0, 3)) {
      assert.is_true(distance(spawn_position(existing_count), trees[existing_count]!.position) < 5);
    }
  });

  it("counts a region once when the engineer and the map view are in it", () => {
    move_player(CENTER);
    const engineer = player().character!;
    player().set_controller({ type: defines.controllers.remote, surface: surface(), position: from_center(5, 5) });
    const coords = population.active_region_coords();
    player().set_controller({ type: defines.controllers.character, character: engineer });

    assert.equal((2 * constants.squirrel_active_region_radius + 1) ** 2, coords.length);
  });

  it("treats exactly the regions around the player as active", () => {
    move_player(CENTER);
    const radius = constants.squirrel_active_region_radius;
    const seen = new LuaSet<string>();
    for (const coord of population.active_region_coords()) {
      assert.equal(surface().index, coord.surface_index);
      assert.is_true(math.abs(coord.region_x - REGION_X) <= radius);
      assert.is_true(math.abs(coord.region_y - REGION_Y) <= radius);
      seen.add(`${coord.region_x}:${coord.region_y}`);
    }
    assert.equal((2 * radius + 1) ** 2, table_size(seen));
  });

  describe("new chunk", () => {
    const CHUNK: ChunkPosition = {
      x: REGION_X * constants.region_chunk_span,
      y: REGION_Y * constants.region_chunk_span + 1,
    };
    const MIN_SEED_TREES = constants.squirrel_chunk_seed_min_tree_count;
    let other_surfaces: LuaSurface[] = [];

    after_each(() => {
      for (const other of other_surfaces) game.delete_surface(other);
      other_surfaces = [];
    });

    it("gets a squirrel of its region only with enough trees", () => {
      plant_in_chunk(surface(), CHUNK, MIN_SEED_TREES - 1);
      assert.equal(0, population.seed_chunk_population(surface(), CHUNK));
      assert.equal(0, records().length);

      plant({ x: CHUNK.x * constants.chunk_size + 16, y: CHUNK.y * constants.chunk_size + 24 });
      assert.equal(1, population.seed_chunk_population(surface(), CHUNK));
      assert.equal(1, population.count_region_squirrels(surface().index, REGION_X, REGION_Y));
      assert.equal(game.tick, records()[0]!.next_decision_tick);
    });

    it("gets no squirrel when its region already has four", () => {
      plant_in_chunk(surface(), CHUNK, MIN_SEED_TREES);
      for (const _ of $range(1, 4)) assert.equal(1, population.seed_chunk_population(surface(), CHUNK));
      assert.equal(0, population.seed_chunk_population(surface(), CHUNK));

      const entry = storage_ops.get_region_squirrel_entry(surface().index, REGION_X, REGION_Y);
      assert.equal(4, entry.count);
      entry.count = 5;
      assert.equal(0, population.seed_chunk_population(surface(), CHUNK));
    });

    it("gets no squirrel when every place is under water", () => {
      flood_region();
      plant_in_chunk(surface(), CHUNK, MIN_SEED_TREES);
      assert.equal(0, population.seed_chunk_population(surface(), CHUNK));
    });

    it("gets no squirrel on another surface or without one", () => {
      assert.equal(0, population.seed_chunk_population(undefined, CHUNK));
      for (const name of ["a-forest", "z-forest"]) {
        const other = game.create_surface(name);
        other_surfaces.push(other);
        other.request_to_generate_chunks([16, 16], 1);
        other.force_generate_chunk_requests();
        const tiles: TileWrite[] = [];
        for (const x of $range(0, constants.chunk_size - 1)) {
          for (const y of $range(0, constants.chunk_size - 1)) tiles.push({ name: "grass-1", position: { x, y } });
        }
        other.set_tiles(tiles);
        plant_in_chunk(other, { x: 0, y: 0 }, MIN_SEED_TREES);
        assert.equal(0, population.seed_chunk_population(other, { x: 0, y: 0 }));
      }
      assert.equal(0, records().length);
    });
  });
});

describe("squirrels.population relocation", () => {
  let squirrel_id: uint32;
  let record: SquirrelRecord;

  before_each(() => {
    theft_scene.set_up();
    // The game loop removes a squirrel that is more than one region away from every player.
    player().teleport({ x: theft_scene.BELT_ORIGIN.x + 3, y: theft_scene.BELT_ORIGIN.y }, surface());
    squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, theft_scene.BELT_ORIGIN, game.tick)!;
    record = storage.squirrels.get(squirrel_id)!;
    assert.is_not_nil(record);
  });

  after_each(() => {
    squirrels_debug.debug_clear_surface(surface().index);
    theft_scene.tear_down();
  });

  function scare_and_relocate(): void {
    squirrels.on_hurt(record.entity, game.tick, player());
    assert.equal("flee", record.mode);
    // Only a squirrel that rests during its flight has this value.
    record.flight_goal_min_distance_squared = 1;

    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    assert.is_table(population.relocate(squirrel_id, coord.x + 1, coord.y, game.tick));
  }

  it("lets a scared squirrel forget its fear and its flight", () => {
    scare_and_relocate();

    assert.is_nil(record.feared_player_index);
    assert.is_nil(record.fear_until_tick);
    assert.is_nil(record.fear_position);
    assert.is_nil(record.flight_goal_position);
    assert.is_nil(record.flight_nearest_goal_distance);
    assert.is_nil(record.flight_nearest_goal_tick);
    assert.is_nil(record.flight_goal_min_distance_squared);
  });

  it("ends what the squirrel did before", () => {
    const belt_position = { x: theft_scene.BELT_ORIGIN.x + 2, y: theft_scene.BELT_ORIGIN.y };
    const belt = theft_scene.place("transport-belt", belt_position);
    belt_theft.start_belt_block(record, record.entity, belt, game.tick);
    const changeable: SquirrelInAnyMode = record;
    changeable.feeder_nibbles_remaining = 2;
    assert.equal(constants.names.squirrel_sitting, record.entity.name);

    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    assert.is_table(population.relocate(squirrel_id, coord.x + 1, coord.y, game.tick));

    assert.equal("idle", record.mode);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.equal(squirrel_id, squirrels.squirrel_id_for_entity(record.entity));
    assert.is_nil(record.target);
    assert.is_nil(record.belt_ride);
    assert.is_nil(record.blocking_until_tick);
    assert.is_nil(record.feeder_nibbles_remaining);
    assert.same({}, storage.squirrel_active_belt_riders);
  });

  it("lets a scared squirrel stay calm at its first decision in the new home", () => {
    scare_and_relocate();

    // Shorter than the fear.
    squirrels_debug.debug_advance_runtime(constants.squirrel_decision_interval + constants.squirrel_update_interval);

    assert.equal(record, storage.squirrels.get(squirrel_id));
    assert.not_equal("idle", record.mode);
    assert.not_equal("flee", record.mode);
  });

  // Farther away than the regions around the player in which other squirrels live.
  const DISTANT_REGIONS = 3;

  function relocate_far_away(): LuaMultiReturn<[region_x: int32, region_y: int32]> {
    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    const region_x = coord.x + DISTANT_REGIONS;
    surface().request_to_generate_chunks(regions.region_area(region_x, coord.y).left_top, 3);
    surface().force_generate_chunk_requests();
    assert.is_table(population.relocate(squirrel_id, region_x, coord.y, game.tick));
    return $multi(region_x, coord.y);
  }

  it("keeps a relocated squirrel although no player is near, and still removes an ordinary one", () => {
    relocate_far_away();
    const home = record.home_position;
    const beside = { x: home.x + 4, y: home.y };
    const ordinary_id = squirrels_debug.debug_spawn_squirrel(surface().index, beside, game.tick)!;
    assert.is_not_nil(storage.squirrels.get(ordinary_id));

    squirrels_debug.debug_advance_runtime(constants.squirrel_update_interval);

    assert.equal(record, storage.squirrels.get(squirrel_id));
    assert.is_true(record.entity.valid);
    assert.is_nil(storage.squirrels.get(ordinary_id));
  });

  it("counts a relocated squirrel in its new region when a player comes and goes", () => {
    const [region_x, region_y] = relocate_far_away();
    const key = `${region_x},${region_y}`;
    const entry = storage.squirrel_region_index.get(surface().index)!.get(key)!;
    assert.is_true(entry.ids.get(squirrel_id));
    const near = { x: record.home_position.x + 3, y: record.home_position.y };
    const far = { x: theft_scene.BELT_ORIGIN.x + 3, y: theft_scene.BELT_ORIGIN.y };

    for (const place of [near, far]) {
      player().teleport(place, surface());
      squirrels_debug.debug_advance_runtime(constants.squirrel_update_interval);
      assert.equal(record, storage.squirrels.get(squirrel_id));
      assert.equal(entry, storage.squirrel_region_index.get(surface().index)!.get(key));
      assert.equal(table_size(entry.ids), entry.count);
    }

    const expected_ids = new LuaMap<uint32, true>();
    expected_ids.set(squirrel_id, true);
    assert.same(expected_ids, entry.ids);
  });

  it("lets a relocated squirrel make its first decision only after the usual interval", () => {
    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    const last_tick_of_rest = theft_scene.TICK + constants.squirrel_decision_interval - 1;
    assert.is_table(population.relocate(squirrel_id, coord.x + 1, coord.y, theft_scene.TICK));

    squirrels_debug.debug_advance_runtime(constants.squirrel_decision_interval - 1, theft_scene.TICK);
    assert.equal("idle", record.mode);

    squirrels_debug.debug_advance_runtime(constants.squirrel_update_interval, last_tick_of_rest);
    assert.not_equal("idle", record.mode);
  });

  it("lets a relocated squirrel stand still and be calm from the given tick on, or from now on", () => {
    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    for (const tick of [theft_scene.TICK, undefined]) {
      const expected_tick = tick ?? game.tick;
      modes.send_home(record, record.entity, 5);
      record.state = "agitated";
      assert.equal(defines.command.go_to_location, record.entity.commandable!.command!.type);

      assert.is_table(population.relocate(squirrel_id, coord.x + 1, coord.y, tick));

      assert.equal(defines.command.stop, record.entity.commandable!.command!.type);
      assert.equal("calm", record.state);
      assert.equal(expected_tick, record.action_due_tick);
      assert.equal(expected_tick, record.last_action_tick);
      assert.equal(expected_tick + constants.squirrel_decision_interval, record.next_decision_tick);
    }
  });

  it("relocates no squirrel that is unknown or vanished", () => {
    const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
    assert.is_nil(population.relocate(squirrel_id + 1, coord.x + 1, coord.y, game.tick));

    record.entity.destroy();
    assert.is_nil(population.relocate(squirrel_id, coord.x + 1, coord.y, game.tick));
    assert.equal(coord.x, record.region_x);
  });

  describe("into a region under water", () => {
    // The search for a free place also looks a few tiles outside of the region.
    const SHORE = 16;
    let dry_tiles: TileWrite[];
    let region_x: int32;
    let region_y: int32;

    before_each(() => {
      const coord = regions.position_to_region_coord(theft_scene.BELT_ORIGIN);
      region_x = coord.x;
      region_y = coord.y + DISTANT_REGIONS;
      const area = regions.region_area(region_x, region_y);
      surface().request_to_generate_chunks(area.left_top, 4);
      surface().force_generate_chunk_requests();

      dry_tiles = [];
      const water: TileWrite[] = [];
      const tiles = surface().find_tiles_filtered({
        area: [
          [area.left_top.x - SHORE, area.left_top.y - SHORE],
          [area.right_bottom.x + SHORE, area.right_bottom.y + SHORE],
        ],
      });
      for (const tile of tiles) {
        dry_tiles.push({ name: tile.name, position: tile.position });
        water.push({ name: "water", position: tile.position });
      }
      surface().set_tiles(water, false);
    });

    after_each(() => {
      surface().set_tiles(dry_tiles, false);
    });

    it("leaves the squirrel where it is, with its loot and its fear, and the game goes on", () => {
      record.carrying = { name: "iron-plate", count: 4 };
      squirrels.on_hurt(record.entity, game.tick, player());
      const before = squirrels_debug.snapshot(squirrel_id);

      assert.is_nil(population.relocate(squirrel_id, region_x, region_y, game.tick));

      assert.same(before, squirrels_debug.snapshot(squirrel_id));
      squirrels_debug.debug_advance_runtime(constants.squirrel_update_interval);
      assert.equal(record, storage.squirrels.get(squirrel_id));
      assert.equal("flee", record.mode);
      assert.is_true(record.entity.valid);
    });
  });
});
