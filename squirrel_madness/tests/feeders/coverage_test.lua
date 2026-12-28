-- Behavioral tests for scripts/feeders/coverage.lua through the feeders module
-- interface: region credit for an area and the protection check for a position.

local feeders = require("scripts.feeders.module")
local coverage = require("scripts.feeders.coverage")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 1500, y = 1500}

---@param name string
---@param position MapPosition
---@param nuts integer
---@return LuaEntity
local function spawn_feeder(name, position, nuts)
  local feeder = surface().create_entity({
    name = name,
    position = position,
    force = game.forces.player
  })
  assert.is_not_nil(feeder)
  ---@cast feeder -?

  if nuts > 0 then
    assert.equal(nuts, feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = nuts
    }))
  end

  return feeder
end

describe("feeders coverage", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("gives region credit by tier for stocked feeders and ignores feeders below the stock threshold", function()
    spawn_feeder(constants.names.feeder, {x = ORIGIN.x, y = ORIGIN.y}, 20)
    spawn_feeder(constants.names.steel_feeder, {x = ORIGIN.x + 4, y = ORIGIN.y}, 20)
    spawn_feeder(constants.names.feeder, {x = ORIGIN.x + 8, y = ORIGIN.y}, 19)

    local credit = feeders.region_credit(surface(), {
      left_top = {x = ORIGIN.x - 10, y = ORIGIN.y - 10},
      right_bottom = {x = ORIGIN.x + 20, y = ORIGIN.y + 10}
    })

    assert.equal(3, credit.feeder_count)
    assert.equal(2, credit.stocked_feeders)
    -- Wooden feeder 12 + steel feeder 18; the 19-nut feeder gives nothing.
    assert.equal(30, credit.stocked_feeder_credit)
  end)

  it("protects a position near a stocked feeder and returns that feeder", function()
    local feeder = spawn_feeder(constants.names.feeder, ORIGIN, 20)
    local radius = feeders.protection_radius(feeder.name)

    local near = {x = ORIGIN.x + radius - 1, y = ORIGIN.y}
    local far = {x = ORIGIN.x + radius + 3, y = ORIGIN.y}

    assert.equal(feeder, feeders.find_protecting_feeder(surface().index, near))
    assert.is_nil(feeders.find_protecting_feeder(surface().index, far))
  end)

  it("does not protect a position near a feeder below the stock threshold", function()
    spawn_feeder(constants.names.feeder, ORIGIN, 19)

    assert.is_nil(feeders.find_protecting_feeder(surface().index, {x = ORIGIN.x + 2, y = ORIGIN.y}))
  end)

  it("treats a feeder as stocked when its nuts of all qualities reach the stock threshold together", function()
    local feeder = spawn_feeder(constants.names.steel_feeder, ORIGIN, 1)
    -- The base game has this quality besides "normal", so the test needs no other mod.
    local others = constants.stocked_feeder_threshold - 1
    assert.equal(others, feeder.insert({name = constants.names.nut, count = others, quality = "quality-unknown"}))

    assert.equal(feeder, feeders.find_protecting_feeder(surface().index, {x = ORIGIN.x + 2, y = ORIGIN.y}))
    assert.equal(1, feeders.region_credit(surface(), {
      left_top = {x = ORIGIN.x - 10, y = ORIGIN.y - 10},
      right_bottom = {x = ORIGIN.x + 10, y = ORIGIN.y + 10}
    }).stocked_feeders)
  end)

  it("protects nothing on a surface that does not exist", function()
    assert.is_nil(feeders.find_protecting_feeder(surface().index + 1000, ORIGIN))
  end)

  -- Today all feeders have the same radius, so the search never finds a feeder that is too far away.
  describe("with a larger radius for the steel feeder", function()
    local RADIUS = constants.squirrel_feeder_protection_radius
    local real_protection_radius = coverage.protection_radius

    before_each(function()
      ---@param name string
      ---@return number
      coverage.protection_radius = function(name)
        return name == constants.names.steel_feeder and 2 * RADIUS or RADIUS
      end
    end)

    after_each(function()
      coverage.protection_radius = real_protection_radius
    end)

    -- The position that is this far away from the edge of the feeder.
    ---@type table<string, fun(box: BoundingBox, distance: number): MapPosition.struct>
    local POSITIONS = {
      west = function(box, distance) return {x = box.left_top.x - distance, y = ORIGIN.y} end,
      east = function(box, distance) return {x = box.right_bottom.x + distance, y = ORIGIN.y} end,
      north = function(box, distance) return {x = ORIGIN.x, y = box.left_top.y - distance} end,
      south = function(box, distance) return {x = ORIGIN.x, y = box.right_bottom.y + distance} end
    }

    for side, position_at in pairs(POSITIONS) do
      it("protects up to the radius of the feeder itself, to the " .. side, function()
        local feeder = spawn_feeder(constants.names.feeder, ORIGIN, constants.stocked_feeder_threshold)
        local box = feeder.bounding_box

        assert.equal(feeder, feeders.find_protecting_feeder(surface().index, position_at(box, RADIUS)))
        assert.is_nil(feeders.find_protecting_feeder(surface().index, position_at(box, RADIUS + 0.5)))
      end)
    end
  end)
end)
