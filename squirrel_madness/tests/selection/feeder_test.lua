-- Behavioral tests for scripts/selection/feeder.lua: the feeder overlay that
-- shows a player the protection radius of a selected feeder.

local feeders = require("scripts.feeders.module")
local selection = require("scripts.selection.module")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local ORIGIN = {x = 1500, y = 1500}
local surface = scene.surface

local function player()
  return game.players[1]
end

describe("selection feeder overlay", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    selection.feeder.clear(player().index)
    scene.tear_down()
  end)

  it("draws the overlay with the radius that the protection check uses", function()
    local feeder = surface().create_entity({
      name = constants.names.steel_feeder,
      position = ORIGIN,
      force = game.forces.player
    })
    assert.is_not_nil(feeder)
    ---@cast feeder -?
    assert.equal(20, feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = 20
    }))

    selection.feeder.show(player(), feeder, game.tick)
    local overlay = selection.feeder.state(player().index)

    assert.is_table(overlay)
    assert.equal(feeders.protection_radius(feeder.name), overlay.radius)
  end)

  it("shows and clears the feeder protection-radius overlay for the selecting player", function()
    local feeder = surface().create_entity({
      name = constants.names.feeder,
      position = ORIGIN,
      force = game.forces.player
    })
    local inventory = feeder.get_inventory(defines.inventory.chest)

    assert.is_not_nil(inventory)
    assert.equal(constants.stocked_feeder_threshold, inventory.insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    }))

    local shown = remote.call(
      constants.mod_name,
      "debug_show_feeder_overlay",
      player().index,
      surface().index,
      feeder.position.x,
      feeder.position.y
    )
    local overlay = remote.call(constants.mod_name, "debug_get_feeder_overlay_state", player().index)

    assert.is_table(shown)
    assert.is_true(shown.stocked)
    assert.is_table(overlay)
    assert.is_true(overlay.stocked)
    assert.equal(constants.squirrel_feeder_protection_radius, overlay.radius)
    assert.equal(2, overlay.render_count)

    assert.is_true(remote.call(constants.mod_name, "debug_clear_feeder_overlay", player().index))
    assert.is_nil(remote.call(constants.mod_name, "debug_get_feeder_overlay_state", player().index))
  end)
end)
