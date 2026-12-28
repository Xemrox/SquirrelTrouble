local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local world = require("scripts.habitat.world")
local position_util = require("scripts.util.position")

local M = {}

-- A sapling or a harvested nut tree that becomes a nut tree.
---@class TrackedTree
---@field surface_index integer
---@field position MapPosition.struct
---@field mature_tick integer

---@class PendingReplacement
---@field surface_index integer
---@field position MapPosition.struct
---@field name string
---@field due_tick integer

---@param entries table<integer, TrackedTree>
---@param surface_index integer
---@param position MapPosition
local function remove_tracked_entries(entries, surface_index, position)
  for entry_id, entry in pairs(entries) do
    if entry.surface_index == surface_index and world.positions_equal(entry.position, position) then
      entries[entry_id] = nil
    end
  end
end

-- Another mod can move a group of trees one after the other. Then two trees share a place for a moment, and both
-- entries are still needed.
---@param entries table<integer, TrackedTree>
---@param entity LuaEntity a tree that gets a new entry
local function remove_replaced_entries(entries, entity)
  for _, other in ipairs(entity.surface.find_entities_filtered({position = entity.position, name = entity.name})) do
    if other ~= entity and world.positions_equal(other.position, entity.position) then
      return
    end
  end

  remove_tracked_entries(entries, entity.surface.index, entity.position)
end

-- When two trees share the place, this is the entry of the one that stood there first.
---@param entries table<integer, TrackedTree>
---@param surface_index integer
---@param position MapPosition
---@return integer?
local function find_entry_id(entries, surface_index, position)
  local first_id
  for entry_id, entry in pairs(entries) do
    if entry.surface_index == surface_index and world.positions_equal(entry.position, position)
      and (not first_id or entry_id < first_id)
    then
      first_id = entry_id
    end
  end

  return first_id
end

---@param entries table<integer, TrackedTree>
---@param surface_index integer
---@param position MapPosition
local function remove_first_entry(entries, surface_index, position)
  local entry_id = find_entry_id(entries, surface_index, position)
  if entry_id then
    entries[entry_id] = nil
  end
end

---@param entries table<integer, TrackedTree>
---@param next_id_key "next_sapling_id"|"next_harvested_nut_tree_id"
---@param surface_index integer
---@param position MapPosition
---@param mature_tick integer
---@return TrackedTree
local function register_tracked_entry(entries, next_id_key, surface_index, position, mature_tick)
  local entry_id = storage[next_id_key]
  storage[next_id_key] = entry_id + 1
  entries[entry_id] = {
    surface_index = surface_index,
    position = position_util.clone(position),
    mature_tick = mature_tick
  }
  return entries[entry_id]
end

---@param entries table<integer, TrackedTree>
---@param current_tick integer
---@param surface_index integer?
---@param current_name string
---@param next_name string
---@return integer
local function mature_tracked_entries(entries, current_tick, surface_index, current_name, next_name)
  local matured = 0

  for entry_id, entry in pairs(entries) do
    if entry.mature_tick <= current_tick and (not surface_index or entry.surface_index == surface_index) then
      local surface = game.surfaces[entry.surface_index]
      if surface then
        local entity = world.find_named_entity(surface, current_name, entry.position)
        if entity and entity.valid then
          local position = position_util.clone(entity.position)
          entity.destroy()

          local replacement = world.create_neutral_entity(surface, next_name, position, false)
          if replacement and replacement.valid then
            matured = matured + 1
            regions.mark_dirty(surface.index, position)
          end
        end
      end

      entries[entry_id] = nil
    end
  end

  return matured
end

---@param surface_index integer
---@param position MapPosition
---@param name string
---@param due_tick integer
local function schedule_entity_replacement(surface_index, position, name, due_tick)
  storage.pending_entity_replacements[#storage.pending_entity_replacements + 1] = {
    surface_index = surface_index,
    position = position_util.clone(position),
    name = name,
    due_tick = due_tick
  }
end

---@param current_tick integer
---@param surface_index integer?
---@return integer
function M.resolve_pending_replacements(current_tick, surface_index)
  local replacements = storage.pending_entity_replacements
  if #replacements == 0 then
    return 0
  end

  local write_index = 1
  local created = 0

  for read_index = 1, #replacements do
    local replacement = replacements[read_index]
    if replacement.due_tick <= current_tick and (not surface_index or replacement.surface_index == surface_index) then
      local surface = game.surfaces[replacement.surface_index]
      if surface then
        local entity = world.create_neutral_entity(surface, replacement.name, replacement.position, false)
        if entity and entity.valid then
          created = created + 1
          regions.mark_dirty(surface.index, replacement.position)

          if replacement.name == constants.names.nut_tree_harvested then
            M.register_harvested_nut_tree(entity, current_tick)
          end
        else
          replacements[write_index] = replacement
          write_index = write_index + 1
        end
      end
    else
      replacements[write_index] = replacement
      write_index = write_index + 1
    end
  end

  for index = write_index, #replacements do
    replacements[index] = nil
  end

  return created
end

---@param entity LuaEntity?
---@param tick integer?
---@return TrackedTree?
function M.register_sapling(entity, tick)
  if not (entity and entity.valid and entity.name == constants.names.nut_sapling and world.is_supported_surface(entity.surface)) then
    return nil
  end

  remove_replaced_entries(storage.saplings, entity)
  local sapling = register_tracked_entry(
    storage.saplings,
    "next_sapling_id",
    entity.surface.index,
    entity.position,
    (tick or game.tick) + constants.nut_sapling_growth_time
  )
  regions.mark_dirty(entity.surface.index, entity.position)

  return sapling
end

---@param surface_index integer
---@param position MapPosition
function M.unregister_sapling(surface_index, position)
  remove_first_entry(storage.saplings, surface_index, position)
  regions.mark_dirty(surface_index, position)
end

---@param current_tick integer
---@param surface_index integer?
---@return integer
function M.mature_ready_saplings(current_tick, surface_index)
  return mature_tracked_entries(
    storage.saplings,
    current_tick,
    surface_index,
    constants.names.nut_sapling,
    constants.names.nut_tree
  )
end

---@param current_tick integer
---@param surface_index integer?
---@return integer
function M.force_mature_all_saplings(current_tick, surface_index)
  for _, sapling in pairs(storage.saplings) do
    if not surface_index or sapling.surface_index == surface_index then
      sapling.mature_tick = current_tick
    end
  end

  return M.mature_ready_saplings(current_tick, surface_index)
end

---@param entity LuaEntity?
---@param tick integer?
---@return TrackedTree?
function M.register_harvested_nut_tree(entity, tick)
  if not (entity and entity.valid and entity.name == constants.names.nut_tree_harvested and world.is_supported_surface(entity.surface)) then
    return nil
  end

  remove_replaced_entries(storage.harvested_nut_trees, entity)
  return register_tracked_entry(
    storage.harvested_nut_trees,
    "next_harvested_nut_tree_id",
    entity.surface.index,
    entity.position,
    (tick or game.tick) + constants.nut_tree_harvest_regrowth_time
  )
end

---@param surface_index integer
---@param position MapPosition
function M.unregister_harvested_nut_tree(surface_index, position)
  remove_first_entry(storage.harvested_nut_trees, surface_index, position)
end

---@param current_tick integer
---@param surface_index integer?
---@return integer
function M.recover_ready_harvested_nut_trees(current_tick, surface_index)
  return mature_tracked_entries(
    storage.harvested_nut_trees,
    current_tick,
    surface_index,
    constants.names.nut_tree_harvested,
    constants.names.nut_tree
  )
end

---@param current_tick integer
---@param surface_index integer?
---@return integer
function M.force_recover_all_harvested_nut_trees(current_tick, surface_index)
  for _, harvested_tree in pairs(storage.harvested_nut_trees) do
    if not surface_index or harvested_tree.surface_index == surface_index then
      harvested_tree.mature_tick = current_tick
    end
  end

  return M.recover_ready_harvested_nut_trees(current_tick, surface_index)
end

---@param entity LuaEntity?
---@return boolean?
---@return_cast entity LuaEntity
function M.is_tracked_tree(entity)
  return entity and entity.valid
    and (entity.name == constants.names.nut_sapling or entity.name == constants.names.nut_tree_harvested)
end

---@param name string
---@return table<integer, TrackedTree>
local function entries_for(name)
  if name == constants.names.nut_sapling then
    return storage.saplings
  end

  return storage.harvested_nut_trees
end

-- Without known growth, the tree starts from the beginning.
---@param entity LuaEntity
---@param tick integer
---@param known TrackedTree?
local function register_with_growth(entity, tick, known)
  local register = entity.name == constants.names.nut_sapling and M.register_sapling or M.register_harvested_nut_tree
  local entry = register(entity, tick)
  if entry and known then
    entry.mature_tick = known.mature_tick
  end
  regions.mark_dirty(entity.surface.index, entity.position)
end

-- For a sapling or harvested nut tree that another mod cloned. It keeps the growth of its source.
---@param source LuaEntity can be invalid
---@param clone LuaEntity
---@param tick integer
function M.register_cloned_tree(source, clone, tick)
  local entries = entries_for(clone.name)
  local source_id = source.valid and find_entry_id(entries, source.surface.index, source.position)
  register_with_growth(clone, tick, source_id and entries[source_id] or nil)
end

-- For a sapling or harvested nut tree that another mod moved. It keeps its growth.
---@param entity LuaEntity
---@param old_surface_index integer
---@param old_position MapPosition
---@param tick integer
function M.move_tracked_tree(entity, old_surface_index, old_position, tick)
  local entries = entries_for(entity.name)
  local old_id = find_entry_id(entries, old_surface_index, old_position)
  local known = old_id and entries[old_id] or nil
  if old_id then
    entries[old_id] = nil
  end
  register_with_growth(entity, tick, known)
end

---@param entity LuaEntity?
---@param tick integer?
---@return boolean
function M.harvest_nut_tree(entity, tick)
  if not (entity and entity.valid and entity.name == constants.names.nut_tree and world.is_supported_surface(entity.surface)) then
    return false
  end

  schedule_entity_replacement(
    entity.surface.index,
    entity.position,
    constants.names.nut_tree_harvested,
    (tick or game.tick) + 1
  )
  regions.mark_dirty(entity.surface.index, entity.position)

  return true
end

return M
