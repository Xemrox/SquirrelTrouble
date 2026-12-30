// Tests that the game has the prototypes of the mod.

import { names, technologies } from "../../scripts/constants";

describe("prototype registration", () => {
  it("registers the core item, entity, recipe, technology, and input prototypes", () => {
    assert.is_not_nil(prototypes.item[names.nut]);
    assert.is_not_nil(prototypes.item[names.nut_sapling_item]);
    assert.is_not_nil(prototypes.item[names.feeder]);
    assert.is_not_nil(prototypes.item[names.steel_feeder]);
    assert.is_not_nil(prototypes.item[names.survey_station]);

    assert.is_not_nil(prototypes.entity[names.nut_tree]);
    assert.is_not_nil(prototypes.entity[names.nut_tree_harvested]);
    assert.is_not_nil(prototypes.entity[names.nut_sapling]);
    assert.is_not_nil(prototypes.entity[names.feeder]);
    assert.is_not_nil(prototypes.entity[names.steel_feeder]);
    assert.is_not_nil(prototypes.entity[names.stash]);
    assert.is_not_nil(prototypes.entity[names.survey_station]);
    assert.is_not_nil(prototypes.entity[names.squirrel]);
    assert.is_not_nil(prototypes.entity[names.squirrel_sitting]);

    assert.is_not_nil(prototypes.recipe[names.nut_sapling_item]);
    assert.is_not_nil(prototypes.recipe[names.feeder]);
    assert.is_not_nil(prototypes.recipe[names.steel_feeder]);
    assert.is_not_nil(prototypes.recipe[names.survey_station]);

    assert.is_not_nil(prototypes.technology[technologies.arboriculture]);
    assert.is_not_nil(prototypes.technology[technologies.wildlife_diversion]);
    assert.is_not_nil(prototypes.technology[technologies.forest_surveying]);
    assert.is_not_nil(prototypes.technology["wildlife-relocation"]);
    assert.is_not_nil(prototypes.technology["ecological-stabilization"]);

    assert.is_not_nil(prototypes.custom_input[names.survey_input]);
    assert.is_not_nil(prototypes.custom_input[names.relocation_input]);
  });
});
