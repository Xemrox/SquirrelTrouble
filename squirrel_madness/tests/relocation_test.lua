-- Behavioral tests for scripts/relocation.lua against a real forest.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local relocation = require("scripts.relocation")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 3000, y = 3000}
-- The region to the east of the one with ORIGIN.
local DESTINATION_X = regions.position_to_region_coord(ORIGIN).x + 1
local DESTINATION_Y = regions.position_to_region_coord(ORIGIN).y
local AREA = regions.region_area(DESTINATION_X, DESTINATION_Y)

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
