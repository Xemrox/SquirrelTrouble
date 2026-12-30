// Behavioral tests for scripts/living_trees.ts against real tree entities.

import type { LuaEntity, LuaPlayer, MapPosition } from "factorio:runtime";
import { set_up, surface, tear_down } from "tests.scene";
import { dead_tree_entity_names, mod_name, names } from "../scripts/constants";
import * as living_trees from "../scripts/living_trees";

/** The fields of a region report that these tests read. */
interface Report {
  tree_count: number;
  canopy_score: number;
  forest_health: number;
  recent_tree_loss: number;
  recent_tree_loss_penalty: number;
}

const ORIGIN = { x: 2700, y: 2700 };
const AREA = {
  left_top: { x: ORIGIN.x - 16, y: ORIGIN.y - 16 },
  right_bottom: { x: ORIGIN.x + 16, y: ORIGIN.y + 16 },
};

function player(): LuaPlayer {
  return game.players[1]!;
}

function create(name: string, position: MapPosition): LuaEntity {
  const entity = surface().create_entity({ name, position, force: "neutral" });
  assert.is_not_nil(entity);
  return entity!;
}

function place(name: string, column: number): LuaEntity {
  return create(name, { x: ORIGIN.x - 12 + column * 3, y: ORIGIN.y });
}

function recompute_at(position: MapPosition): Report {
  return remote.call(mod_name, "force_recompute_at_position", surface().index, position.x, position.y);
}

function mine_at(entity_name: string, position: MapPosition): Report {
  const entity = create(entity_name, position);

  player().teleport({ x: position.x + 1, y: position.y }, surface());
  assert.is_true(player().mine_entity(entity, true));

  return recompute_at(position);
}

describe("living trees", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("counts vanilla trees, nut trees and picked nut trees as living", () => {
    for (const [index, name] of ["tree-01", names.nut_tree, names.nut_tree_harvested].entries()) {
      assert.is_true(living_trees.is_living(place(name, index + 1)));
    }

    assert.equal(3, living_trees.count(surface(), AREA));
  });

  it("does not count saplings, dead trunks or other entities as living", () => {
    const not_living = [
      names.nut_sapling,
      "dry-tree",
      "dead-tree-desert",
      "dead-grey-trunk",
      "dead-dry-hairy-tree",
      "wooden-chest",
    ];
    for (const [index, name] of not_living.entries()) {
      assert.is_false(living_trees.is_living(place(name, index + 1)));
    }

    assert.equal(0, living_trees.count(surface(), AREA));
  });

  it("counts each nut tree once and adds saplings to the forest mass", () => {
    const report = { tree_count: 12, nut_tree_count: 5, sapling_count: 2 };
    assert.equal(14, living_trees.forest_mass(report));
  });

  it("takes a missing count as zero in the forest mass", () => {
    assert.equal(12, living_trees.forest_mass({ tree_count: 12 }));
    assert.equal(2, living_trees.forest_mass({ sapling_count: 2 }));
  });

  it("keeps dead wood out of the canopy score", () => {
    const before = recompute_at(ORIGIN);

    for (const [index, dead_name] of dead_tree_entity_names.entries()) {
      create(dead_name, { x: ORIGIN.x + (index + 1) * 3, y: ORIGIN.y });
    }

    const after = recompute_at(ORIGIN);

    // a dead trunk is not somewhere a squirrel can live, so it is not cover
    assert.equal(before.tree_count, after.tree_count);
    assert.equal(before.canopy_score, after.canopy_score);
    assert.equal(before.forest_health, after.forest_health);
  });

  describe("when the engineer mines them", () => {
    let old_position: MapPosition;

    before_each(() => {
      old_position = player().physical_position;
      player().get_main_inventory()!.clear();
    });

    after_each(() => {
      player().get_main_inventory()!.clear();
      player().teleport(old_position, surface());
    });

    it("treats clearing dead wood as free while felling a living tree still costs standing", () => {
      for (const dead_name of dead_tree_entity_names) {
        const after = mine_at(dead_name, ORIGIN);

        assert.equal(0, after.recent_tree_loss);
        assert.equal(0, after.recent_tree_loss_penalty);
      }

      // contrast: the same action on a living tree is deforestation
      const living = mine_at("tree-01", { x: ORIGIN.x + 8, y: ORIGIN.y });

      assert.is_true(living.recent_tree_loss > 0);
      assert.is_true(living.recent_tree_loss_penalty > 0);
    });
  });
});
