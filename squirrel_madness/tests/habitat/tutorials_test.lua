-- Behavioral tests for scripts/habitat/tutorials.lua. These pin the one-shot
-- flag bookkeeping of the sapling, harvest, deforestation, and research hints,
-- which messages the players see, and the nil/invalid guards. A nil player_index
-- is a safe no-op that never sets a flag.

local constants = require("scripts.constants")
local habitat = require("scripts.habitat.module")
local regions = require("scripts.regions.module")
local tutorials = require("scripts.habitat.tutorials")
local scene = require("tests.scene")

local surface = scene.surface
local FOREST_ORIGIN = {x = 1600, y = 1400}
local MISSING_PLAYER_INDEX = 9999

local function player()
  return game.players[1]
end

-- A script cannot read what LuaPlayer.print and LuaForce.print show. This returns a stand-in that notes
-- the key of each message in shown, and has all other values of the original.
---@param original LuaPlayer|LuaForce
---@param shown string[]
---@param values table?
---@return table
local function noting_messages(original, shown, values)
  local stand_in = values or {}
  stand_in.print = function(message)
    shown[#shown + 1] = message[1]
  end
  return setmetatable(stand_in, {
    __index = function(_, key)
      return original[key]
    end
  })
end

-- Runs action while game.get_player returns a player whose messages are noted.
---@param action fun()
---@return string[]
local function messages_during(action)
  local shown = {}
  local force = noting_messages(player().force --[[@as LuaForce]], shown)
  local reader = noting_messages(player(), shown, {force = force}) --[[@as LuaPlayer]]
  local real_game = game
  local stand_in = setmetatable({
    ---@param index integer
    ---@return LuaPlayer?
    get_player = function(index)
      return index == real_game.players[1].index and reader or real_game.get_player(index)
    end
  }, {__index = real_game})

  rawset(_G, "game", stand_in)
  local ok, message = pcall(action)
  rawset(_G, "game", real_game)
  assert(ok, message --[[@as string?]])
  return shown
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

  describe("for a player who does not exist", function()
    ---@param show_hint fun(player_index: integer)
    local function assert_no_hint(show_hint)
      assert.same({}, messages_during(function()
        show_hint(MISSING_PLAYER_INDEX)
      end))
      assert.is_nil(force_flags())
    end

    it("shows no sapling hint", function()
      assert_no_hint(tutorials.maybe_show_sapling_hint)
    end)

    it("shows no harvest hint", function()
      assert_no_hint(tutorials.maybe_show_harvest_hint)
    end)

    it("shows no deforestation hint", function()
      regions.note_tree_loss(surface().index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold, game.tick)
      assert_no_hint(function(player_index)
        tutorials.maybe_show_deforestation_hint(player_index, surface(), FOREST_ORIGIN, game.tick)
      end)
    end)
  end)

  it("shows no harvest hint when no player picked the nut tree", function()
    tutorials.maybe_show_harvest_hint(nil)
    assert.is_nil(force_flags())
  end)

  it("shows the harvest hint only once", function()
    assert.same({"message.squirrel-madness-nut-tree-harvested"}, messages_during(function()
      tutorials.maybe_show_harvest_hint(player().index)
      tutorials.maybe_show_harvest_hint(player().index)
    end))
  end)

  it("shows the deforestation hint once when more trees are lost than the limit", function()
    regions.note_tree_loss(surface().index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold + 1, game.tick)

    assert.same({"message.squirrel-madness-deforestation-hint"}, messages_during(function()
      tutorials.maybe_show_deforestation_hint(player().index, surface(), FOREST_ORIGIN, game.tick)
      tutorials.maybe_show_deforestation_hint(player().index, surface(), FOREST_ORIGIN, game.tick)
    end))
  end)

  describe("on a surface without squirrels", function()
    local other_surface ---@type LuaSurface

    before_each(function()
      other_surface = game.create_surface("tutorials-test-" .. game.tick)
    end)

    after_each(function()
      game.delete_surface(other_surface)
    end)

    it("shows no deforestation hint", function()
      regions.note_tree_loss(other_surface.index, FOREST_ORIGIN, constants.tutorial_tree_loss_threshold, game.tick)

      assert.same({}, messages_during(function()
        tutorials.maybe_show_deforestation_hint(player().index, other_surface, FOREST_ORIGIN, game.tick)
      end))
    end)
  end)

  it("shows a hint only after exactly the research that it explains", function()
    ---@param name string
    ---@return string[]
    local function messages_after(name)
      assert.is_not_nil(prototypes.technology[name])
      local shown = {}
      local force = noting_messages(player().force --[[@as LuaForce]], shown)
      tutorials.on_research_finished(({name = name, force = force, valid = true}) --[[@as LuaTechnology]])
      return shown
    end

    -- In the alphabet, one name comes before and one after the technologies with a hint.
    assert.same({}, messages_after("advanced-circuit"))
    assert.same({}, messages_after("worker-robots-speed-1"))
    assert.same(
      {"message.squirrel-madness-arboriculture-hint"},
      messages_after(constants.technologies.arboriculture)
    )
    assert.same(
      {"message.squirrel-madness-wildlife-diversion-hint"},
      messages_after(constants.technologies.wildlife_diversion)
    )
  end)
end)
