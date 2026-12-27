-- Behavioral tests for scripts/debug/module.lua. Squirrels in a small forest are
-- spawned, inspected, and removed through the debug remote. It has no player as
-- the cause of a squirrel's death.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local squirrels = require("scripts.squirrels.module")

local ORIGIN = {x = 3000, y = 2800}
local surface = scene.surface

local function spawn_squirrel_in_forest()
  scene.spawn_forest(18, ORIGIN)
  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(entity)
  return squirrel_id, entity
end

---@param position MapPosition
---@return RegionReport
local function fresh_region_report(position)
  return regions.get_region_report_at_position(surface(), position, {fresh = true})
end

---@param position MapPosition
---@return SquirrelState
local function squirrel_state_at(position)
  return remote.call(constants.mod_name, "debug_squirrel_state_at_position", surface().index, position.x, position.y) --[[@as SquirrelState]]
end

describe("debug remote", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("counts one squirrel death, starts grief and records no incident when the debug remote kills a squirrel", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    local position = entity.position
    assert.equal(0, fresh_region_report(position).recent_squirrel_deaths)
    assert.are_not.equal("grieving", squirrel_state_at(position))

    assert.is_true(remote.call(constants.mod_name, "debug_kill_squirrel", squirrel_id))

    assert.is_nil(squirrels.entity_for_squirrel_id(squirrel_id))
    assert.equal(1, fresh_region_report(position).recent_squirrel_deaths)
    assert.equal("grieving", squirrel_state_at(position))
    assert.equal(0, #remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index))
  end)

  it("exposes remote/debug inspection for squirrel state and local nuisance actions", function()
    local squirrel_id = spawn_squirrel_in_forest()
    local report = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)

    assert.is_number(squirrel_id)
    assert.equal(1, #report.squirrels)
    assert.equal(squirrel_id, report.squirrels[1].squirrel_id)
    assert.is_string(report.squirrels[1].state)
    assert.is_string(report.squirrels[1].mode)
    assert.is_table(report.squirrels[1].position)
  end)

  it("starts the fear of a squirrel at the tick that the debug command for a step gets", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    local tick = game.tick + 600

    remote.call(constants.mod_name, "debug_handle_player_step", game.players[1].index, entity.position.x, entity.position.y, tick)

    assert.equal(tick + constants.squirrel_fear_duration, squirrels.snapshot(squirrel_id).fear_until_tick)
  end)

  it("ignores a step of a player that does not exist", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()

    remote.call(constants.mod_name, "debug_handle_player_step", #game.players + 1, entity.position.x, entity.position.y)

    assert.are_not.equal("flee", squirrels.snapshot(squirrel_id).mode)
  end)

  it("can clear all squirrels on a surface in one debug call", function()
    spawn_squirrel_in_forest()
    remote.call(constants.mod_name, "debug_force_region_squirrels", surface().index, ORIGIN.x + 10, ORIGIN.y)

    local before = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)
    local destroyed = remote.call(constants.mod_name, "debug_clear_surface_squirrels", surface().index)
    local after = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)

    assert.is_true(#before.squirrels >= 2)
    assert.equal(#before.squirrels, destroyed)
    assert.equal(0, #after.squirrels)
  end)
end)
