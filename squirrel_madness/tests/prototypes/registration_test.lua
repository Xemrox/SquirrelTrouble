-- Tests that the game has the prototypes of the mod.

local constants = require("scripts.constants")

describe("prototype registration", function()
  it("registers the core item, entity, recipe, technology, and input prototypes", function()
    assert.is_not_nil(prototypes.item[constants.names.nut])
    assert.is_not_nil(prototypes.item[constants.names.nut_sapling_item])
    assert.is_not_nil(prototypes.item[constants.names.feeder])
    assert.is_not_nil(prototypes.item[constants.names.steel_feeder])
    assert.is_not_nil(prototypes.item[constants.names.survey_station])

    assert.is_not_nil(prototypes.entity[constants.names.nut_tree])
    assert.is_not_nil(prototypes.entity[constants.names.nut_tree_harvested])
    assert.is_not_nil(prototypes.entity[constants.names.nut_sapling])
    assert.is_not_nil(prototypes.entity[constants.names.feeder])
    assert.is_not_nil(prototypes.entity[constants.names.feeder_empty])
    assert.is_not_nil(prototypes.entity[constants.names.steel_feeder])
    assert.is_not_nil(prototypes.entity[constants.names.steel_feeder_empty])
    assert.is_not_nil(prototypes.entity[constants.names.stash])
    assert.is_not_nil(prototypes.entity[constants.names.survey_station])
    assert.is_not_nil(prototypes.entity[constants.names.squirrel])
    assert.is_not_nil(prototypes.entity[constants.names.squirrel_sitting])

    assert.is_not_nil(prototypes.recipe[constants.names.nut_sapling_item])
    assert.is_not_nil(prototypes.recipe[constants.names.feeder])
    assert.is_not_nil(prototypes.recipe[constants.names.steel_feeder])
    assert.is_not_nil(prototypes.recipe[constants.names.survey_station])

    assert.is_not_nil(prototypes.technology[constants.technologies.arboriculture])
    assert.is_not_nil(prototypes.technology[constants.technologies.wildlife_diversion])
    assert.is_not_nil(prototypes.technology[constants.technologies.forest_surveying])
    assert.is_not_nil(prototypes.technology["wildlife-relocation"])
    assert.is_not_nil(prototypes.technology["ecological-stabilization"])

    assert.is_not_nil(prototypes.custom_input[constants.names.survey_input])
    assert.is_not_nil(prototypes.custom_input[constants.names.relocation_input])
  end)
end)
