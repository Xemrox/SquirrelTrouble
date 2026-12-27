-- Behavioral tests for scripts/habitat/tutorials.lua. These pin the one-shot
-- flag bookkeeping of the sapling, harvest, deforestation, and research hints and
-- the nil/invalid guards. A nil player_index is a safe no-op that never sets a flag.

local habitat = require("scripts.habitat.module")
local regions = require("scripts.regions.module")
local tutorials = require("scripts.habitat.tutorials")
local scene = require("tests.scene")

local surface = scene.surface
local FOREST_ORIGIN = {x = 1600, y = 1400}

local function player()
  return game.players[1]
end

describe("habitat.tutorials submodule", function()
  before_each(function()
    scene.set_up(FOREST_ORIGIN)
  end)

  after_each(scene.tear_down)

  local function force_flags()
    return storage.force_tutorials[player().force.index]
  end

  it("treats a nil player_index as a no-op for the sapling hint", function()
    tutorials.maybe_show_sapling_hint(nil)
    assert.is_nil(force_flags())
  end)

  it("sets the sapling hint flag exactly once", function()
    tutorials.maybe_show_sapling_hint(player().index)
    assert.is_true(force_flags().sapling_hint)

    -- a second call must not error and the flag stays set (no double-print path)
    tutorials.maybe_show_sapling_hint(player().index)
    assert.is_true(force_flags().sapling_hint)
  end)

  it("sets the harvest hint flag exactly once", function()
    tutorials.maybe_show_harvest_hint(player().index)
    assert.is_true(force_flags().harvest_hint)

    tutorials.maybe_show_harvest_hint(player().index)
    assert.is_true(force_flags().harvest_hint)
  end)

  it("ignores invalid research payloads", function()
    -- must not raise on a payload missing a valid force
    tutorials.on_research_finished(nil)
    tutorials.on_research_finished(({name = "arboriculture", valid = false}) --[[@as LuaTechnology]])
    assert.is_nil(force_flags())
  end)

  it("only flags recognized mitigation technologies", function()
    tutorials.on_research_finished(({name = "unrelated-tech", force = player().force, valid = true}) --[[@as LuaTechnology]])
    -- an unrelated tech creates the force bucket but sets no known hint flag
    local flags = force_flags() or {}
    assert.is_nil(flags.arboriculture_hint)
    assert.is_nil(flags.wildlife_diversion_hint)
  end)

  it("arms the deforestation tutorial only after the configured loss threshold", function()
    local hint_forest = scene.spawn_forest(3, FOREST_ORIGIN)
    local force_tutorials = storage.force_tutorials[game.forces.player.index] or {}
    storage.force_tutorials[game.forces.player.index] = force_tutorials

    for index = 1, 2 do
      regions.note_tree_loss(surface().index, hint_forest[index].position, 1, game.tick)
    end

    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick)

    assert.is_nil(force_tutorials.deforestation_hint)

    regions.note_tree_loss(surface().index, hint_forest[3].position, 1, game.tick)
    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick)
    habitat.maybe_show_deforestation_hint(1, surface(), FOREST_ORIGIN, game.tick)

    assert.is_true(force_tutorials.deforestation_hint)
  end)

  it("records research tutorial flags for the early mitigation techs", function()
    local force_tutorials = storage.force_tutorials[game.forces.player.index] or {}
    storage.force_tutorials[game.forces.player.index] = force_tutorials

    habitat.on_research_finished(({name = "arboriculture", force = game.forces.player, valid = true}) --[[@as LuaTechnology]])
    habitat.on_research_finished(({name = "wildlife-diversion", force = game.forces.player, valid = true}) --[[@as LuaTechnology]])
    habitat.on_research_finished(({name = "arboriculture", force = game.forces.player, valid = true}) --[[@as LuaTechnology]])

    assert.is_true(force_tutorials.arboriculture_hint)
    assert.is_true(force_tutorials.wildlife_diversion_hint)
  end)
end)
