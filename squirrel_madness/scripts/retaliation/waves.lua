-- The incidents that the biters remember, and the waves with which they take revenge.

local constants = require("scripts.constants")
local math2d = require("math2d")
local position_util = require("scripts.util.position")

local M = {}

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

---@return table<string, RetaliationState>
local function get_squirrel_retaliation()
  storage.squirrel_retaliation = storage.squirrel_retaliation or {}
  return storage.squirrel_retaliation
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
function M.state(surface_index, player_index)
  local state = get_state(surface_index, player_index)
  prune_state(state, game.tick)
  return state
end

---@param incident Incident
---@return {retaliation_level: number, revenge_source: RevengeSource?}
function M.escalate(incident)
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
function M.process_waves(tick)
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

return M
