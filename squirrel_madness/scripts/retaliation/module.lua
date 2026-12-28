local constants = require("scripts.constants")
local math2d = require("math2d")
local squirrels = require("scripts.squirrels.module")
local position_util = require("scripts.util.position")

local module = {}

---@class RevengeSource
---@field name string
---@field position MapPosition.struct

---@class RetaliationIncident
---@field incident_id integer
---@field tick integer
---@field severity number
---@field kind IncidentKind

---@class RetaliationWave
---@field incident_id integer
---@field trigger IncidentKind
---@field tick integer
---@field severity number
---@field retaliation_level number
---@field target_position MapPosition.struct
---@field source_position MapPosition.struct

---@class LaunchedWave : RetaliationWave
---@field launched_tick integer
---@field unit_name string?
---@field unit_count integer
---@field unit_positions MapPosition.struct[]
---@field status "no-source"|"no-units"|"launched"

-- The incidents of one player on one surface, and the waves that answer them.
---@class RetaliationState
---@field surface_index integer
---@field player_index integer
---@field recent_incidents RetaliationIncident[]
---@field total_severity number
---@field pending_wave RetaliationWave?
---@field last_wave LaunchedWave?

-- A pin or an alert that a player sees until it expires.
---@class RetaliationFeedback
---@field kind "death-site-pin"|"relocation-destination-pin"|"revenge-source-alert"
---@field player_index integer
---@field incident_id integer
---@field expires_tick integer
---@field surface_index integer? only of a pin
---@field tag (LuaCustomChartTag|LuaPin)? only of a pin
---@field tag_number integer? only of a death site
---@field position MapPosition.struct? only of a pin
---@field text string? only of a death site
---@field entity LuaEntity? only of an alert
---@field entity_unit_number integer?
---@field message LocalisedString? only of an alert

---@return table<string, RetaliationState>
local function get_squirrel_retaliation()
  storage.squirrel_retaliation = storage.squirrel_retaliation or {}
  return storage.squirrel_retaliation
end

---@return RetaliationFeedback[]
local function get_squirrel_retaliation_feedback()
  storage.squirrel_retaliation_feedback = storage.squirrel_retaliation_feedback or {}
  return storage.squirrel_retaliation_feedback
end

---@param surface_index integer
---@param player_index integer
---@return string
local function retaliation_state_key(surface_index, player_index)
  return surface_index .. ":" .. player_index
end

---@param surface_index integer
---@param player_index integer
---@return RetaliationState
local function get_state(surface_index, player_index)
  local retaliation = get_squirrel_retaliation()
  local key = retaliation_state_key(surface_index, player_index)
  retaliation[key] = retaliation[key] or {
    surface_index = surface_index,
    player_index = player_index,
    recent_incidents = {},
    total_severity = 0,
    pending_wave = nil,
    last_wave = nil
  }
  return retaliation[key]
end

---@param state RetaliationState
---@param tick integer
local function prune_state(state, tick)
  local cutoff_tick = tick - constants.retaliation_window
  local total_severity = 0 ---@type number
  local write_index = 1

  for read_index = 1, #state.recent_incidents do
    local incident = state.recent_incidents[read_index]
    if incident.tick >= cutoff_tick then
      state.recent_incidents[write_index] = incident
      write_index = write_index + 1
      total_severity = total_severity + (incident.severity or 0)
    end
  end

  for index = write_index, #state.recent_incidents do
    state.recent_incidents[index] = nil
  end

  state.total_severity = total_severity

  if state.pending_wave and state.pending_wave.tick < cutoff_tick then
    state.pending_wave = nil
  end

  if state.last_wave and state.last_wave.tick < cutoff_tick then
    state.last_wave = nil
  end
end

---@param force LuaForce
---@return LuaPlayer[]
local function connected_force_players(force)
  local players = {}

  for _, player in ipairs(game.connected_players) do
    if player.valid and player.force == force then
      players[#players + 1] = player
    end
  end

  return players
end

---@param surface LuaSurface
---@param position MapPosition
---@return LuaEntity?
local function find_revenge_spawner(surface, position)
  local nearest
  local nearest_distance

  for _, spawner in ipairs(surface.find_entities_filtered({
    area = {
      {position.x - constants.retaliation_spawner_search_radius, position.y - constants.retaliation_spawner_search_radius},
      {position.x + constants.retaliation_spawner_search_radius, position.y + constants.retaliation_spawner_search_radius}
    },
    type = "unit-spawner",
    force = "enemy"
  })) do
    if spawner.valid then
      local distance = math2d.position.distance_squared(position, spawner.position)
      if not nearest or distance < nearest_distance then
        nearest = spawner
        nearest_distance = distance
      end
    end
  end

  return nearest
end

-- For tests and the debug remote. Gets or creates the retaliation entry for
-- surface_index and player_index, prunes incidents older than the retaliation
-- window and returns the live entry. Callers must not write to it.
---@param surface_index integer
---@param player_index integer
---@return RetaliationState
function module.state(surface_index, player_index)
  local state = get_state(surface_index, player_index)
  prune_state(state, game.tick)
  return state
end

---@param incident Incident
---@return {retaliation_level: number, revenge_source: RevengeSource?}
function module.escalate(incident)
  local surface = game.surfaces[incident.surface_index]
  local state = get_state(incident.surface_index, incident.player_index)
  prune_state(state, incident.tick)
  -- Only a death is escalated, and a death has a severity.
  state.recent_incidents[#state.recent_incidents + 1] = {
    incident_id = incident.incident_id,
    tick = incident.tick,
    severity = incident.severity --[[@as number]],
    kind = incident.kind
  }
  state.total_severity = state.total_severity + incident.severity

  local spawner = find_revenge_spawner(surface, incident.position)
  state.pending_wave = {
    incident_id = incident.incident_id,
    trigger = incident.kind,
    tick = incident.tick,
    severity = incident.severity --[[@as number]],
    retaliation_level = state.total_severity,
    target_position = position_util.clone(incident.position),
    source_position = position_util.clone((spawner and spawner.position) or incident.position)
  }

  return {
    retaliation_level = state.total_severity,
    revenge_source = spawner and {
      name = spawner.name,
      position = position_util.clone(spawner.position)
    } or nil
  }
end

---@param surface LuaSurface?
---@param revenge_source RevengeSource?
---@return LuaEntity?
local function resolve_revenge_source_entity(surface, revenge_source)
  if not (surface and surface.valid and revenge_source) then
    return nil
  end

  if revenge_source.position then
    local candidates = surface.find_entities_filtered({
      area = {
        {revenge_source.position.x - 1, revenge_source.position.y - 1},
        {revenge_source.position.x + 1, revenge_source.position.y + 1}
      },
      type = "unit-spawner",
      force = "enemy"
    })

    for _, entity in ipairs(candidates) do
      if entity.valid then
        return entity
      end
    end
  end

  return nil
end

---@param enemy_force LuaForce?
---@param surface LuaSurface?
---@param retaliation_level number?
---@return string
local function retaliation_wave_unit_name(enemy_force, surface, retaliation_level)
  local evolution = 0 ---@type number
  local level = retaliation_level or 0

  if enemy_force and enemy_force.valid and surface and surface.valid then
    evolution = enemy_force.get_evolution_factor(surface)
  end

  if evolution >= 0.7 or level >= 7 then
    return "big-biter"
  end

  if evolution >= 0.3 or level >= 4 then
    return "medium-biter"
  end

  return "small-biter"
end

---@param wave RetaliationWave
---@return integer
local function retaliation_wave_member_count(wave)
  local severity = wave.severity or 0
  local retaliation_level = wave.retaliation_level or severity
  local count = severity + math.floor(retaliation_level / 2)

  return math.max(1, math.min(constants.retaliation_wave_max_members, count)) --[[@as integer]]
end

---@param surface LuaSurface
---@param wave RetaliationWave
---@return LuaEntity?
local function resolve_retaliation_spawner(surface, wave)
  local source_position = wave.source_position or wave.target_position
  if not source_position then
    return nil
  end

  return find_revenge_spawner(surface, source_position)
end

---@param target_position MapPosition
---@return Command
local function create_retaliation_command(target_position)
  return {
    type = defines.command.attack_area,
    destination = target_position,
    radius = constants.retaliation_wave_attack_radius,
    distraction = defines.distraction.by_enemy
  }
end

---@param surface LuaSurface
---@param spawner LuaEntity
---@param unit_name string
---@param angle number the direction from the nest, in radians
---@return MapPosition?
local function find_wave_spawn_position(surface, spawner, unit_name, angle)
  local anchor = {
    x = spawner.position.x + (math.cos(angle) * constants.retaliation_wave_spawn_radius),
    y = spawner.position.y + (math.sin(angle) * constants.retaliation_wave_spawn_radius)
  }
  return surface.find_non_colliding_position(
    unit_name,
    anchor,
    constants.retaliation_wave_spawn_search_radius,
    0.5,
    true
  ) or surface.find_non_colliding_position(
    unit_name,
    spawner.position,
    constants.retaliation_wave_spawn_search_radius,
    0.5,
    true
  )
end

-- Returns the biter on its way to the target, or nil when there is no place for it.
---@param surface LuaSurface
---@param spawner LuaEntity
---@param unit_name string
---@param angle number the direction from the nest, in radians
---@param target_position MapPosition
---@return LuaEntity?
local function spawn_wave_member(surface, spawner, unit_name, angle, target_position)
  local spawn_position = find_wave_spawn_position(surface, spawner, unit_name, angle)
  if not spawn_position then
    return nil
  end

  local unit = surface.create_entity({
    name = unit_name,
    position = spawn_position,
    force = game.forces["enemy"],
    source = spawner,
    target = target_position,
    create_build_effect_smoke = false,
    raise_built = false
  })

  if unit and unit.valid and unit.commandable then
    unit.commandable.set_command(create_retaliation_command(target_position))
    return unit
  elseif unit and unit.valid then
    unit.destroy()
  end

  return nil
end

---@param state RetaliationState
---@param tick integer
---@return LaunchedWave?
local function launch_retaliation_wave(state, tick)
  local wave = state.pending_wave
  if not wave then
    return nil
  end

  local surface = game.surfaces[state.surface_index]
  local target_position = wave.target_position
  local spawner = surface and resolve_retaliation_spawner(surface, wave) or nil

  local launched_wave = {
    incident_id = wave.incident_id,
    trigger = wave.trigger,
    tick = wave.tick,
    launched_tick = tick,
    severity = wave.severity,
    retaliation_level = wave.retaliation_level,
    target_position = position_util.clone(target_position),
    source_position = position_util.clone((spawner and spawner.position) or wave.source_position),
    unit_name = nil,
    unit_count = 0,
    unit_positions = {},
    status = "no-source"
  }

  if not (surface and target_position and spawner and spawner.valid) then
    state.pending_wave = nil
    state.last_wave = launched_wave
    return launched_wave
  end

  local enemy_force = game.forces["enemy"]
  local unit_name = retaliation_wave_unit_name(enemy_force, surface, wave.retaliation_level)
  local member_count = retaliation_wave_member_count(wave)
  launched_wave.unit_name = unit_name
  launched_wave.status = "no-units"

  for index = 1, member_count do
    local angle = ((index - 1) / member_count) * math.pi * 2
    local unit = spawn_wave_member(surface, spawner, unit_name, angle, target_position)
    if unit then
      launched_wave.unit_count = launched_wave.unit_count + 1
      launched_wave.unit_positions[#launched_wave.unit_positions + 1] = position_util.clone(unit.position)
    end
  end

  if launched_wave.unit_count > 0 then
    launched_wave.status = "launched"
  end

  state.pending_wave = nil
  state.last_wave = launched_wave
  return launched_wave
end

---@param tick integer
---@return {launched: integer}
function module.process_waves(tick)
  local launched = 0
  local retaliation = get_squirrel_retaliation()

  for _, state in pairs(retaliation) do
    prune_state(state, tick)

    local wave = state.pending_wave
    if wave and tick >= (wave.tick + constants.retaliation_wave_delay) then
      local launched_wave = launch_retaliation_wave(state, tick)
      if launched_wave and launched_wave.status == "launched" then
        launched = launched + 1
      end
    end
  end

  return {
    launched = launched
  }
end

---@param tags LuaCustomChartTag[]
---@param tag_number integer?
---@return boolean
local function destroy_tag_by_number(tags, tag_number)
  for _, candidate in ipairs(tags) do
    if candidate.valid and tag_number and candidate.tag_number == tag_number then
      candidate.destroy()
      return true
    end
  end

  return false
end

---@param tags LuaCustomChartTag[]
---@param position MapPosition
---@param expected_text string?
---@return boolean
local function destroy_tags_by_place(tags, position, expected_text)
  local destroyed = false

  for _, candidate in ipairs(tags) do
    if candidate.valid then
      local dx = candidate.position.x - position.x
      local dy = candidate.position.y - position.y
      local matches_position = (dx * dx) + (dy * dy) <= 1
      local matches_text = (not expected_text) or candidate.text == expected_text
      if matches_position and matches_text then
        candidate.destroy()
        destroyed = true
      end
    end
  end

  return destroyed
end

---@param entry RetaliationFeedback
---@param player LuaPlayer?
---@return boolean
local function destroy_feedback_pin(entry, player)
  local tag = entry.tag
  if tag and tag.valid then
    tag.destroy()
    return true
  end

  -- Relocation pins are LuaPins, not chart tags: a chart-tag search can only hit the player's own markers.
  if entry.kind == "relocation-destination-pin" then
    return false
  end

  local surface = entry.surface_index and game.surfaces[entry.surface_index] or nil
  if not (surface and player and player.valid) then
    return false
  end

  local tags = player.force.find_chart_tags(surface)
  if destroy_tag_by_number(tags, entry.tag_number) then
    return true
  end

  return entry.position ~= nil and destroy_tags_by_place(tags, entry.position, entry.text)
end

---@param tick integer
---@return integer
function module.process_feedback_expiry(tick)
  local feedback = get_squirrel_retaliation_feedback()
  local write_index = 1

  for read_index = 1, #feedback do
    local entry = feedback[read_index]
    if tick >= entry.expires_tick then
      local player = game.get_player(entry.player_index)
      if player and player.valid then
        if entry.kind == "death-site-pin" or entry.kind == "relocation-destination-pin" then
          destroy_feedback_pin(entry, player)
        elseif entry.kind == "revenge-source-alert" then
          local entity = entry.entity
          if entity and entity.valid then
            player.remove_alert({
              entity = entity,
              icon = {type = "item", name = constants.names.nut},
              message = entry.message
            })
          end
        end
      end
    else
      feedback[write_index] = entry
      write_index = write_index + 1
    end
  end

  for index = write_index, #feedback do
    feedback[index] = nil
  end

  return #feedback
end

---@param force LuaForce
---@param incident Incident
local function chart_relocation_destination(force, incident)
  local surface = game.surfaces[incident.surface_index]
  local destination = incident.destination_position
  if not (surface and destination) then
    return
  end

  force.chart(surface, {
    left_top = {x = destination.x - 4, y = destination.y - 4},
    right_bottom = {x = destination.x + 4, y = destination.y + 4}
  })
end

-- Pins the squirrel, or its destination when the squirrel has no entity.
---@param player LuaPlayer
---@param squirrel_entity LuaEntity?
---@param incident Incident
---@param label string
---@return LuaPin?
local function add_relocation_pin(player, squirrel_entity, incident, label)
  if squirrel_entity and squirrel_entity.valid then
    return player.add_pin({
      entity = squirrel_entity,
      label = label,
      preview_distance = 256,
      always_visible = true
    })
  end

  local surface = game.surfaces[incident.surface_index]
  if surface and incident.destination_position then
    return player.add_pin({
      surface = surface,
      position = incident.destination_position,
      label = label,
      preview_distance = 256,
      always_visible = true
    })
  end

  return nil
end

---@param player LuaPlayer?
---@param squirrel_id integer?
---@param incident Incident?
function module.notify_relocation(player, squirrel_id, incident)
  if not (player and player.valid and incident and incident.kind == "relocation") then
    return
  end

  local label = "Relocated squirrel"
  if incident.destination_region_x and incident.destination_region_y then
    label = label .. " (" .. incident.destination_region_x .. ", " .. incident.destination_region_y .. ")"
  end
  local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)

  chart_relocation_destination(player.force --[[@as LuaForce]], incident)
  local tag = add_relocation_pin(player, squirrel_entity, incident, label)

  if tag then
    local feedback = get_squirrel_retaliation_feedback()
    feedback[#feedback + 1] = {
      kind = "relocation-destination-pin",
      player_index = player.index,
      incident_id = incident.incident_id,
      expires_tick = game.tick + constants.retaliation_feedback_duration,
      surface_index = incident.surface_index,
      tag = tag,
      position = {
        x = incident.destination_position.x,
        y = incident.destination_position.y
      },
      entity_unit_number = squirrel_entity and squirrel_entity.valid and squirrel_entity.unit_number or nil
    }
  end
end

---@param surface LuaSurface
---@param force LuaForce
---@param incident Incident
---@param author LuaPlayer?
---@return LuaCustomChartTag?
local function mark_death_site(surface, force, incident, author)
  local death_position = incident.position
  force.chart(surface, {
    left_top = {x = death_position.x - 1, y = death_position.y - 1},
    right_bottom = {x = death_position.x + 1, y = death_position.y + 1}
  })
  return force.add_chart_tag(surface, {
    position = death_position,
    text = "Squirrel death site",
    last_user = author
  })
end

---@param player LuaPlayer
---@param surface LuaSurface
---@param incident Incident
---@param tag LuaCustomChartTag
local function remember_death_site(player, surface, incident, tag)
  local feedback = get_squirrel_retaliation_feedback()
  feedback[#feedback + 1] = {
    kind = "death-site-pin",
    player_index = player.index,
    incident_id = incident.incident_id,
    expires_tick = game.tick + constants.retaliation_feedback_duration,
    surface_index = surface.index,
    tag = tag,
    tag_number = tag.valid and tag.tag_number or nil,
    position = {
      x = incident.position.x,
      y = incident.position.y
    },
    text = "Squirrel death site"
  }
end

---@param player LuaPlayer
---@param surface LuaSurface
---@param incident Incident
---@param message LocalisedString
local function alert_revenge_source(player, surface, incident, message)
  local spawner = resolve_revenge_source_entity(surface, incident.revenge_source)
  if spawner and spawner.valid then
    player.add_custom_alert(
      spawner,
      {type = "item", name = constants.names.nut},
      message,
      true
    )

    local feedback = get_squirrel_retaliation_feedback()
    feedback[#feedback + 1] = {
      kind = "revenge-source-alert",
      player_index = player.index,
      incident_id = incident.incident_id,
      expires_tick = game.tick + constants.retaliation_feedback_duration,
      entity = spawner,
      entity_unit_number = spawner.unit_number,
      message = message
    }
  end
end

---@param surface LuaSurface
---@param force LuaForce
---@param player_index integer?
---@param incident Incident
function module.notify(surface, force, player_index, incident)
  local players = connected_force_players(force)
  local direct_player = player_index and game.get_player(player_index) or nil
  local death_site_tag = nil

  if #players == 0 and direct_player then
    players[1] = direct_player
  end

  if incident.kind == "death" then
    death_site_tag = mark_death_site(surface, force, incident, direct_player or players[1])
  end

  for _, player in ipairs(players) do
    local message = incident.kind == "death"
      and {incident.message_key, incident.retaliation_level or incident.severity --[[@as number]]}
      or {incident.message_key}

    if incident.kind ~= "rough-handling" then
      player.print(message)
    end

    if death_site_tag then
      remember_death_site(player, surface, incident, death_site_tag)
    end

    if incident.revenge_source then
      alert_revenge_source(player, surface, incident, message)
    end
  end
end

---@return RetaliationFeedback[]
function module.storage_feedback()
  return get_squirrel_retaliation_feedback()
end

return module
