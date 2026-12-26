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

---@param source LuaEntity
---@param target LuaEntity
local function copy_wires(source, target)
  for connector_id, connector in pairs(source.get_wire_connectors(false)) do
    local target_connector = target.get_wire_connector(connector_id, true)
    for _, connection in ipairs(connector.connections) do
      target_connector.connect_to(connection.target, false, connection.origin)
    end
  end
end

-- Both feeders have the same number of slots, because the variants of a tier differ only in their look.
---@param source LuaEntity
---@param target LuaEntity
local function move_items(source, target)
  local source_inventory = inventory_ops.get_inventory(source)
  local target_inventory = inventory_ops.get_inventory(target)
  if not (source_inventory and target_inventory) then
    return
  end

  -- Swapping whole stacks keeps the damage of an item and the rounds left in a magazine.
  for index = 1, #source_inventory do
    target_inventory[index].swap_stack(source_inventory[index])
  end
end

---@param source LuaEntity
---@param target LuaEntity
local function copy_orders(source, target)
  local last_user = source.last_user
  if last_user then
    target.last_user = last_user
  end
  -- With the player, because undo could not cancel an order otherwise. This adds an entry to the undo list.
  if source.to_be_deconstructed() then
    target.order_deconstruction(source.force, last_user)
  end
  local upgrade, upgrade_quality = source.get_upgrade_target()
  if upgrade then
    -- The game upgrades a feeder only to another quality of the same variant.
    target.order_upgrade({
      target = {name = target.name, quality = upgrade_quality},
      force = source.force,
      player = last_user
    })
  end
end

-- The target of a request is read-only, so the new feeder gets a new request with the same items.
---@param source LuaEntity
---@param target LuaEntity
local function move_item_request(source, target)
  local request = source.item_request_proxy
  if not request then
    return
  end

  target.surface.create_entity({
    name = request.name,
    position = target.position,
    force = request.force,
    target = target,
    modules = request.insert_plan,
    removal_plan = request.removal_plan
  })
  -- Without this, the old request stays for some ticks.
  request.destroy()
end

---@param source LuaEntity
---@param target LuaEntity
local function move_open_windows(source, target)
  for _, player in pairs(game.connected_players) do
    if player.opened == source then
      player.opened = target
    end
  end
end

-- The new feeder exists before the old one is destroyed, so that everything can move over directly.
---@param entity LuaEntity
---@param target_name string
---@return LuaEntity?
-- PROTOTYPE #164: unused, kept to compare. Filling and emptying toggles a drawing instead.
---@diagnostic disable-next-line: unused
local function replace_variant(entity, target_name)
  local replacement = entity.surface.create_entity({
    name = target_name,
    position = entity.position,
    force = entity.force,
    direction = entity.direction,
    quality = entity.quality,
    -- A superforced blueprint puts a ghost on a feeder that robots still have to remove.
    preserve_ghosts_and_corpses = true,
    spill = false
  })
  if not (replacement and replacement.valid) then
    return nil
  end

  if entity.health and replacement.health then
    replacement.health = entity.health
  end

  move_items(entity, replacement)
  -- The settings are the slot limit and the circuit settings.
  replacement.copy_settings(entity)
  copy_wires(entity, replacement)
  copy_orders(entity, replacement)
  move_item_request(entity, replacement)
  move_open_windows(entity, replacement)

  if entity.unit_number then
    storage.feeders[entity.unit_number] = nil
  end
  entity.destroy()

  return replacement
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

  return upsert_record(entity, inventory_ops.get_nut_count(entity))
end

---@param entity LuaEntity|integer|nil
function feeders.unregister(entity)
  local unit_number = entity
  if type(entity) ~= "number" then
    unit_number = entity and entity.unit_number or nil
  end

  if unit_number then
    nut_overlay.remove(storage.feeders[unit_number])
    storage.feeders[unit_number] = nil
  end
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

  -- PROTOTYPE #164: the entity stays, only the drawing changes. An entity with the filled picture of today
  -- gets no drawing and also stays, so that both looks can stand next to each other.
  local stocked_after = inventory_ops.is_stocked(nut_count)
  local current = upsert_record(entity, nut_count)
  local changed_visual = current ~= nil
    and nut_overlay.sync(current, entity, inventory_ops.wants_full_variant(nut_count))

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
        storage.feeders[unit_number] = nil
      else
        if entity.unit_number and entity.unit_number ~= unit_number then
          storage.feeders[unit_number] = nil
          storage.feeders[entity.unit_number] = record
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
---@field item string?
---@field full_variant string?
---@field empty_variant string?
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

  local variant = constants.feeder_variant_by_name[entity.name]
  local nut_count = inventory_ops.get_nut_count(entity)
  local inventory = inventory_ops.get_inventory(entity)

  return {
    name = entity.name,
    item = variant and variant.item or nil,
    full_variant = variant and variant.full or nil,
    empty_variant = variant and variant.empty or nil,
    nut_count = nut_count,
    stocked = inventory_ops.is_stocked(nut_count),
    inventory_size = inventory and #inventory or 0
  }
end

return feeders
