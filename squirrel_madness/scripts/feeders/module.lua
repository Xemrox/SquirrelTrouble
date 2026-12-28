local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local inventory_ops = require("scripts.feeders.inventory")
local coverage = require("scripts.feeders.coverage")
local nut_overlay = require("scripts.feeders.nut_overlay")

local feeders = {}

feeders.region_credit = coverage.region_credit
feeders.find_protecting_feeder = coverage.find_protecting_feeder
feeders.protection_radius = coverage.protection_radius

---@param position MapPosition
---@return MapPosition.struct
local function clone_position(position)
  return {x = position.x, y = position.y} --[[@as MapPosition.struct]]
end

---@param surface LuaSurface
---@param position MapPosition
---@return LuaEntity?
local function find_feeder_at(surface, position)
  return surface.find_entities_filtered({
    area = {
      {position.x - 0.2, position.y - 0.2},
      {position.x + 0.2, position.y + 0.2}
    },
    name = constants.feeder_entity_names,
    limit = 1
  })[1]
end

---@class FeederRecord
---@field surface_index integer
---@field position MapPosition.struct
---@field nut_count integer
---@field stocked boolean
---@field nuts_drawing LuaRenderObject?

---@param entity LuaEntity?
---@param nut_count integer
---@return FeederRecord?
local function upsert_record(entity, nut_count)
  if not (entity and entity.valid and entity.unit_number) then
    return nil
  end

  local previous = storage.feeders[entity.unit_number]
  storage.feeders[entity.unit_number] = {
    surface_index = entity.surface.index,
    position = clone_position(entity.position),
    nut_count = nut_count,
    stocked = inventory_ops.is_stocked(nut_count),
    nuts_drawing = previous and previous.nuts_drawing
  }

  return storage.feeders[entity.unit_number]
end

---@param entity LuaEntity?
---@return boolean?
---@return_cast entity LuaEntity
function feeders.is_feeder_entity(entity)
  return entity and entity.valid and inventory_ops.is_feeder_name(entity.name)
end

---@param entity LuaEntity?
---@return FeederRecord?
function feeders.register(entity)
  if not feeders.is_feeder_entity(entity) then
    return nil
  end

  regions.mark_dirty(entity.surface.index, entity.position)
  return upsert_record(entity, inventory_ops.get_nut_count(entity))
end

---@param entity LuaEntity|integer|nil
function feeders.unregister(entity)
  local unit_number = entity
  if type(entity) ~= "number" then
    unit_number = entity and entity.unit_number or nil
  end

  local record = unit_number and storage.feeders[unit_number]
  if record then
    nut_overlay.remove(record)
    storage.feeders[unit_number] = nil
    regions.mark_dirty(record.surface_index, record.position)
  end
end

---@param entity LuaEntity a feeder
---@return integer
function feeders.nut_count(entity)
  return inventory_ops.get_nut_count(entity)
end

-- A squirrel eats one nut.
---@param entity LuaEntity a feeder
---@return boolean taken false when the feeder has no nut
function feeders.take_nut(entity)
  if inventory_ops.get_nut_count(entity) <= 0 then
    return false
  end

  inventory_ops.get_inventory(entity).remove({name = constants.names.nut, count = 1})
  regions.mark_dirty(entity.surface.index, entity.position)
  return true
end

---@param surface_index integer?
function feeders.rebuild_tracking(surface_index)
  if surface_index then
    for unit_number, record in pairs(storage.feeders or {}) do
      if record.surface_index == surface_index then
        nut_overlay.remove(record)
        storage.feeders[unit_number] = nil
      end
    end

    local surface = game.surfaces[surface_index]
    if not surface then
      return
    end

    for _, entity in ipairs(surface.find_entities_filtered({name = constants.feeder_entity_names})) do
      feeders.register(entity)
    end

    return
  end

  for _, record in pairs(storage.feeders or {}) do
    nut_overlay.remove(record)
  end
  storage.feeders = {}

  for _, surface in pairs(game.surfaces) do
    for _, entity in ipairs(surface.find_entities_filtered({name = constants.feeder_entity_names})) do
      feeders.register(entity)
    end
  end
end

---@param entity LuaEntity?
---@return LuaEntity? entity
---@return boolean changed_visual
---@return boolean changed_stocked
function feeders.sync_entity(entity)
  if not feeders.is_feeder_entity(entity) then
    return nil, false, false
  end

  local record = entity.unit_number and storage.feeders[entity.unit_number] or nil ---@type FeederRecord?
  local nut_count = inventory_ops.get_nut_count(entity)
  local stocked_before = inventory_ops.is_stocked(nut_count)
  if record then
    stocked_before = record.stocked
  end

  local stocked_after = inventory_ops.is_stocked(nut_count)
  local current = upsert_record(entity, nut_count)
  local changed_visual = current ~= nil
    and nut_overlay.sync(current, entity, inventory_ops.shows_nuts(nut_count))

  if stocked_before ~= stocked_after then
    regions.mark_dirty(entity.surface.index, entity.position)
  end

  return entity, changed_visual, stocked_before ~= stocked_after
end

---@param surface_index integer?
---@return integer
function feeders.sync_registered(surface_index)
  local unit_numbers = {}
  local changed = 0

  for unit_number in pairs(storage.feeders or {}) do
    unit_numbers[#unit_numbers + 1] = unit_number
  end

  for _, unit_number in ipairs(unit_numbers) do
    local record = storage.feeders[unit_number]
    if record and (not surface_index or record.surface_index == surface_index) then
      local surface = game.surfaces[record.surface_index]
      local entity = surface and find_feeder_at(surface, record.position) or nil

      if not (entity and entity.valid) then
        feeders.unregister(unit_number)
      else
        if entity.unit_number and entity.unit_number ~= unit_number then
          -- Another feeder stands there now. The old one can still exist elsewhere, with the drawing.
          feeders.unregister(unit_number)
          storage.feeders[entity.unit_number] = storage.feeders[entity.unit_number] or record
        end

        local _, changed_visual = feeders.sync_entity(entity)
        if changed_visual then
          changed = changed + 1
        end
      end
    end
  end

  return changed
end

---@class FeederDebugState
---@field name string
---@field nut_count integer
---@field stocked boolean
---@field inventory_size integer

---@param surface_index integer
---@param position MapPosition
---@return FeederDebugState?
function feeders.debug_state(surface_index, position)
  local surface = game.surfaces[surface_index]
  if not surface then
    return nil
  end

  local entity = find_feeder_at(surface, position)
  if not (entity and entity.valid) then
    return nil
  end

  local nut_count = inventory_ops.get_nut_count(entity)
  local inventory = inventory_ops.get_inventory(entity)

  return {
    name = entity.name,
    nut_count = nut_count,
    stocked = inventory_ops.is_stocked(nut_count),
    inventory_size = inventory and #inventory or 0
  }
end

return feeders
