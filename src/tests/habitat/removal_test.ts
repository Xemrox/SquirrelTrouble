// Behavioral tests for scripts/habitat/removal.ts: what each kind of tree leaves behind when it goes away, mined or not,
// and which hints the engineer sees. The tests call the function directly, so the tree still stands afterwards.

import type { LuaEntity, LuaSurface, uint32 } from "factorio:runtime";
import * as player_messages from "../player_messages";
import * as scene from "../scene";
import * as constants from "../../scripts/constants";
import * as habitat_debug from "../../scripts/habitat/debug";
import * as regions from "../../scripts/regions/module";

const { names } = constants;
const ORIGIN = { x: 1400, y: 1400 };
const HARVEST_HINT = "message.squirrel-madness-nut-tree-harvested";

/** What a removed tree leaves behind. */
interface Outcome {
  losses: number;
  /** How many picked nut trees will take the place of the tree. */
  planned: number;
  /** Trees whose growth the habitat still knows. */
  growing: number;
  messages: string[];
}

function player_index(): uint32 {
  return game.players[1]!.index;
}

function place(name: string, surface: LuaSurface = scene.surface()): LuaEntity {
  const tree = surface.create_entity({ name, position: ORIGIN, force: "neutral" });
  assert.is_not_nil(tree);
  return tree!;
}

function losses(surface: LuaSurface): number {
  return regions.get_region_report_at_position(surface, ORIGIN, { fresh: true }).recent_tree_loss;
}

function outcome(surface: LuaSurface, messages: string[]): Outcome {
  return {
    losses: losses(surface),
    planned: storage.pending_entity_replacements.length,
    growing: table_size(storage.saplings) + table_size(storage.harvested_nut_trees),
    messages,
  };
}

function remove(tree: LuaEntity, mined: boolean, by_player: boolean): Outcome {
  const messages = player_messages.during(() => {
    habitat_debug.on_tree_removed(tree, mined, by_player ? player_index() : undefined, game.tick);
  });
  return outcome(tree.surface, messages);
}

describe("removal of a tree", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  const kinds: { name: string; mined: Outcome; not_mined: Outcome }[] = [
    {
      name: names.nut_tree,
      mined: { losses: 0, planned: 1, growing: 0, messages: [HARVEST_HINT] },
      not_mined: { losses: 1, planned: 0, growing: 0, messages: [] },
    },
  ];
  for (const name of [names.nut_tree_harvested, "tree-01"]) {
    const lost: Outcome = { losses: 1, planned: 0, growing: 0, messages: [] };
    kinds.push({ name, mined: lost, not_mined: lost });
  }
  for (const name of [names.nut_sapling, "dry-tree"]) {
    const no_loss: Outcome = { losses: 0, planned: 0, growing: 0, messages: [] };
    kinds.push({ name, mined: no_loss, not_mined: no_loss });
  }

  for (const { name, mined, not_mined } of kinds) {
    function place_known(): LuaEntity {
      const tree = place(name);
      habitat_debug.register_sapling(tree, game.tick);
      habitat_debug.register_harvested_nut_tree(tree, game.tick);
      return tree;
    }

    it(`has the right effects when the engineer mines it: ${name}`, () => {
      assert.same(mined, remove(place_known(), true, true));
    });

    it(`has the right effects when it is not mined: ${name}`, () => {
      assert.same(not_mined, remove(place_known(), false, false));
    });
  }

  it("plans a picked nut tree for the next tick at the same place", () => {
    const tree = place(names.nut_tree);

    habitat_debug.on_tree_removed(tree, true, undefined, 500);

    assert.same(
      [
        {
          replacement_id: 1,
          task_id: 1,
          surface_index: scene.surface().index,
          position: tree.position,
          name: names.nut_tree_harvested,
          due_tick: 501,
        },
      ],
      storage.pending_entity_replacements,
    );
  });

  it("shows no hint for the harvest when a robot mines the nut tree", () => {
    assert.same({ losses: 0, planned: 1, growing: 0, messages: [] }, remove(place(names.nut_tree), true, false));
  });

  it("counts the loss that was just noted for the hint about deforestation", () => {
    const tree = place("tree-01");
    const limit = constants.tutorial_tree_loss_threshold;
    regions.note_tree_loss(tree.surface.index, ORIGIN, limit - 2, game.tick);

    assert.same({ losses: limit - 1, planned: 0, growing: 0, messages: [] }, remove(tree, true, true));
    assert.same(
      { losses: limit, planned: 0, growing: 0, messages: ["message.squirrel-madness-deforestation-hint"] },
      remove(tree, true, true),
    );
  });

  describe("on a surface without squirrels", () => {
    const lost: Outcome = { losses: 1, planned: 0, growing: 0, messages: [] };
    let other_surface: LuaSurface;

    before_each(() => {
      other_surface = scene.create_second_surface(ORIGIN);
    });

    it("counts a nut tree that the engineer mines as a lost tree, with no picked nut tree and no hint", () => {
      const player = game.players[1]!;
      const old_position = player.physical_position;
      after_test(() => {
        player.teleport(old_position, scene.surface());
      });
      const nut_tree = place(names.nut_tree, other_surface);
      player.teleport({ x: ORIGIN.x + 2, y: ORIGIN.y }, other_surface);

      const messages = player_messages.during(() => {
        assert.is_true(player.mine_entity(nut_tree, true));
      });

      assert.same(lost, outcome(other_surface, messages));
    });

    it("counts a nut tree that a robot mines as a lost tree", () => {
      assert.same(lost, remove(place(names.nut_tree, other_surface), true, false));
    });
  });
});
