// Behavioral tests for scripts/habitat/tutorials.ts. These pin the one-shot
// flag bookkeeping of the sapling, harvest, deforestation, and research hints,
// which messages the players see, and the undefined/invalid guards. An undefined
// player_index is a safe no-op that never sets a flag.

import type { LuaPlayer, LuaTechnology, uint32 } from "factorio:runtime";
import * as player_messages from "tests.player_messages";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as habitat from "../../scripts/habitat/module";
import * as tutorials from "../../scripts/habitat/tutorials";
import * as regions from "../../scripts/regions/module";
import type { ForceTutorials } from "../../scripts/storage";

const surface = scene.surface;
const FOREST_ORIGIN = { x: 1600, y: 1400 };
const MISSING_PLAYER_INDEX = 9999;

function player(): LuaPlayer {
  return game.players[1]!;
}

/** A stand-in for a technology with only the fields that the hints read. */
function research(name: string, force: ReturnType<typeof player_messages.noting>): LuaTechnology {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hints read only these fields
  return { name, force, valid: true } as unknown as LuaTechnology;
}

function invalid_research(): LuaTechnology {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hints read only these fields
  return { name: "arboriculture", valid: false } as LuaTechnology;
}

function force_flags(): ForceTutorials | undefined {
  return storage.force_tutorials.get(player().force.index);
}

/** The flags of the force from now on, also before its first hint. */
function shared_force_flags(): ForceTutorials {
  const flags = force_flags() ?? {};
  storage.force_tutorials.set(player().force.index, flags);
  return flags;
}

function assert_no_hint(show_hint: (this: void, player_index: uint32) => void): void {
  assert.same(
    [],
    player_messages.during(() => {
      show_hint(MISSING_PLAYER_INDEX);
    }),
  );
  assert.is_nil(force_flags());
}

function messages_after(name: string): string[] {
  assert.is_not_nil(prototypes.technology[name]);
  const shown: string[] = [];
  tutorials.on_research_finished(research(name, player_messages.noting(game.forces.player!, shown)));
  return shown;
}

describe("habitat.tutorials submodule", () => {
  before_each(() => {
    scene.set_up(FOREST_ORIGIN);
  });

  after_each(scene.tear_down);

  it("treats a nil player_index as a no-op for the sapling hint", () => {
    tutorials.maybe_show_sapling_hint(undefined);
    assert.is_nil(force_flags());
  });

  it("sets the sapling hint flag exactly once", () => {
    tutorials.maybe_show_sapling_hint(player().index);
    assert.is_true(force_flags()!.sapling_hint);

    // a second call must not error and the flag stays set (no double-print path)
    tutorials.maybe_show_sapling_hint(player().index);
    assert.is_true(force_flags()!.sapling_hint);
  });

  it("sets the harvest hint flag exactly once", () => {
    tutorials.maybe_show_harvest_hint(player().index);
    assert.is_true(force_flags()!.harvest_hint);

    tutorials.maybe_show_harvest_hint(player().index);
    assert.is_true(force_flags()!.harvest_hint);
  });

  it("ignores invalid research payloads", () => {
    // must not raise on a payload missing a valid force
    tutorials.on_research_finished(undefined);
    tutorials.on_research_finished(invalid_research());
    assert.is_nil(force_flags());
  });

  it("only flags recognized mitigation technologies", () => {
    tutorials.on_research_finished(research("unrelated-tech", game.forces.player!));
    // an unrelated tech creates the force bucket but sets no known hint flag
    const flags = force_flags() ?? {};
    assert.is_nil(flags.arboriculture_hint);
    assert.is_nil(flags.wildlife_diversion_hint);
  });

  it("arms the deforestation tutorial only after the configured loss threshold", () => {
    const hint_forest = scene.spawn_forest(3, FOREST_ORIGIN);
    const force_tutorials = shared_force_flags();

    for (const index of [0, 1]) {
      regions.note_tree_loss(surface().index, hint_forest[index]!.position, 1, game.tick);
    }

    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick);

    assert.is_nil(force_tutorials.deforestation_hint);

    regions.note_tree_loss(surface().index, hint_forest[2]!.position, 1, game.tick);
    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick);
    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick);

    assert.is_true(force_tutorials.deforestation_hint);
  });

  it("records research tutorial flags for the early mitigation techs", () => {
    const force_tutorials = shared_force_flags();

    habitat.on_research_finished(research("arboriculture", game.forces.player!));
    habitat.on_research_finished(research("wildlife-diversion", game.forces.player!));
    habitat.on_research_finished(research("arboriculture", game.forces.player!));

    assert.is_true(force_tutorials.arboriculture_hint);
    assert.is_true(force_tutorials.wildlife_diversion_hint);
  });

  describe("for a player who does not exist", () => {
    it("shows no sapling hint", () => {
      assert_no_hint(tutorials.maybe_show_sapling_hint);
    });

    it("shows no harvest hint", () => {
      assert_no_hint(tutorials.maybe_show_harvest_hint);
    });

    it("shows no deforestation hint", () => {
      regions.note_tree_loss(surface().index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold, game.tick);
      assert_no_hint((player_index) => {
        tutorials.maybe_show_deforestation_hint(player_index, surface(), FOREST_ORIGIN, game.tick);
      });
    });
  });

  it("shows no harvest hint when no player picked the nut tree", () => {
    tutorials.maybe_show_harvest_hint(undefined);
    assert.is_nil(force_flags());
  });

  it("shows the harvest hint only once", () => {
    assert.same(
      ["message.squirrel-madness-nut-tree-harvested"],
      player_messages.during(() => {
        tutorials.maybe_show_harvest_hint(player().index);
        tutorials.maybe_show_harvest_hint(player().index);
      }),
    );
  });

  it("shows the deforestation hint once when more trees are lost than the limit", () => {
    regions.note_tree_loss(surface().index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold + 1, game.tick);

    assert.same(
      ["message.squirrel-madness-deforestation-hint"],
      player_messages.during(() => {
        tutorials.maybe_show_deforestation_hint(player().index, surface(), FOREST_ORIGIN, game.tick);
        tutorials.maybe_show_deforestation_hint(player().index, surface(), FOREST_ORIGIN, game.tick);
      }),
    );
  });

  describe("on a surface without squirrels", () => {
    it("shows no deforestation hint", () => {
      const other_surface = scene.create_second_surface();
      regions.note_tree_loss(other_surface.index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold, game.tick);

      assert.same(
        [],
        player_messages.during(() => {
          tutorials.maybe_show_deforestation_hint(player().index, other_surface, FOREST_ORIGIN, game.tick);
        }),
      );
    });
  });

  it("shows a hint only after exactly the research that it explains", () => {
    // In the alphabet, one name comes before and one after the technologies with a hint.
    assert.same([], messages_after("advanced-circuit"));
    assert.same([], messages_after("worker-robots-speed-1"));
    assert.same(["message.squirrel-madness-arboriculture-hint"], messages_after(constants.technologies.arboriculture));
    assert.same(
      ["message.squirrel-madness-wildlife-diversion-hint"],
      messages_after(constants.technologies.wildlife_diversion),
    );
  });
});
