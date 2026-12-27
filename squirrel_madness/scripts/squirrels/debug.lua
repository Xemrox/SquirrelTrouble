local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local belt_ops = require("scripts.squirrels.belt")
local belt_theft = require("scripts.squirrels.belt_theft")
local item_choice = require("scripts.squirrels.item_choice")
local population = require("scripts.squirrels.population")
local position_ops = require("scripts.squirrels.position")
local record_ops = require("scripts.squirrels.record")
local stash_ops = require("scripts.squirrels.stash")
local storage_ops = require("scripts.squirrels.storage")
local render_ops = require("scripts.squirrels.render")
local target_ops = require("scripts.squirrels.target")
local targeting = require("scripts.squirrels.targeting")
local view = require("scripts.squirrels.view")
local state_ops = require("scripts.squirrels.state")

local M = {}

---@class SquirrelDebugTarget
---@field target_type SquirrelTargetType
---@field item_name string?
---@field count integer
---@field position MapPosition.struct

---@class SquirrelTargetReport
---@field state SquirrelState
---@field local_target SquirrelDebugTarget?
---@field local_intent SquirrelIntent?
---@field excursion_target SquirrelDebugTarget?
---@field excursion_intent SquirrelIntent?
---@field chosen_target SquirrelDebugTarget?

---@class SquirrelReportEntry
---@field squirrel_id integer
---@field entity_name string
---@field state SquirrelState
---@field mode SquirrelMode
---@field intent SquirrelIntent?
---@field region_x integer
---@field region_y integer
---@field carrying string? the name of the item
---@field stash_id integer?
---@field belt_riding boolean
---@field position MapPosition.struct
---@field home_position MapPosition.struct
---@field last_action_tick integer

---@class StashReportEntry
---@field stash_id integer
---@field region_x integer
---@field region_y integer
---@field position MapPosition.struct
---@field item_count integer

---@class SquirrelDebugReport
---@field squirrels SquirrelReportEntry[]
---@field stashes StashReportEntry[]
---@field tick integer

---@param squirrel_id integer
---@return SquirrelRecord?
local function get_squirrel_record(squirrel_id)
  return storage_ops.get_squirrel_store()[squirrel_id]
end

---@param target SquirrelTarget?
---@return SquirrelDebugTarget?
local function serialize_debug_target(target)
  if not target then
    return nil
  end

  return {
    target_type = target.target_type,
    item_name = target.item_name,
    count = target.count,
    position = position_ops.clone(target.position)
  }
end

---@param surface_index integer?
---@return integer
function M.debug_clear_surface(surface_index)
  local destroyed = 0

  for squirrel_id, record in pairs(storage_ops.get_squirrel_store()) do
    if not surface_index or record.surface_index == surface_index then
      local entity = target_ops.resolve_entity_reference(record.entity)

      if entity and entity.valid then
        render_ops.destroy_render(record)
        entity.destroy()
        destroyed = destroyed + 1
      end

      record_ops.remove_record(squirrel_id)
    end
  end

  return destroyed
end

---@param surface_index integer
---@param squirrel_id integer
---@param position MapPosition
---@param tick integer?
---@return SquirrelSnapshot?
function M.debug_force_belt_sit(surface_index, squirrel_id, position, tick)
  local surface = game.surfaces[surface_index]
  local record = get_squirrel_record(squirrel_id)
  local entity = record and target_ops.resolve_entity_reference(record.entity) or nil
  if not (surface and entity and entity.valid and record) then
    return nil
  end

  local belt = surface.find_entities_filtered({
    position = position,
    type = {"transport-belt", "underground-belt", "splitter"},
    limit = 1
  })[1]
  if not (belt and belt.valid) then
    return nil
  end

  local current_tick = tick or game.tick
  record.target = item_choice.choose_belt_item(belt, record.last_loot_name, true)
  if not record.target then
    return nil
  end

  record.intent = "inspect"
  entity.teleport(belt.position)
  entity = belt_theft.start_belt_block(record, entity, belt, current_tick) or target_ops.resolve_entity_reference(record.entity) or entity
  belt_ops.advance_belt_ride(record, entity, current_tick)

  return view.snapshot(squirrel_id)
end

---@param surface_index integer
---@param squirrel_id integer
---@param position MapPosition
---@param tick integer?
---@return SquirrelSnapshot?
function M.debug_force_single_belt_grab(surface_index, squirrel_id, position, tick)
  local surface = game.surfaces[surface_index]
  local record = get_squirrel_record(squirrel_id)
  local entity = record and target_ops.resolve_entity_reference(record.entity) or nil
  if not (surface and entity and entity.valid and record) then
    return nil
  end

  local belt = surface.find_entities_filtered({
    position = position,
    type = {"transport-belt", "underground-belt", "splitter"},
    limit = 1
  })[1]
  if not (belt and belt.valid) then
    return nil
  end

  local current_tick = tick or game.tick
  record.target = item_choice.choose_belt_item(belt, record.last_loot_name)
  if not record.target then
    return nil
  end

  entity.teleport(belt.position)
  entity = belt_theft.start_belt_block(record, entity, belt, current_tick) or target_ops.resolve_entity_reference(record.entity) or entity
  belt_ops.advance_belt_ride(record, entity, current_tick)
  belt_theft.perform_belt_theft(record, entity, current_tick)

  return view.snapshot(squirrel_id)
end

---@param squirrel_id integer
---@param tick integer?
---@return SquirrelTargetReport?
function M.debug_target_for_squirrel(squirrel_id, tick)
  local record = get_squirrel_record(squirrel_id)
  if not record then
    return nil
  end

  local current_tick = tick or game.tick
  local entity = target_ops.resolve_entity_reference(record.entity)
  if not (entity and entity.valid) then
    return nil
  end

  local state, report = state_ops.squirrel_state_for_region(record.surface_index, record.region_x, record.region_y, current_tick, true)
  local local_target, local_intent = targeting.find_local_target(record, state, report, current_tick, entity.position)
  local excursion_target, excursion_intent = targeting.find_excursion_target(record, state, report, current_tick, entity.position)
  local chosen_target = local_target or excursion_target

  return {
    state = state,
    local_target = serialize_debug_target(local_target),
    local_intent = local_intent,
    excursion_target = serialize_debug_target(excursion_target),
    excursion_intent = excursion_intent,
    chosen_target = serialize_debug_target(chosen_target)
  }
end

---@param surface_index integer?
---@param tick integer?
---@return SquirrelDebugReport
function M.debug_report(surface_index, tick)
  local report = {
    squirrels = {},
    stashes = {}
  }

  for squirrel_id, record in pairs(storage_ops.get_squirrel_store()) do
    if not surface_index or record.surface_index == surface_index then
      local entity = target_ops.resolve_entity_reference(record.entity)
      if entity and entity.valid then
        report.squirrels[#report.squirrels + 1] = {
          squirrel_id = squirrel_id,
          entity_name = entity.name,
          state = record.state,
          mode = record.mode,
          intent = record.intent,
          region_x = record.region_x,
          region_y = record.region_y,
          carrying = record.carrying and record.carrying.name or nil,
          stash_id = record.stash_id,
          belt_riding = record.belt_ride ~= nil,
          position = position_ops.clone(entity.position),
          home_position = position_ops.clone(record.home_position),
          last_action_tick = record.last_action_tick
        }
      end
    end
  end

  for current_surface_index, stashes in pairs(storage.squirrel_stashes or {}) do
    if not surface_index or current_surface_index == surface_index then
      for stash_id, stash in pairs(stashes) do
        local entity = target_ops.resolve_entity_reference(stash.entity)
        if entity and entity.valid then
          local inventory = entity.get_inventory(defines.inventory.chest)
          report.stashes[#report.stashes + 1] = {
            stash_id = stash_id,
            region_x = stash.region_x,
            region_y = stash.region_y,
            position = position_ops.clone(entity.position),
            item_count = stash_ops.inventory_total_count(inventory)
          }
        end
      end
    end
  end

  table.sort(report.squirrels, function(left, right)
    return left.squirrel_id < right.squirrel_id
  end)
  table.sort(report.stashes, function(left, right)
    return left.stash_id < right.stash_id
  end)

  report.tick = tick or game.tick
  return report
end

---@param surface_index integer
---@param position MapPosition
---@param tick integer?
---@return SquirrelState
function M.debug_state_for_position(surface_index, position, tick)
  local coord = regions.position_to_region_coord(position)
  local state = state_ops.squirrel_state_for_region(surface_index, coord.x, coord.y, tick or game.tick, true)
  return state
end

---@param item_name string
---@return number
function M.debug_item_desirability(item_name)
  return item_choice.item_desirability(item_name)
end

---@param surface_index integer
---@param position MapPosition
---@return integer
function M.debug_belt_block_count(surface_index, position)
  local surface = game.surfaces[surface_index]
  if not surface then
    return 0
  end

  local belt = surface.find_entities_filtered({
    position = position,
    type = {"transport-belt", "underground-belt", "splitter"},
    limit = 1
  })[1]
  if not (belt and belt.valid) then
    return 0
  end

  return storage_ops.get_belt_block_counts()[target_ops.target_key(belt)] or 0
end

---@param surface_index integer
---@param position MapPosition
---@param tick integer?
---@return integer?
function M.debug_spawn_squirrel(surface_index, position, tick)
  local surface = game.surfaces[surface_index]
  if not surface then
    return nil
  end

  local squirrel_force = record_ops.ensure_squirrel_force()
  local spawn_position = population.spawn_position_near_anchor(surface, position, 16, squirrel_force)
  if not spawn_position then
    return nil
  end

  local entity = surface.create_entity({
    name = constants.names.squirrel,
    position = spawn_position,
    force = squirrel_force,
    create_build_effect_smoke = false,
    spawn_decorations = false
  })

  if not (entity and entity.valid) then
    return nil
  end

  local coord = regions.position_to_region_coord(spawn_position)
  local record = record_ops.create_record(entity, spawn_position, coord.x, coord.y, tick or game.tick)
  return record and record.squirrel_id or nil
end

return M
