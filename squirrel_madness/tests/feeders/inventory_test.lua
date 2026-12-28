-- Behavioral tests for scripts/feeders/inventory.lua. is_feeder_name,
-- is_stocked and shows_nuts are pure threshold helpers; get_inventory /
-- get_nut_count read live entity
-- inventories, so a real feeder entity is created for the inventory-backed
-- assertions. The stock thresholds drive whether a region counts a feeder, so
-- their exact boundaries are pinned here.

local inventory_ops = require("scripts.feeders.inventory")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 1100, y = 1100}

describe("feeders.inventory submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  ---@param name string?
  ---@param position MapPosition?
  ---@return LuaEntity
  local function new_feeder(name, position)
    local entity = surface().create_entity({
      name = name or constants.names.feeder,
      position = position or ORIGIN,
      force = "player"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  it("recognizes the name of every feeder tier and rejects others", function()
    assert.is_true(inventory_ops.is_feeder_name(constants.names.feeder))
    assert.is_true(inventory_ops.is_feeder_name(constants.names.steel_feeder))
    assert.is_falsy(inventory_ops.is_feeder_name(constants.names.nut_tree))
    assert.is_falsy(inventory_ops.is_feeder_name("nonexistent-entity"))
  end)

  it("treats a feeder as stocked only at the stocked threshold", function()
    local threshold = constants.stocked_feeder_threshold
    assert.is_falsy(inventory_ops.is_stocked(threshold - 1))
    assert.is_true(inventory_ops.is_stocked(threshold))
    assert.is_true(inventory_ops.is_stocked(threshold + 5))
  end)

  it("shows the nuts only at the visual stock threshold", function()
    local threshold = constants.feeder_visual_stock_threshold
    assert.is_falsy(inventory_ops.shows_nuts(threshold - 1))
    assert.is_true(inventory_ops.shows_nuts(threshold))
  end)

  it("reads the nut count from a live feeder inventory", function()
    local feeder = new_feeder()
    assert.equal(0, inventory_ops.get_nut_count(feeder))

    local inventory = inventory_ops.get_inventory(feeder)
    inventory.insert({name = constants.names.nut, count = 13})
    assert.equal(13, inventory_ops.get_nut_count(feeder))
  end)

  it("counts a nut of any quality as one nut, but no other item", function()
    local feeder = new_feeder(constants.names.steel_feeder)
    local inventory = inventory_ops.get_inventory(feeder)
    -- The base game has this quality besides "normal", so the test needs no other mod.
    assert.equal(4, inventory.insert({name = constants.names.nut, count = 4, quality = "quality-unknown"}))
    assert.equal(3, inventory.insert({name = constants.names.nut, count = 3}))
    assert.equal(7, inventory_ops.get_nut_count(feeder))

    inventory.clear()
    assert.equal(2, inventory.insert({name = "wood", count = 2}))
    assert.equal(0, inventory_ops.get_nut_count(feeder))
  end)

  it("gives steel feeders double the nut capacity of the wooden feeder", function()
    local wooden = new_feeder(constants.names.feeder)
    local steel = new_feeder(constants.names.steel_feeder, {x = ORIGIN.x + 4, y = ORIGIN.y})
    local wooden_inventory = wooden.get_inventory(defines.inventory.chest)
    local steel_inventory = steel.get_inventory(defines.inventory.chest)

    assert.equal(100, wooden_inventory.insert({name = constants.names.nut, count = 200}))
    assert.equal(200, steel_inventory.insert({name = constants.names.nut, count = 200}))
  end)
end)
