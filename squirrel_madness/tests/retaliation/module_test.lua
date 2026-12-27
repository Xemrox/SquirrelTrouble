-- Behavioral tests for scripts/retaliation/module.lua. A squirrel dies in the
-- real world with a character as the cause, and the test reads the result
-- through retaliation's own state view, not through the debug remote.

local constants = require("scripts.constants")
local retaliation = require("scripts.retaliation.module")
local scene = require("tests.scene")
local squirrels = require("scripts.squirrels.module")

local ORIGIN = {x = 2400, y = 2400}
local surface = scene.surface
local track_entity = scene.track_entity

local function player()
  return game.players[1]
end

local function clear_chart_tags()
  for _, tag in ipairs(player().force.find_chart_tags(surface())) do
    if tag.valid then
      tag.destroy()
    end
  end
end

local function custom_alert_count()
  local count = 0
  for _, alerts_by_type in pairs(player().get_alerts({type = defines.alert_type.custom})) do
    for _, alerts in pairs(alerts_by_type) do
      count = count + #alerts
    end
  end

  return count
end

describe("retaliation", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    clear_chart_tags()
    scene.tear_down()
  end)

  it("queues a wave from the nearest spawner when a character kills a squirrel", function()
    scene.spawn_forest(18, ORIGIN)
    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.is_not_nil(squirrel_entity)

    local spawner = track_entity(surface().create_entity({
      name = "biter-spawner",
      position = {x = squirrel_entity.position.x + 18, y = squirrel_entity.position.y --[[@as number]]},
      force = game.forces.enemy
    }))

    assert.is_true(squirrel_entity.die(player().force, player().character))

    local state = retaliation.state(surface().index, player().index)
    assert.equal(constants.retaliation_death_severity, state.total_severity)
    assert.equal(1, #state.recent_incidents)
    assert.is_table(state.pending_wave)
    assert.equal("death", state.pending_wave.trigger)
    assert.same(spawner.position, state.pending_wave.source_position)
  end)

  it("keeps the other death-site pins when an entry expires whose pin the player removed", function()
    scene.spawn_forest(18, ORIGIN)
    for _, offset in ipairs({6, 14}) do
      local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + offset, ORIGIN.y) --[[@as integer]]
      local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
      assert.is_not_nil(squirrel_entity)
      assert.is_true(squirrel_entity.die(player().force, player().character))
    end

    local entries = storage.squirrel_retaliation_feedback ---@type table[]
    assert.equal(2, #entries)
    local removed_pin, kept_pin = entries[1].tag, entries[2].tag
    entries[2].expires_tick = entries[1].expires_tick + 1

    removed_pin.destroy()
    assert.equal(1, retaliation.process_feedback_expiry(entries[1].expires_tick))
    assert.is_true(kept_pin.valid)
  end)

  it("removes the revenge-source alert when its entry expires", function()
    player().remove_alert({type = defines.alert_type.custom})
    scene.spawn_forest(18, ORIGIN)
    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.is_not_nil(squirrel_entity)
    track_entity(surface().create_entity({
      name = "biter-spawner",
      position = {x = squirrel_entity.position.x + 18, y = squirrel_entity.position.y --[[@as number]]},
      force = game.forces.enemy
    }))

    assert.is_true(squirrel_entity.die(player().force, player().character))
    assert.equal(1, custom_alert_count())

    retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration)
    assert.equal(0, custom_alert_count())
  end)
end)
