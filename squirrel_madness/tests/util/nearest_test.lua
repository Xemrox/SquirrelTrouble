-- Behavioral tests for scripts/util/nearest.lua.

local nearest = require("scripts.util.nearest")
local scene = require("tests.scene")

local ORIGIN = {x = 2800, y = 2800}

describe("util.nearest submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  ---@param name string
  ---@param dx number
  ---@param dy number
  ---@return LuaEntity
  local function place(name, dx, dy)
    local entity = scene.track_entity(scene.surface().create_entity({
      name = name,
      position = {x = ORIGIN.x + dx, y = ORIGIN.y + dy},
      force = game.forces.player
    }))
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  it("finds the nearest entity that matches the filter, and its squared distance", function()
    place("wooden-chest", 5.5, 0.5)
    local near = place("wooden-chest", -3.5, 0.5)
    place("wooden-chest", 0.5, 6.5)
    place("iron-chest", 1.5, 0.5)

    local found, distance_squared = nearest.find(scene.surface(), ORIGIN, 10, {name = "wooden-chest"})

    assert.equal(near, found)
    assert.equal((3.5 ^ 2) + (0.5 ^ 2), distance_squared)
  end)

  it("searches a square, so an entity in its corner is further away than the radius", function()
    local corner = place("wooden-chest", 3.5, 3.5)

    local found, distance_squared = nearest.find(scene.surface(), ORIGIN, 4, {name = "wooden-chest"})

    assert.equal(corner, found)
    assert.is_true(distance_squared > 4 * 4)
  end)

  it("finds nothing outside of the square", function()
    place("wooden-chest", 8.5, 0.5)

    assert.is_nil(nearest.find(scene.surface(), ORIGIN, 4, {name = "wooden-chest"}))
  end)
end)
