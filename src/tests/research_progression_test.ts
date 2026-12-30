// Tests of what research unlocks.

import type { LuaForce } from "factorio:runtime";
import { names, technologies } from "../scripts/constants";
import { set_up, tear_down } from "./scene";

const TECHNOLOGY_NAMES = [technologies.arboriculture, technologies.wildlife_diversion, technologies.forest_surveying];

function player_force(): LuaForce {
  return game.forces.player!;
}

function is_enabled(recipe_name: string): boolean {
  return player_force().recipes[recipe_name]!.enabled;
}

function research(technology_name: string): void {
  const force = player_force();
  force.technologies[technology_name]!.researched = true;
  force.reset_technology_effects();
}

describe("research progression", () => {
  let was_researched: Record<string, boolean>;

  before_each(() => {
    const force = player_force();
    set_up();
    was_researched = {};
    for (const name of TECHNOLOGY_NAMES) {
      was_researched[name] = force.technologies[name]!.researched;
      force.technologies[name]!.researched = false;
    }
    force.reset_technology_effects();
  });

  after_each(() => {
    const force = player_force();
    for (const name of TECHNOLOGY_NAMES) {
      force.technologies[name]!.researched = was_researched[name]!;
    }
    force.reset_technology_effects();
    tear_down();
  });

  it("unlocks restoration recipes in the intended order", () => {
    assert.is_false(is_enabled(names.nut_sapling_item));
    assert.is_false(is_enabled(names.feeder));
    assert.is_false(is_enabled(names.steel_feeder));
    assert.is_false(is_enabled(names.survey_station));

    research(technologies.arboriculture);

    assert.is_true(is_enabled(names.nut_sapling_item));
    assert.is_true(is_enabled(names.feeder));
    assert.is_false(is_enabled(names.steel_feeder));
    assert.is_false(is_enabled(names.survey_station));

    research(technologies.wildlife_diversion);

    assert.is_true(is_enabled(names.steel_feeder));
    assert.is_false(is_enabled(names.survey_station));

    research(technologies.forest_surveying);

    assert.is_true(is_enabled(names.survey_station));
  });

  it("makes the wooden feeder reachable with automation science alone", () => {
    const technology = prototypes.technology[technologies.arboriculture];

    assert.is_not_nil(technology);

    for (const ingredient of technology!.research_unit_ingredients) {
      assert.equal("automation-science-pack", ingredient.name);
    }

    research(technologies.arboriculture);

    assert.is_true(is_enabled(names.feeder));
    assert.is_false(player_force().technologies[technologies.wildlife_diversion]!.researched);
  });
});
