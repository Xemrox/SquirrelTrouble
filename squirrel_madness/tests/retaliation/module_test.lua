-- Behavioral tests for scripts/retaliation/module.lua. A squirrel dies in the
-- real world with a character as the cause. The tests read the queued waves,
-- the launched waves, the map pins, and the alerts.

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

---@param position MapPosition
---@return LuaEntity
local function build_nest(position)
  local nest = track_entity(surface().create_entity({
    name = "biter-spawner",
    position = position,
    force = game.forces.enemy
  }))
  assert.is_not_nil(nest)
  ---@cast nest -?
  return nest
end

---@param dx number
---@param dy number
---@return MapPosition.struct
local function from_origin(dx, dy)
  return {x = ORIGIN.x + dx, y = ORIGIN.y + dy}
end

-- The death of a squirrel at ORIGIN in this tick, except for the given values.
---@param values Partial<Incident>?
---@return Incident
local function new_incident(values)
  local incident = {
    incident_id = 1,
    surface_index = surface().index,
    player_index = player().index,
    kind = "death",
    tick = game.tick,
    position = ORIGIN,
    severity = constants.retaliation_death_severity,
    message_key = "message.squirrel-madness-squirrel-killed-warning"
  }
  for name, value in pairs(values or {} --[[@as table<string, any>]]) do
    incident[name] = value
  end
  return incident --[[@as Incident]]
end

---@return RetaliationState
local function current_state()
  return retaliation.state(surface().index, player().index)
end

-- Reports one death for each severity, and returns the wave that answers the last one.
---@param ... number
---@return LaunchedWave
local function wave_after(...)
  for _, severity in ipairs({...}) do
    retaliation.escalate(new_incident({severity = severity}))
  end
  retaliation.process_waves(game.tick + constants.retaliation_wave_delay)
  local wave = current_state().last_wave
  assert.is_not_nil(wave)
  ---@cast wave -?
  return wave
end

---@param tick_offset integer?
---@return integer
local function expire_feedback(tick_offset)
  return retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration + (tick_offset or 0))
end

local function set_up()
  scene.set_up(ORIGIN)
  clear_chart_tags()
end

local function tear_down()
  -- Also removes the pins of relocations.
  expire_feedback()
  clear_chart_tags()
  scene.tear_down()
end

describe("retaliation", function()
  before_each(set_up)
  after_each(tear_down)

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

describe("retaliation incidents", function()
  before_each(set_up)
  after_each(tear_down)

  it("adds up the severity of all incidents within the time window", function()
    local first = retaliation.escalate(new_incident({severity = 2}))
    local second = retaliation.escalate(new_incident({severity = 3}))

    assert.equal(2, first.retaliation_level)
    assert.equal(5, second.retaliation_level)
    assert.equal(5, current_state().total_severity)
  end)

  it("forgets an incident after the time window, and not before", function()
    local oldest_tick = game.tick - constants.retaliation_window
    retaliation.escalate(new_incident({incident_id = 1, tick = oldest_tick - 1}))
    retaliation.escalate(new_incident({incident_id = 2, tick = oldest_tick, severity = 2}))

    local state = current_state()
    assert.equal(1, #state.recent_incidents)
    assert.equal(2, state.recent_incidents[1].incident_id)
    assert.equal(2, state.total_severity)
  end)

  it("still starts a late wave at the end of the time window", function()
    build_nest(from_origin(18, 0))
    retaliation.escalate(new_incident())

    assert.equal(1, retaliation.process_waves(game.tick + constants.retaliation_window).launched)
  end)

  it("gives up a wave that did not start within the time window", function()
    build_nest(from_origin(18, 0))
    retaliation.escalate(new_incident())

    assert.equal(0, retaliation.process_waves(game.tick + constants.retaliation_window + 1).launched)
    assert.is_nil(current_state().pending_wave)
    assert.is_nil(current_state().last_wave)
  end)

  it("forgets the last wave after the time window, and not before", function()
    build_nest(from_origin(18, 0))
    wave_after(constants.retaliation_death_severity)

    retaliation.process_waves(game.tick + constants.retaliation_window)
    assert.is_table(current_state().last_wave)

    retaliation.process_waves(game.tick + constants.retaliation_window + 1)
    assert.is_nil(current_state().last_wave)
  end)
end)

describe("retaliation nests", function()
  before_each(set_up)
  after_each(tear_down)

  for name, side in pairs({west = {-1, 0}, east = {1, 0}, north = {0, -1}, south = {0, 1}}) do
    it("finds a nest in the " .. name .. " only within the search radius", function()
      local radius = constants.retaliation_spawner_search_radius
      scene.set_up(ORIGIN, from_origin(side[1] * radius, side[2] * radius))

      build_nest(from_origin(side[1] * (radius + 8), side[2] * (radius + 8)))
      assert.is_nil(retaliation.escalate(new_incident()).revenge_source)

      local nest = build_nest(from_origin(side[1] * (radius - 8), side[2] * (radius - 8)))
      assert.same(nest.position, retaliation.escalate(new_incident()).revenge_source.position)
    end)
  end

  for name, side in pairs({west = -1, east = 1}) do
    it("chooses the nearest nest when it is in the " .. name, function()
      build_nest(from_origin(-side * 24, 0))
      local nearest = build_nest(from_origin(side * 12, 0))
      build_nest(from_origin(side * 24, 0))

      assert.same(nearest.position, retaliation.escalate(new_incident()).revenge_source.position)
    end)
  end

  it("sends the wave from the chosen nest, also when a nearer one appears before the start", function()
    local chosen = build_nest(from_origin(18, 0))
    retaliation.escalate(new_incident())
    build_nest(from_origin(-10, 0))

    retaliation.process_waves(game.tick + constants.retaliation_wave_delay)

    assert.same(chosen.position, current_state().last_wave.source_position)
  end)

  it("sends the wave from another nest when the chosen one is gone", function()
    local chosen = build_nest(from_origin(18, 0))
    local other = build_nest(from_origin(-24, 0))
    retaliation.escalate(new_incident())
    chosen.destroy()

    assert.equal(1, retaliation.process_waves(game.tick + constants.retaliation_wave_delay).launched)

    assert.same(other.position, current_state().last_wave.source_position)
  end)

  it("starts no wave without a nest, and does not try again", function()
    retaliation.escalate(new_incident())

    assert.equal(0, retaliation.process_waves(game.tick + constants.retaliation_wave_delay).launched)
    assert.equal("no-source", current_state().last_wave.status)
    assert.is_nil(current_state().pending_wave)
  end)
end)

describe("retaliation biters", function()
  local NEST = from_origin(18, 0)
  local evolution_before = 0 ---@type number

  before_each(function()
    set_up()
    build_nest(NEST)
    evolution_before = game.forces.enemy.get_evolution_factor(surface())
    game.forces.enemy.set_evolution_factor(0, surface())
  end)

  after_each(function()
    game.forces.enemy.set_evolution_factor(evolution_before, surface())
    tear_down()
  end)

  for level, unit_name in pairs({
    [3] = "small-biter", [4] = "medium-biter", [6] = "medium-biter", [7] = "big-biter", [9] = "big-biter"
  }) do
    it("sends a " .. unit_name .. " at retaliation level " .. level, function()
      local wave = wave_after(level - 1, 1)

      assert.equal(unit_name, wave.unit_name)
      assert.equal(unit_name, launched_wave_units(current_state())[1].name)
    end)
  end

  for evolution, unit_name in pairs({
    [0.29] = "small-biter", [0.3] = "medium-biter", [0.69] = "medium-biter", [0.7] = "big-biter", [0.9] = "big-biter"
  }) do
    it("sends a " .. unit_name .. " at evolution " .. evolution, function()
      game.forces.enemy.set_evolution_factor(evolution, surface())

      assert.equal(unit_name, wave_after(1).unit_name)
    end)
  end

  it("sends more biters after a more severe incident", function()
    local mild = wave_after(1)
    storage.squirrel_retaliation = {}
    local severe = wave_after(3)

    assert.is_true(severe.unit_count > mild.unit_count)
  end)

  it("sends more biters when there were incidents before", function()
    local first = wave_after(1)
    storage.squirrel_retaliation = {}
    local later = wave_after(2, 1)

    assert.is_true(later.unit_count > first.unit_count)
  end)

  it("counts the severity of the incident more than that of earlier ones", function()
    local mild_after_others = wave_after(4, 1)
    storage.squirrel_retaliation = {}
    local severe = wave_after(3)

    assert.is_true(severe.unit_count > mild_after_others.unit_count)
  end)

  it("sends the largest wave after a very severe incident, on all sides of the nest", function()
    local wave = wave_after(constants.retaliation_wave_max_members * 2)
    assert.equal(constants.retaliation_wave_max_members, wave.unit_count)
    assert.equal(wave.unit_count, #wave.unit_positions)

    -- The middle of all biters is the nest when they stand on all sides of it.
    local sum_x, sum_y = 0, 0 ---@type number, number
    for _, position in ipairs(wave.unit_positions) do
      local dx, dy = position.x - NEST.x, position.y - NEST.y
      local distance = math.sqrt(dx * dx + dy * dy)
      assert.is_true(math.abs(distance - constants.retaliation_wave_spawn_radius) < 2, "distance " .. distance)
      sum_x, sum_y = sum_x + dx, sum_y + dy
    end
    assert.is_true(math.abs(sum_x / wave.unit_count) < 1, "too far east or west")
    assert.is_true(math.abs(sum_y / wave.unit_count) < 1, "too far north or south")
  end)

  it("starts no wave when there is no place for a biter around the nest", function()
    local tiles, names = {}, {}
    for _, tile in ipairs(surface().find_tiles_filtered({area = {{NEST.x - 48, NEST.y - 48}, {NEST.x + 48, NEST.y + 48}}})) do
      tiles[#tiles + 1] = {name = "water", position = tile.position}
      names[#names + 1] = {name = tile.name, position = tile.position}
    end
    surface().set_tiles(tiles, false, false)

    retaliation.escalate(new_incident())
    local result = retaliation.process_waves(game.tick + constants.retaliation_wave_delay)
    surface().set_tiles(names, false)

    assert.equal(0, result.launched)
    assert.equal("no-units", current_state().last_wave.status)
    assert.equal(0, current_state().last_wave.unit_count)
    assert.is_nil(current_state().pending_wave)
  end)
end)

describe("retaliation marks on the map", function()
  local DESTINATION = from_origin(6, 0)

  before_each(set_up)
  after_each(tear_down)

  ---@param position MapPosition.struct
  ---@param text string
  ---@return LuaCustomChartTag
  local function add_marker(position, text)
    local tag = player().force.add_chart_tag(surface(), {position = position, text = text})
    assert.is_not_nil(tag)
    ---@cast tag -?
    return tag
  end

  ---@param position MapPosition.struct
  ---@return RetaliationFeedback entry of the pin
  local function report_death(position)
    retaliation.notify(surface(), player().force --[[@as LuaForce]], player().index, new_incident({position = position}))
    local feedback = retaliation.storage_feedback()
    return feedback[#feedback]
  end

  ---@param target_player LuaPlayer
  ---@param squirrel_id integer?
  local function report_relocation(target_player, squirrel_id)
    retaliation.notify_relocation(target_player, squirrel_id, new_incident({
      kind = "relocation",
      destination_region_x = 7,
      destination_region_y = -8,
      destination_position = DESTINATION
    }))
  end

  -- The game can chart an area later than the script asks for it. So this runs action with a stand-in for the force,
  -- and checks the area that the script asks for.
  ---@param center MapPosition.struct
  ---@param action fun(force: LuaForce)
  local function assert_charts_around(center, action)
    local areas = {}
    local force = {
      chart = function(_, area)
        areas[#areas + 1] = area
      end,
      add_chart_tag = function() end
    }
    action(force --[[@as any]])

    assert.equal(1, #areas)
    for _, axis in ipairs({"x", "y"}) do
      local before = center[axis] - areas[1].left_top[axis]
      local after = areas[1].right_bottom[axis] - center[axis]
      assert.is_true(before > 0 and after > 0, axis .. ": the area does not surround the place")
      assert.is_true(before + after < 32, axis .. ": the area is larger than a chunk")
    end
  end

  it("shows the map around the place of a death", function()
    assert_charts_around(ORIGIN, function(force)
      retaliation.notify(surface(), force, nil, new_incident())
    end)
  end)

  it("shows the map around the destination of a relocation", function()
    assert_charts_around(DESTINATION, function(force)
      local target_player = {valid = true, index = 1, force = force, add_pin = function() end}
      report_relocation(target_player --[[@as any]])
    end)
  end)

  it("names a player of the force as the author of a death site when the killer is unknown", function()
    retaliation.notify(surface(), player().force --[[@as LuaForce]], nil, new_incident())

    assert.equal(player(), player().force.find_chart_tags(surface())[1].last_user)
  end)

  it("removes a mark that is long over", function()
    local pin = report_death(ORIGIN).tag

    assert.equal(0, expire_feedback(100))
    assert.is_false(pin.valid)
  end)

  it("removes only the pin of the expired death when two squirrels died at the same place", function()
    local first, second = report_death(ORIGIN), report_death(ORIGIN)
    local first_pin, second_pin = first.tag, second.tag
    first.expires_tick = second.expires_tick + 1
    second.tag = nil

    assert.equal(1, expire_feedback())
    assert.is_true(first_pin.valid)
    assert.is_false(second_pin.valid)
  end)

  it("keeps all other marks when it searches for a pin by its place and text", function()
    local entry = report_death(ORIGIN)
    local pin = entry.tag
    local text = entry.text --[[@as string]]
    local others = {
      add_marker(ORIGIN, "A nice place"),
      add_marker(ORIGIN, "Zoo"),
      add_marker(from_origin(-10, 0), text),
      add_marker(from_origin(10, 0), text),
      add_marker(from_origin(0, -10), text),
      add_marker(from_origin(0, 10), text)
    }
    entry.tag = nil
    entry.tag_number = nil

    expire_feedback()

    assert.is_false(pin.valid)
    for index, other in ipairs(others) do
      assert.is_true(other.valid, "marker " .. index)
    end
  end)

  it("drops the mark of a death on a surface that is gone", function()
    async(60)
    local other_surface = game.create_surface("retaliation-test-" .. game.tick, {width = 64, height = 64} --[[@as MapGenSettings]])
    retaliation.notify(other_surface, player().force --[[@as LuaForce]], player().index, new_incident({
      surface_index = other_surface.index,
      position = {x = 0, y = 0}
    }))
    assert.equal(1, #retaliation.storage_feedback())
    game.delete_surface(other_surface)

    after_ticks(2, function()
      assert.is_false(other_surface.valid)
      assert.equal(0, expire_feedback())
      done()
    end)
  end)

  it("drops the mark of a player who is gone", function()
    report_death(ORIGIN).player_index = 99

    assert.equal(0, expire_feedback())
  end)

  it("drops the alert of a nest that is gone", function()
    local nest = build_nest(from_origin(18, 0))
    local incident = new_incident()
    incident.revenge_source = retaliation.escalate(incident).revenge_source
    retaliation.notify(surface(), player().force --[[@as LuaForce]], player().index, incident)
    assert.equal(2, #retaliation.storage_feedback())
    nest.destroy()

    assert.equal(0, expire_feedback())
  end)

  it("pins a relocated squirrel with its new region until the pin expires", function()
    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.is_not_nil(squirrel_entity)
    ---@cast squirrel_entity -?
    report_relocation(player(), squirrel_id)

    local pin = retaliation.storage_feedback()[1].tag --[[@as LuaPin]]
    local feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)
    assert.same({squirrel_entity}, pin.targets)
    assert.is_truthy(pin.label:find("(7, -8)", 1, true))
    assert.equal(squirrel_entity.unit_number, feedback[1].entity_unit_number)

    assert.equal(1, expire_feedback(-1))
    assert.is_true(pin.valid)
    assert.equal(0, expire_feedback())
    assert.is_false(pin.valid)
  end)

  it("pins the destination when the relocated squirrel has no entity", function()
    report_relocation(player())

    local pin = retaliation.storage_feedback()[1].tag --[[@as LuaPin]]
    assert.same({}, pin.targets)
    assert.same(DESTINATION, pin.position)
    assert.is_truthy(pin.label:find("(7, -8)", 1, true))
  end)
end)

describe("retaliation messages", function()
  local LEVEL = 5
  local force, other_force = {}, {}

  -- A script cannot read what LuaPlayer.print shows. These stand-ins note it.
  ---@param index integer
  ---@param player_force table
  ---@return {index: integer, messages: LocalisedString[]}
  local function stand_in_player(index, player_force)
    local messages = {}
    return {
      index = index,
      valid = true,
      force = player_force,
      messages = messages,
      print = function(message)
        messages[#messages + 1] = message
      end
    }
  end

  -- Reports an incident that the player with the index 1 caused.
  ---@param kind IncidentKind
  ---@param culprit table
  ---@param connected_players table[]
  local function notify(kind, culprit, connected_players)
    local real_game = game
    rawset(_G, "game", setmetatable({
      connected_players = connected_players,
      get_player = function(index)
        return index == culprit.index and culprit or nil
      end
    }, {__index = real_game}))
    local ok, message = pcall(retaliation.notify, real_game.surfaces["nauvis"], force --[[@as LuaForce]], culprit.index, new_incident({
      player_index = culprit.index,
      kind = kind,
      message_key = "message.test",
      retaliation_level = LEVEL
    }))
    rawset(_G, "game", real_game)
    assert(ok, message --[[@as string?]])
  end

  before_each(function()
    set_up()
    -- The tests of the marks cover these two.
    force.chart = function() end
    force.add_chart_tag = function() end
  end)

  after_each(tear_down)

  it("tells every connected player of the force the retaliation level after a death", function()
    local culprit, colleague = stand_in_player(1, force), stand_in_player(2, force)
    local stranger = stand_in_player(3, other_force)

    notify("death", culprit, {culprit, colleague, stranger})

    assert.same({{"message.test", LEVEL}}, culprit.messages)
    assert.same({{"message.test", LEVEL}}, colleague.messages)
    assert.same({}, stranger.messages)
  end)

  it("tells the culprit when nobody of the force is connected", function()
    local culprit, stranger = stand_in_player(1, force), stand_in_player(3, other_force)

    notify("death", culprit, {stranger})

    assert.same({{"message.test", LEVEL}}, culprit.messages)
    assert.same({}, stranger.messages)
  end)

  it("tells only the connected players when the culprit is not connected", function()
    local culprit, colleague = stand_in_player(1, force), stand_in_player(2, force)

    notify("death", culprit, {colleague})

    assert.same({}, culprit.messages)
    assert.same({{"message.test", LEVEL}}, colleague.messages)
  end)

  it("tells nobody about rough handling", function()
    local culprit = stand_in_player(1, force)

    notify("rough-handling", culprit, {culprit})

    assert.same({}, culprit.messages)
  end)
end)
