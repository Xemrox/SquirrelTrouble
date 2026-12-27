-- Behavioral tests for scripts/relocation.lua against a real forest.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local relocation = require("scripts.relocation")
local retaliation = require("scripts.retaliation.module")
local scene = require("tests.scene")
local squirrels = require("scripts.squirrels.module")

local surface = scene.surface
local ORIGIN = {x = 3000, y = 3000}
-- The region to the east of the one with ORIGIN.
local DESTINATION_X = regions.position_to_region_coord(ORIGIN).x + 1
local DESTINATION_Y = regions.position_to_region_coord(ORIGIN).y
local AREA = regions.region_area(DESTINATION_X, DESTINATION_Y)

local function player()
  return game.players[1]
end

-- Damages the forest around ORIGIN and plants a healthy one two regions to the east.
---@return integer squirrel_id
local function spawn_squirrel_for_relocation()
  local origin_trees = scene.spawn_forest(18, ORIGIN)
  local origin_coord = regions.position_to_region_coord(ORIGIN)
  scene.fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5)

  for index = 1, 4 do
    regions.note_tree_loss(surface().index, origin_trees[index].position, 1, game.tick)
    origin_trees[index].destroy()
  end

  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
end

describe("relocation", function()
  before_each(function()
    scene.set_up({x = AREA.left_top.x + 32, y = AREA.left_top.y + 32})
  end)

  after_each(scene.tear_down)

  it("counts each nut tree of a destination once", function()
    local trees = scene.fill_region_with_forest(DESTINATION_X, DESTINATION_Y, 5)
    for index = 1, 5 do
      local position = trees[index].position
      trees[index].destroy()
      assert.is_not_nil(surface().create_entity({name = constants.names.nut_tree, position = position, force = "neutral"}))
    end

    local _, candidates = relocation.find_destination(surface(), ORIGIN, game.tick)
    local destination
    for _, candidate in ipairs(candidates) do
      if candidate.region_x == DESTINATION_X and candidate.region_y == DESTINATION_Y then
        destination = candidate
      end
    end

    assert.is_table(destination)
    assert.equal(#trees, destination.tree_mass)
  end)
end)

describe("relocation of a squirrel", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    -- Removes the map pin of the destination.
    retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration)
    scene.tear_down()
  end)

  it("relocates squirrels into healthier forest and improves local trust", function()
    local squirrel_id = spawn_squirrel_for_relocation()
    local before = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, ORIGIN.x, ORIGIN.y)
    local destination = remote.call(constants.mod_name, "debug_find_relocation_destination", surface().index, ORIGIN.x, ORIGIN.y)
    local incident = remote.call(constants.mod_name, "debug_relocate_squirrel", squirrel_id, player().index)
    scene.track_entity(squirrels.entity_for_squirrel_id(squirrel_id))
    local squirrel_report = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index) --[[@as SquirrelDebugReport]]
    local relocated ---@type SquirrelReportEntry?
    for _, squirrel in ipairs(squirrel_report.squirrels) do
      if squirrel.squirrel_id == squirrel_id then
        relocated = squirrel
      end
    end
    local after = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, ORIGIN.x, ORIGIN.y)
    local feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)

    assert.is_not_nil(destination)
    assert.is_table(destination.best)
    assert.equal("relocation", incident.kind)
    assert.equal(destination.best.region_x, incident.destination_region_x)
    assert.equal(destination.best.region_y, incident.destination_region_y)
    assert.is_not_nil(relocated)
    assert.equal(destination.best.region_x, relocated.region_x)
    assert.equal(destination.best.region_y, relocated.region_y)
    assert.equal(1, #feedback)
    assert.equal("relocation-destination-pin", feedback[1].kind)
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[1].expires_tick)
    assert.is_true(after.relocation_bonus > before.relocation_bonus)
    assert.is_true(after.squirrel_trust > before.squirrel_trust)
    assert.is_true(after.squirrel_unrest < before.squirrel_unrest)
  end)

  it("records readable destination metrics when a squirrel is relocated", function()
    local squirrel_id = spawn_squirrel_for_relocation()
    local destination = remote.call(constants.mod_name, "debug_find_relocation_destination", surface().index, ORIGIN.x, ORIGIN.y)
    local incident = remote.call(constants.mod_name, "debug_relocate_squirrel", squirrel_id, player().index)
    scene.track_entity(squirrels.entity_for_squirrel_id(squirrel_id))

    assert.is_table(incident)
    assert.equal("relocation", incident.kind)
    assert.equal(destination.best.region_x, incident.destination_region_x)
    assert.equal(destination.best.region_y, incident.destination_region_y)
    assert.equal(destination.best.forest_health, incident.destination_forest_health)
    assert.equal(destination.best.squirrel_trust, incident.destination_squirrel_trust)
    assert.equal(destination.best.habitat_pressure, incident.destination_habitat_pressure)
    assert.equal(destination.best.tree_mass, incident.destination_tree_mass)
    assert.equal(destination.best.score, incident.destination_score)
  end)
end)
