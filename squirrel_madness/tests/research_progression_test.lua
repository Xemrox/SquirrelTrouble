-- Tests of what research unlocks.

local constants = require("scripts.constants")
local scene = require("tests.scene")

local TECHNOLOGY_NAMES = {
  constants.technologies.arboriculture,
  constants.technologies.wildlife_diversion,
  constants.technologies.forest_surveying
}

local function player_force()
  return game.forces.player
end

describe("research progression", function()
  local was_researched ---@type table<string, boolean>

  before_each(function()
    local force = player_force()
    scene.set_up()
    was_researched = {}
    for _, name in ipairs(TECHNOLOGY_NAMES) do
      was_researched[name] = force.technologies[name].researched
      force.technologies[name].researched = false
    end
    force.reset_technology_effects()
  end)

  after_each(function()
    local force = player_force()
    for _, name in ipairs(TECHNOLOGY_NAMES) do
      force.technologies[name].researched = was_researched[name]
    end
    force.reset_technology_effects()
    scene.tear_down()
  end)

  it("unlocks restoration recipes in the intended order", function()
    local force = player_force()

    assert.is_false(force.recipes[constants.names.nut_sapling_item].enabled)
    assert.is_false(force.recipes[constants.names.feeder].enabled)
    assert.is_false(force.recipes[constants.names.steel_feeder].enabled)
    assert.is_false(force.recipes[constants.names.survey_station].enabled)

    force.technologies[constants.technologies.arboriculture].researched = true
    force.reset_technology_effects()

    assert.is_true(force.recipes[constants.names.nut_sapling_item].enabled)
    assert.is_true(force.recipes[constants.names.feeder].enabled)
    assert.is_false(force.recipes[constants.names.steel_feeder].enabled)
    assert.is_false(force.recipes[constants.names.survey_station].enabled)

    force.technologies[constants.technologies.wildlife_diversion].researched = true
    force.reset_technology_effects()

    assert.is_true(force.recipes[constants.names.steel_feeder].enabled)
    assert.is_false(force.recipes[constants.names.survey_station].enabled)

    force.technologies[constants.technologies.forest_surveying].researched = true
    force.reset_technology_effects()

    assert.is_true(force.recipes[constants.names.survey_station].enabled)
  end)

  it("makes the wooden feeder reachable with automation science alone", function()
    local technology = prototypes.technology[constants.technologies.arboriculture]
    local force = player_force()

    assert.is_not_nil(technology)

    for _, ingredient in ipairs(technology.research_unit_ingredients) do
      assert.equal("automation-science-pack", ingredient.name)
    end

    force.technologies[constants.technologies.arboriculture].researched = true
    force.reset_technology_effects()

    assert.is_true(force.recipes[constants.names.feeder].enabled)
    assert.is_false(force.technologies[constants.technologies.wildlife_diversion].researched)
  end)
end)
