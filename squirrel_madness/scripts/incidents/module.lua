local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local relocation = require("scripts.relocation")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")
local retaliation = require("scripts.retaliation.module")
local position_util = require("scripts.util.position")
local technologies = require("scripts.util.technologies")

local module = {}

---@alias IncidentKind "death"|"rough-handling"|"relocation"

---@class Incident
---@field incident_id integer
---@field surface_index integer
---@field player_index integer
---@field kind IncidentKind
---@field tick integer
---@field region_x integer
---@field region_y integer
---@field position MapPosition.struct
---@field marker_position MapPosition.struct
---@field message_key string
---@field severity number? nil for a relocation
---@field retaliation_level number? only of a death
---@field revenge_source RevengeSource? only of a death
---@field destination_region_x integer?
---@field destination_region_y integer?
---@field destination_position MapPosition.struct?
---@field destination_forest_health number?
---@field destination_squirrel_trust number?
---@field destination_habitat_pressure number?
---@field destination_tree_mass number?
---@field destination_score number?

---@return table<integer, Incident>
local function get_squirrel_incidents()
  storage.squirrel_incidents = storage.squirrel_incidents or {}
  return storage.squirrel_incidents
end

---@return integer
local function next_squirrel_incident_id()
  storage.next_squirrel_incident_id = storage.next_squirrel_incident_id or 1
  local incident_id = storage.next_squirrel_incident_id
  storage.next_squirrel_incident_id = incident_id + 1
  return incident_id
end

---@param kind IncidentKind
---@param surface LuaSurface
---@param position MapPosition
---@param player LuaPlayer
---@param tick integer
---@param values Partial<Incident> the message key, and what only this kind has
---@return Incident
local function record(kind, surface, position, player, tick, values)
  local incident_id = next_squirrel_incident_id()
  local coord = regions.position_to_region_coord(position)
  local incident = {
    incident_id = incident_id,
    surface_index = surface.index,
    player_index = player.index,
    kind = kind,
    tick = tick,
    region_x = coord.x,
    region_y = coord.y,
    position = position_util.clone(position),
    marker_position = position_util.clone(position)
  }
  for name, value in pairs(values --[[@as table<string, any>]]) do
    incident[name] = value
  end
  ---@cast incident Incident

  get_squirrel_incidents()[incident_id] = incident
  return incident
end

-- Returns true when player_index handled entity roughly inside the cooldown
-- window. Otherwise starts a new window and returns false.
---@param entity LuaEntity
---@param player_index integer
---@param tick integer
---@return boolean
local function rough_handling_on_cooldown(entity, player_index, tick)
  local squirrel_damage_attribution = storage.squirrel_damage_attribution
  local cooldown_key = entity.unit_number .. ":" .. player_index
  local last_tick = squirrel_damage_attribution[cooldown_key] or 0
  if tick < (last_tick + constants.squirrel_damage_attribution_cooldown) then
    return true
  end

  squirrel_damage_attribution[cooldown_key] = tick
  return false
end

-- For the debug commands and tests: the incidents of one surface or of all, the oldest first.
---@param surface_index integer?
---@return Incident[]
function module.list(surface_index)
  local incidents = {}
  for _, incident in pairs(get_squirrel_incidents()) do
    if not surface_index or incident.surface_index == surface_index then
      incidents[#incidents + 1] = incident
    end
  end

  table.sort(incidents, function(left, right)
    return left.incident_id < right.incident_id
  end)

  return incidents
end

-- Only the debug commands read old incidents. The retaliation keeps its own list.
---@param tick integer
function module.forget_expired_incidents(tick)
  local squirrel_incidents = get_squirrel_incidents()
  for incident_id, incident in pairs(squirrel_incidents) do
    if incident.tick < tick - constants.retaliation_window then
      squirrel_incidents[incident_id] = nil
    end
  end
end

-- Removes the cooldown windows that are over.
---@param tick integer
function module.forget_expired_rough_handling(tick)
  local squirrel_damage_attribution = storage.squirrel_damage_attribution
  for cooldown_key, last_tick in pairs(squirrel_damage_attribution) do
    if tick >= last_tick + constants.squirrel_damage_attribution_cooldown then
      squirrel_damage_attribution[cooldown_key] = nil
    end
  end
end

-- A kill at position. The region remembers it even without a player, but only a kill by a player is an incident
-- and calls for revenge.
---@param surface LuaSurface
---@param position MapPosition
---@param player LuaPlayer?
---@param tick integer
---@return Incident?
function module.report_death(surface, position, player, tick)
  regions.note_squirrel_death(surface.index, position, 1, tick)
  if not (player and player.valid) then
    return nil
  end

  local incident = record("death", surface, position, player, tick, {
    message_key = "message.squirrel-madness-squirrel-killed-warning",
    severity = constants.retaliation_death_severity
  })
  local escalation = retaliation.escalate(incident)
  incident.retaliation_level = escalation.retaliation_level
  incident.revenge_source = escalation.revenge_source
  incident.marker_position = incident.revenge_source and incident.revenge_source.position or incident.marker_position

  retaliation.notify(surface, player.force --[[@as LuaForce]], player.index, incident)
  return incident
end

-- The squirrel reacts to the hurt, and the incident is where it is after that. Returns nil when the player hurt the
-- same squirrel shortly before.
---@param squirrel LuaEntity?
---@param player LuaPlayer
---@param tick integer
---@return Incident?
function module.report_rough_handling(squirrel, player, tick)
  if not squirrels.is_squirrel_entity(squirrel) or rough_handling_on_cooldown(squirrel, player.index, tick) then
    return nil
  end

  regions.note_rough_handling(squirrel.surface.index, squirrel.position, 1, tick)
  local active_entity = squirrels.on_hurt(squirrel, tick, player)
  selection.squirrel.clear_player(player)

  local surface = active_entity.surface
  local incident = record("rough-handling", surface, active_entity.position, player, tick, {
    message_key = "message.squirrel-madness-squirrel-harmed-warning",
    severity = constants.retaliation_step_severity
  })
  retaliation.notify(surface, player.force --[[@as LuaForce]], player.index, incident)
  return incident
end

-- Moves the squirrel to the best destination region and tells the player the result. The regions of the origin and of
-- the destination remember it. Returns nil when nothing moved: without the player or the squirrel, or when no region
-- takes the squirrel.
---@param squirrel_id integer?
---@param player LuaPlayer?
---@param tick integer
---@return Incident?
function module.relocate(squirrel_id, player, tick)
  local squirrel = squirrels.entity_for_squirrel_id(squirrel_id)
  if not (squirrel and player and player.valid) then
    return nil
  end
  ---@cast squirrel_id -?

  local surface = squirrel.surface
  local origin = position_util.clone(squirrel.position)
  local destination, candidates = relocation.find_destination(surface, origin, tick)
  local result = destination
    and squirrels.relocate_squirrel(squirrel_id, destination.region_x, destination.region_y, tick)
  if not (destination and result) then
    player.print({"message.squirrel-madness-relocation-no-destination"})
    return nil
  end

  regions.note_successful_relocation(surface.index, origin, 1, tick, result.position)

  local incident = record("relocation", surface, origin, player, tick, {
    message_key = "message.squirrel-madness-relocation-success",
    destination_region_x = destination.region_x,
    destination_region_y = destination.region_y,
    destination_position = position_util.clone(result.position),
    destination_forest_health = destination.forest_health,
    destination_squirrel_trust = destination.squirrel_trust,
    destination_habitat_pressure = destination.habitat_pressure,
    destination_tree_mass = destination.tree_mass,
    destination_score = destination.score
  })

  retaliation.notify_relocation(player, squirrel_id, incident)
  player.print({
    incident.message_key,
    destination.region_x,
    destination.region_y
  })
  player.print({
    "message.squirrel-madness-relocation-success-detail",
    destination.forest_health,
    destination.squirrel_trust,
    destination.habitat_pressure,
    destination.tree_mass,
    #candidates
  })

  return incident
end

---@param player LuaPlayer
---@param tick integer
---@return Incident?
function module.relocate_selected_squirrel(player, tick)
  if not technologies.force_has_technology(player.force --[[@as LuaForce]], constants.technologies.wildlife_relocation) then
    player.print({"message.squirrel-madness-relocation-required"})
    return nil
  end

  local squirrel_id = squirrels.squirrel_id_for_entity(selection.squirrel.current(player))
  if not squirrels.entity_for_squirrel_id(squirrel_id) then
    player.print({"message.squirrel-madness-relocation-no-selection"})
    return nil
  end

  return module.relocate(squirrel_id, player, tick)
end

return module
