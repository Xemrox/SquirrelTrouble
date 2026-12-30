// Tests of tests/scene.ts, the shared scene that other tests set up and tear down.

import type { LuaEntity, MapPosition } from "factorio:runtime";
import * as constants from "../scripts/constants";
import * as regions from "../scripts/regions/module";
import * as scene from "./scene";

const FIRST_PLACE = { x: 4200, y: 4200 };
const SECOND_PLACE = { x: 4400, y: 4200 };
// The chunks of these two are new, because only one test uses each of them. In a rerun in the same
// world they exist already, so these tests have the tag "no_rerun", which FactorioTest skips then.
const NEW_PLACE = { x: 4400, y: 4800 };
const NEW_REGION = { x: 75, y: 75 };
const FAR_REGION = { x: 75, y: 65 };
const FACTORIO_TEST_KEY = "__factorio_test";

function area_around(position: MapPosition, radius: number): { left_top: MapPosition; right_bottom: MapPosition } {
  return {
    left_top: { x: position.x - radius, y: position.y - radius },
    right_bottom: { x: position.x + radius, y: position.y + radius },
  };
}

function chunk_is_generated(position: MapPosition): boolean {
  return scene.surface().is_chunk_generated({ x: math.floor(position.x / 32), y: math.floor(position.y / 32) });
}

function place(name: string, position: MapPosition): LuaEntity {
  const entity = scene.surface().create_entity({ name, position, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

describe("test scene", () => {
  before_each(() => {
    scene.set_up(FIRST_PLACE, SECOND_PLACE);
  });

  after_each(scene.tear_down);

  for (const [name, reset] of pairs({
    "set up": () => {
      scene.set_up(FIRST_PLACE);
    },
    "tear down": scene.tear_down,
  })) {
    it(`resets the storage of the mod and keeps the state of FactorioTest on ${name}`, () => {
      const old_key = "key_without_default";
      const stored: Record<string, unknown> = storage;
      const test_state = stored[FACTORIO_TEST_KEY];
      assert.is_not_nil(test_state);
      stored[old_key] = [1];
      stored["feeders"] = [{}];
      storage.next_squirrel_id = 7;
      stored["squirrel_incidents"] = undefined;

      reset();

      assert.is_nil(stored[old_key]);
      assert.same({}, storage.feeders);
      assert.equal(1, storage.next_squirrel_id);
      assert.same({}, storage.squirrel_incidents);
      assert.equal(test_state, stored[FACTORIO_TEST_KEY]);
    });
  }

  it("prepares every place with grass and without entities or pollution", () => {
    for (const position of [FIRST_PLACE, SECOND_PLACE]) {
      scene.surface().set_tiles([{ name: "water", position: [position.x + 30, position.y] }]);
      place("wooden-chest", { x: position.x + 60, y: position.y });
      scene.surface().pollute(position, 100);
    }

    scene.set_up(FIRST_PLACE, SECOND_PLACE);

    for (const position of [FIRST_PLACE, SECOND_PLACE]) {
      assert.equal("grass-1", scene.surface().get_tile(position.x + 30, position.y).name);
      assert.equal(0, scene.surface().count_entities_filtered({ area: area_around(position, 64) }));
      assert.equal(0, scene.surface().get_pollution(position));
    }
  });

  tags("no_rerun");
  it("generates the chunks of a place and leaves none of them marked as seeded", () => {
    assert.is_false(chunk_is_generated(NEW_PLACE));

    scene.set_up(NEW_PLACE);

    const area = area_around(NEW_PLACE, 64);
    assert.is_true(chunk_is_generated(area.left_top));
    assert.is_true(chunk_is_generated(area.right_bottom));
    // The game raises on_chunk_generated for each new chunk. The mod then marks the chunk as seeded.
    assert.same({}, storage.seeded_chunks);
  });

  it("removes on tear down what the test placed", () => {
    const placed = [
      place("wooden-chest", FIRST_PLACE),
      place(constants.names.squirrel, { x: SECOND_PLACE.x + 50, y: SECOND_PLACE.y }),
      scene.track_entity(place("wooden-chest", { x: FIRST_PLACE.x, y: FIRST_PLACE.y + 90 })),
    ];
    for (const tree of scene.spawn_forest(3, FIRST_PLACE)) placed.push(tree);
    for (const tree of scene.fill_region_with_forest(FAR_REGION.x, FAR_REGION.y, 8)) placed.push(tree);
    scene.surface().pollute(FIRST_PLACE, 100);

    scene.tear_down();

    for (const entity of placed) assert.is_false(entity.valid);
    assert.equal(0, scene.surface().get_pollution(FIRST_PLACE));
  });

  it("creates a second surface with the wanted chunks, and removes it on tear down", () => {
    async(5);
    const second = scene.create_second_surface(FIRST_PLACE);
    assert.is_true(second.index > scene.surface().index);
    assert.is_true(second.is_chunk_generated({ x: math.floor(FIRST_PLACE.x / 32), y: math.floor(FIRST_PLACE.y / 32) }));

    scene.tear_down();

    // The game deletes a surface at the end of the tick.
    after_ticks(1, () => {
      assert.is_false(second.valid);
      assert.is_true(scene.surface().valid);
      done();
    });
  });

  it("plants the number of trees that the test asks for", () => {
    const trees = scene.spawn_forest(8, FIRST_PLACE);

    assert.equal(8, trees.length);
    assert.equal(8, scene.surface().count_entities_filtered({ area: area_around(FIRST_PLACE, 32), type: "tree" }));
    assert.same(FIRST_PLACE, trees[0]!.position);
  });

  tags("no_rerun");
  it("fills a region that is outside of the places with forest", () => {
    const area = regions.region_area(NEW_REGION.x, NEW_REGION.y);
    assert.is_false(chunk_is_generated(area.left_top));

    const trees = scene.fill_region_with_forest(NEW_REGION.x, NEW_REGION.y, 8);

    assert.is_true(chunk_is_generated(area.left_top));
    assert.is_true(chunk_is_generated({ x: area.right_bottom.x - 1, y: area.right_bottom.y - 1 }));
    assert.equal(64, trees.length);
    for (const tree of trees) assert.same(NEW_REGION, regions.position_to_region_coord(tree.position));
  });

  it("sets the values of a region, and the reports use them instead of the trees", () => {
    const coord = regions.position_to_region_coord(FIRST_PLACE);
    scene.spawn_forest(8, FIRST_PLACE);

    scene.set_region_values(coord.x, coord.y, {
      forest_health: 81,
      squirrel_trust: 52,
      habitat_pressure: 13,
      tree_count: constants.survey_cluster_min_tree_count + 30,
      drivers: ["dense-canopy"],
    });

    const region_report = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, { fresh: true });
    const cluster_report = regions.get_forest_cluster_report_at_position(scene.surface(), FIRST_PLACE);
    assert.equal(1, cluster_report.region_count);
    for (const report of [region_report, cluster_report]) {
      assert.equal(81, report.forest_health);
      assert.equal(52, report.squirrel_trust);
      assert.equal(13, report.habitat_pressure);
      assert.equal(constants.survey_cluster_min_tree_count + 30, report.tree_count);
      assert.same(["dense-canopy"], report.drivers);
    }
  });

  it("keeps no earlier value of a region when it sets new ones", () => {
    const coord = regions.position_to_region_coord(FIRST_PLACE);
    scene.spawn_forest(8, FIRST_PLACE);
    regions.note_tree_loss(scene.surface().index, FIRST_PLACE, 1, game.tick);
    const before = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, { fresh: true });
    assert.equal(8, before.tree_count);
    assert.equal(1, before.recent_tree_loss);

    scene.set_region_values(coord.x, coord.y, { squirrel_trust: 52 });

    const after = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, { fresh: true });
    assert.equal(52, after.squirrel_trust);
    assert.equal(0, after.tree_count);
    assert.equal(0, after.recent_tree_loss);
  });
});
