-- What the players see of an incident: messages, pins on the map, and alerts. Pins and alerts go away after a while.

local constants = require("scripts.constants")
local squirrels = require("scripts.squirrels.module")
local position_util = require("scripts.util.position")

local DEATH_SITE_TEXT = "Squirrel death site"
-- The game removes an alert only when it gets the same icon and message again.
local ALERT_ICON = {type = "item", name = constants.names.nut}

local M = {}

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

---@return RetaliationFeedback[]
local function get_squirrel_retaliation_feedback()
  storage.squirrel_retaliation_feedback = storage.squirrel_retaliation_feedback or {}
  return storage.squirrel_retaliation_feedback
end

-- The caller adds what the removal of this kind of feedback needs.
---@param kind "death-site-pin"|"relocation-destination-pin"|"revenge-source-alert"
---@param player LuaPlayer
---@param incident Incident
---@return RetaliationFeedback
local function remember(kind, player, incident)
  local entry = {
    kind = kind,
    player_index = player.index,
    incident_id = incident.incident_id,
    expires_tick = game.tick + constants.retaliation_feedback_duration
  }
  local feedback = get_squirrel_retaliation_feedback()
  feedback[#feedback + 1] = entry
  return entry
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
---@return boolean
local function destroy_own_tag(entry)
  local tag = entry.tag
  if tag and tag.valid then
    tag.destroy()
    return true
  end

  return false
end

-- How each kind goes away again.
---@type table<string, fun(entry: RetaliationFeedback, player: LuaPlayer)>
local REMOVE = {
  -- A relocation pin is a LuaPin, not a chart tag: a chart-tag search can only hit the player's own markers.
  ["relocation-destination-pin"] = destroy_own_tag,

  ["death-site-pin"] = function(entry, player)
    local surface = entry.surface_index and game.surfaces[entry.surface_index] or nil
    if destroy_own_tag(entry) or not surface then
      return
    end

    local tags = player.force.find_chart_tags(surface)
    if not destroy_tag_by_number(tags, entry.tag_number) and entry.position then
      destroy_tags_by_place(tags, entry.position, entry.text)
    end
  end,

  ["revenge-source-alert"] = function(entry, player)
    if entry.entity and entry.entity.valid then
      player.remove_alert({
        entity = entry.entity,
        icon = ALERT_ICON,
        message = entry.message
      })
    end
  end
}

---@param tick integer
---@return integer
function M.process_feedback_expiry(tick)
  local feedback = get_squirrel_retaliation_feedback()
  local write_index = 1

  for read_index = 1, #feedback do
    local entry = feedback[read_index]
    if tick >= entry.expires_tick then
      local player = game.get_player(entry.player_index)
      if player and player.valid then
        REMOVE[entry.kind](entry, player)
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
function M.notify_relocation(player, squirrel_id, incident)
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
    local entry = remember("relocation-destination-pin", player, incident)
    entry.surface_index = incident.surface_index
    entry.tag = tag
    entry.position = position_util.clone(incident.destination_position)
    entry.entity_unit_number = squirrel_entity and squirrel_entity.valid and squirrel_entity.unit_number or nil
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
    text = DEATH_SITE_TEXT,
    last_user = author
  })
end

---@param player LuaPlayer
---@param surface LuaSurface
---@param incident Incident
---@param tag LuaCustomChartTag
local function remember_death_site(player, surface, incident, tag)
  local entry = remember("death-site-pin", player, incident)
  entry.surface_index = surface.index
  entry.tag = tag
  entry.tag_number = tag.valid and tag.tag_number or nil
  entry.position = position_util.clone(incident.position)
  entry.text = DEATH_SITE_TEXT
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
      ALERT_ICON,
      message,
      true
    )

    local entry = remember("revenge-source-alert", player, incident)
    entry.entity = spawner
    entry.entity_unit_number = spawner.unit_number
    entry.message = message
  end
end

---@param surface LuaSurface
---@param force LuaForce
---@param player_index integer?
---@param incident Incident
function M.notify(surface, force, player_index, incident)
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
function M.storage_feedback()
  return get_squirrel_retaliation_feedback()
end

return M
