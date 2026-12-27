-- Behavioral tests for scripts/retaliation/module.lua. A squirrel dies in the
-- real world with a character as the cause, and the test reads the result
-- through retaliation's own state view, not through the debug remote.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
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

---@return LuaEntity squirrel_entity
---@return MapPosition.struct position
local function spawn_squirrel_near_nest()
  scene.spawn_forest(18, ORIGIN)
  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(squirrel_entity)
  ---@cast squirrel_entity -?
  local position = squirrel_entity.position --[[@as MapPosition.struct]]
  track_entity(surface().create_entity({
    name = "biter-spawner",
    position = {x = position.x + 18, y = position.y},
    force = game.forces.enemy
  }))

  return squirrel_entity, position
end

---@param state RetaliationState?
---@return LuaEntity[]
local function launched_wave_units(state)
  local units = {}
  local wave = state and state.last_wave or nil
  if not (wave and wave.source_position and wave.target_position) then
    return units
  end

  local search_radius = constants.retaliation_wave_spawn_search_radius + constants.retaliation_wave_spawn_radius + 4
  local source = wave.source_position
  for _, entity in ipairs(surface().find_entities_filtered({
    area = {
      {source.x - search_radius, source.y - search_radius},
      {source.x + search_radius, source.y + search_radius}
    },
    force = game.forces.enemy,
    type = "unit"
  })) do
    if entity.valid and entity.commandable and entity.commandable.has_command then
      local command = entity.commandable.command
      if command
        and command.type == defines.command.attack_area
        and command.destination
        and command.destination.x == wave.target_position.x
        and command.destination.y == wave.target_position.y
      then
        units[#units + 1] = entity
      end
    end
  end

  return units
end

describe("retaliation", function()
  before_each(function()
    scene.set_up(ORIGIN)
    clear_chart_tags()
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

  it("keeps the player's own map tags when an expiring relocation pin handle is stale", function()
    local origin_trees = scene.spawn_forest(18, ORIGIN)
    local origin_coord = regions.position_to_region_coord(ORIGIN)
    scene.fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5)

    for index = 1, 4 do
      regions.note_tree_loss(surface().index, origin_trees[index].position, 1, game.tick)
      origin_trees[index].destroy()
    end

    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    remote.call(constants.mod_name, "debug_relocate_squirrel", squirrel_id, player().index)
    track_entity(squirrels.entity_for_squirrel_id(squirrel_id))

    local feedback = storage.squirrel_retaliation_feedback ---@type table[]
    assert.equal("relocation-destination-pin", feedback[1].kind)
    feedback[1].tag = nil

    local player_tag = player().force.add_chart_tag(surface(), {
      position = feedback[1].position,
      text = "my marker"
    })
    assert.is_not_nil(player_tag)

    local remaining_after_expiry = remote.call(
      constants.mod_name,
      "debug_process_retaliation_feedback_expiry",
      game.tick + constants.retaliation_feedback_duration
    )

    assert.equal(0, remaining_after_expiry)
    assert.is_true(player_tag.valid)
    player_tag.destroy()
  end)

  it("attributes a squirrel death to the player and queues a revenge wave", function()
    local squirrel_entity, position = spawn_squirrel_near_nest()
    local before = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)

    assert.is_true(squirrel_entity.die(player().force, player().character))

    local after = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)
    local incidents = remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index)
    local state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index)
    local incident = incidents[#incidents]

    assert.equal("death", incident.kind)
    assert.equal(constants.retaliation_death_severity, incident.severity)
    assert.is_not_nil(incident.revenge_source)
    assert.equal(constants.retaliation_death_severity, state.total_severity)
    assert.equal("death", state.pending_wave.trigger)
    assert.is_true(after.squirrel_death_penalty > before.squirrel_death_penalty)
    assert.is_true(after.squirrel_unrest > before.squirrel_unrest)
    assert.is_true(after.squirrel_trust < before.squirrel_trust)
  end)

  it("creates temporary death-site and revenge-source feedback for squirrel deaths", function()
    local squirrel_entity = spawn_squirrel_near_nest()
    assert.is_true(squirrel_entity.die(player().force, player().character))

    local feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)
    local chart_tags = player().force.find_chart_tags(surface())
    assert.equal(2, #feedback)
    assert.equal("death-site-pin", feedback[1].kind)
    assert.equal("revenge-source-alert", feedback[2].kind)
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[1].expires_tick)
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[2].expires_tick)
    assert.equal(1, #chart_tags)
    assert.equal("Squirrel death site", chart_tags[1].text)

    local remaining_before_expiry = remote.call(
      constants.mod_name,
      "debug_process_retaliation_feedback_expiry",
      game.tick + constants.retaliation_feedback_duration - 1
    )
    assert.equal(2, remaining_before_expiry)

    local remaining_after_expiry = remote.call(
      constants.mod_name,
      "debug_process_retaliation_feedback_expiry",
      game.tick + constants.retaliation_feedback_duration
    )
    local final_feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)
    local final_chart_tags = player().force.find_chart_tags(surface())

    assert.equal(0, remaining_after_expiry)
    assert.equal(0, #final_feedback)
    assert.equal(0, #final_chart_tags)
  end)

  it("clears death-site pins even when the stored tag handle is stale", function()
    local squirrel_entity = spawn_squirrel_near_nest()
    assert.is_true(squirrel_entity.die(player().force, player().character))

    local feedback = storage.squirrel_retaliation_feedback ---@type table[]
    assert.equal("death-site-pin", feedback[1].kind)
    feedback[1].tag = nil
    feedback[1].tag_number = nil

    local remaining_after_expiry = remote.call(
      constants.mod_name,
      "debug_process_retaliation_feedback_expiry",
      game.tick + constants.retaliation_feedback_duration
    )
    local final_chart_tags = player().force.find_chart_tags(surface())

    assert.equal(0, remaining_after_expiry)
    assert.equal(0, #final_chart_tags)
  end)

  it("launches a bounded revenge wave at the incident hotspot", function()
    local squirrel_entity, position = spawn_squirrel_near_nest()
    assert.is_true(squirrel_entity.die(player().force, player().character))

    local before_delay = remote.call(constants.mod_name, "debug_process_retaliation_waves", game.tick + constants.retaliation_wave_delay - 1)
    local before_state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index)

    assert.equal(0, before_delay.launched)
    assert.is_not_nil(before_state.pending_wave)

    local launched = remote.call(constants.mod_name, "debug_process_retaliation_waves", game.tick + constants.retaliation_wave_delay)
    local after_state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index) --[[@as RetaliationState]]
    local units = launched_wave_units(after_state)

    assert.equal(1, launched.launched)
    assert.is_nil(after_state.pending_wave)
    assert.is_table(after_state.last_wave)
    assert.equal("death", after_state.last_wave.trigger)
    assert.equal("launched", after_state.last_wave.status)
    assert.is_true(after_state.last_wave.unit_count >= 1)
    assert.is_true(after_state.last_wave.unit_count <= constants.retaliation_wave_max_members)
    assert.equal(after_state.last_wave.unit_count, #units)

    for _, unit in ipairs(units) do
      local command = unit.commandable.command

      assert.equal(game.forces.enemy, unit.force)
      assert.is_true(unit.commandable.has_command)
      assert.equal(defines.command.attack_area, command.type)
      assert.equal(position.x, command.destination.x)
      assert.equal(position.y, command.destination.y)
      assert.equal(constants.retaliation_wave_attack_radius, command.radius)
    end

    local second_launch = remote.call(constants.mod_name, "debug_process_retaliation_waves", game.tick + constants.retaliation_wave_delay + 30)
    local final_state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index)

    assert.equal(0, second_launch.launched)
    assert.equal(after_state.last_wave.unit_count, final_state.last_wave.unit_count)
  end)
end)
