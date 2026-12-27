-- Behavioral tests for scripts/selection/module.lua: when the overlays of the selection are refreshed.

local constants = require("scripts.constants")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")

local ORIGIN = {x = 3400, y = 3000}

describe("selection refresh", function()
  local player ---@type LuaPlayer

  before_each(function()
    selection.reset()
    scene.set_up(ORIGIN)
    player = game.players[1]
  end)

  after_each(function()
    player.selected = nil
    selection.reset()
    scene.tear_down()
  end)

  it("refreshes the overlays only at the interval", function()
    local interval = constants.survey_overlay_refresh_interval
    local station = scene.surface().create_entity({
      name = constants.names.survey_station,
      position = ORIGIN,
      force = player.force
    })
    assert.is_not_nil(station)
    ---@cast station -?
    player.selected = station
    selection.update_for_player(player, interval)
    station.energy = 60000

    ---@param tick integer
    ---@return boolean?
    local function powered_after_refresh(tick)
      selection.refresh_overlays(tick)
      return selection.survey.state(player.index).powered
    end

    assert.is_false(powered_after_refresh(2 * interval - 1))
    assert.is_false(powered_after_refresh(2 * interval + 1))
    assert.is_true(powered_after_refresh(3 * interval))
  end)

  it("does not fail without a player", function()
    selection.update_for_player(nil, game.tick)
  end)
end)
