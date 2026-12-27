local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local decisions = require("scripts.squirrels.decisions")
local flee = require("scripts.squirrels.flee")
local position_ops = require("scripts.squirrels.position")
local storage_ops = require("scripts.squirrels.storage")
local carrying_ops = require("scripts.squirrels.carrying")
local stash_ops = require("scripts.squirrels.stash")
local belt_ops = require("scripts.squirrels.belt")
local debug_ops = require("scripts.squirrels.debug")
local view_ops = require("scripts.squirrels.view")
local population_ops = require("scripts.squirrels.population")
local target_ops = require("scripts.squirrels.target")
local state_ops = require("scripts.squirrels.state")
local modes = require("scripts.squirrels.modes")
local cooldowns = require("scripts.squirrels.cooldowns")
local movement_ops = require("scripts.squirrels.movement")
local record_ops = require("scripts.squirrels.record")
local variant_ops = require("scripts.squirrels.variant")

local squirrels = {}
local HURT_SOUND = "squirrel-madness-angry-squeak"

squirrels.is_squirrel_entity = record_ops.is_squirrel_entity

squirrels.squirrel_id_for_entity = record_ops.id_for_entity

squirrels.cleanup_empty_stashes = stash_ops.cleanup_empty_stashes

squirrels.forget_expired_targets = cooldowns.forget_expired_targets

squirrels.forget_unused_belt_blocks = belt_ops.forget_unused_belt_blocks

squirrels.normalize_entity_variants = variant_ops.normalize_entity_variants

function squirrels.rebuild_indexes()
  record_ops.index_all_records()
  stash_ops.index_all_stashes()
  stash_ops.recount_stash_targets()
end

squirrels.ensure_population_in_region = population_ops.ensure_population_in_region
squirrels.seed_chunk_population = population_ops.seed_chunk_population

---@param tick integer
local function remove_vanished_squirrels(tick)
  storage.squirrel_last_cleanup_tick = storage.squirrel_last_cleanup_tick or 0
  if tick < (storage.squirrel_last_cleanup_tick + constants.squirrel_cleanup_interval) then
    return
  end

  storage.squirrel_last_cleanup_tick = tick

  for squirrel_id, record in pairs(storage_ops.get_squirrel_store()) do
    local entity = target_ops.resolve_entity_reference(record.entity)
    if not (entity and entity.valid) then
      -- The entity vanished without a removal event. LuaEntity.destroy() does not raise one unless the
      -- caller passes raise_destroy, so a console command, another mod, or a deleted chunk can strand a
      -- record here with loot still on it. Stolen goods must be recoverable. They are lost only
      -- when the ground at the home was deleted and no other ground is near.
      local surface = game.surfaces[record.surface_index]
      if surface and surface.valid then
        carrying_ops.spill(record, surface, record.home_position)
      end

      record_ops.remove_record(squirrel_id)
    end
  end
end

-- For surfaces that are gone: the loot goes with them.
---@param is_gone fun(surface_index: integer): boolean
function squirrels.remove_records_by_surface(is_gone)
  for squirrel_id, record in pairs(storage_ops.get_squirrel_store()) do
    if is_gone(record.surface_index) then
      record_ops.remove_record(squirrel_id)
    end
  end
end

---@param update fun(record: SquirrelRecord, entity: LuaEntity, tick: integer)
---@param tick integer
local function update_each_squirrel(update, tick)
  for _, record in pairs(storage_ops.get_squirrel_store()) do
    local entity = target_ops.resolve_entity_reference(record.entity)
    if entity then
      update(record, entity, tick)
    end
  end
end

---@param tick integer
local function update_regions(tick)
  local active_coords = population_ops.active_region_coords()
  local active_lookup = {}

  for _, coord in ipairs(active_coords) do
    active_lookup[storage_ops.active_region_key(coord.surface_index, coord.region_x, coord.region_y)] = true
  end

  population_ops.remove_distant_squirrels(active_lookup)

  for _, coord in ipairs(active_coords) do
    local surface = game.surfaces[coord.surface_index]
    if surface then
      squirrels.ensure_population_in_region(surface, coord.region_x, coord.region_y, tick)
    end
  end

  squirrels.cleanup_empty_stashes()
end

-- A fleeing squirrel moves on in every tick, and before the regions change. The other squirrels wait
-- for the update interval, and a squirrel whose fear has just ended can be updated again in the same tick.
---@param tick integer
function squirrels.on_tick(tick)
  belt_ops.advance_active_belt_riders(tick)
  remove_vanished_squirrels(tick)
  update_each_squirrel(decisions.update_fleeing_squirrel, tick)

  if tick % constants.squirrel_update_interval == 0 then
    update_regions(tick)
    update_each_squirrel(decisions.update_squirrel, tick)
  end
end

---@param entity LuaEntity?
---@param tick integer?
function squirrels.on_squirrel_removed(entity, tick)
  if not record_ops.is_squirrel_entity(entity) then
    return
  end

  local squirrel_id = entity.unit_number and storage_ops.get_entity_squirrel_index()[entity.unit_number] or nil
  local record = squirrel_id and storage_ops.get_squirrel_store()[squirrel_id] or nil

  if record then
    carrying_ops.spill(record, entity.surface, entity.position)
  end

  local coord = regions.position_to_region_coord(entity.position)
  state_ops.get_region_activity(entity.surface.index, coord.x, coord.y).grief_until_tick =
    (tick or game.tick) + constants.squirrel_grief_duration
  if squirrel_id then
    record_ops.remove_record(squirrel_id)
  end
end

---@param entity LuaEntity
---@param tick integer?
---@param player LuaPlayer
---@return LuaEntity?
local function flee_from_player(entity, tick, player)
  local squirrel_id = entity.unit_number and storage_ops.get_entity_squirrel_index()[entity.unit_number] or nil
  local record = squirrel_id and storage_ops.get_squirrel_store()[squirrel_id] or nil
  if not record then
    return nil
  end

  local current_tick = tick or game.tick
  local fear_until_tick = flee.set_squirrel_fear(record, player, current_tick)
  local fear_position = flee.current_fear_position(record, current_tick)

  if fear_until_tick and fear_position then
    flee.start_flee(record, entity, current_tick, fear_position)
  elseif record.carrying then
    modes.start_retreat(record, entity, current_tick)
  else
    modes.send_home(record, entity, current_tick)
  end

  return target_ops.resolve_entity_reference(record.entity)
end

-- The squirrel's reaction to rough handling or a step by player: it flees (or
-- retreats or goes home) and squeaks. Returns the squirrel's current entity, which can
-- differ from entity after a variant swap.
---@param entity LuaEntity
---@param tick integer?
---@param player LuaPlayer
---@return LuaEntity
function squirrels.on_hurt(entity, tick, player)
  local active_entity = flee_from_player(entity, tick, player) or entity
  player.play_sound({
    path = HURT_SOUND,
    volume_modifier = 0.85
  })
  active_entity.surface.play_sound({
    path = HURT_SOUND,
    position = active_entity.position,
    volume_modifier = 0.65
  })
  return active_entity
end

-- The squirrel reacts to a step of player on it. The player moves onto it again
-- with each tile, so a squirrel that player has just scared does not react.
---@param entity LuaEntity
---@param tick integer
---@param player LuaPlayer
function squirrels.on_step(entity, tick, player)
  local record = storage_ops.get_squirrel_store()[squirrels.squirrel_id_for_entity(entity)]
  if record and record.feared_player_index == player.index then
    local scared_tick = record.fear_until_tick - constants.squirrel_fear_duration
    if tick < scared_tick + constants.squirrel_step_reaction_cooldown then
      return
    end
  end

  squirrels.on_hurt(entity, tick, player)
end

---@param squirrel_id integer
---@param region_x integer
---@param region_y integer
---@param tick integer?
---@return {position: MapPosition.struct, region_x: integer, region_y: integer}?
function squirrels.relocate_squirrel(squirrel_id, region_x, region_y, tick)
  local record = storage_ops.get_squirrel_store()[squirrel_id]
  local entity = record and target_ops.resolve_entity_reference(record.entity) or nil
  if not (record and entity and entity.valid) then
    return nil
  end

  local surface = entity.surface
  local squirrel_force = record_ops.ensure_squirrel_force()
  local destination = population_ops.eligible_spawn_position(surface, region_x, region_y, population_ops.count_region_squirrels(surface.index, region_x, region_y), squirrel_force)
  if not destination then
    return nil
  end

  carrying_ops.spill(record, surface, entity.position)

  record_ops.unindex_record(record)

  if not entity.teleport(destination) then
    record_ops.index_record(record)
    return nil
  end

  record.surface_index = surface.index
  record.region_x = region_x
  record.region_y = region_y
  record.home_position = position_ops.clone(destination)
  record.relocated = true
  flee.clear_squirrel_fear(record)
  record.state = "calm"
  entity = modes.begin(record, entity, "idle")
  record.action_due_tick = tick or game.tick
  record.next_decision_tick = (tick or game.tick) + constants.squirrel_decision_interval
  record.last_action_tick = tick or game.tick
  record_ops.index_record(record)
  movement_ops.stop_entity(entity)

  return {
    position = position_ops.clone(destination),
    region_x = region_x,
    region_y = region_y
  }
end

---@param squirrel_id integer?
---@return LuaEntity?
function squirrels.entity_for_squirrel_id(squirrel_id)
  local record = squirrel_id and storage_ops.get_squirrel_store()[squirrel_id] or nil
  local entity = record and target_ops.resolve_entity_reference(record.entity) or nil
  if not (entity and entity.valid) then
    return nil
  end

  return entity
end

squirrels.snapshot = view_ops.snapshot
squirrels.selection_overlay_state = view_ops.selection_overlay_state

---@param duration integer
---@param start_tick integer?
---@return SquirrelDebugReport
function squirrels.debug_advance_runtime(duration, start_tick)
  local final_tick = start_tick or game.tick

  for _ = 1, duration do
    final_tick = final_tick + 1
    squirrels.on_tick(final_tick)
  end

  return debug_ops.debug_report(nil, final_tick)
end

squirrels.debug_spawn_squirrel = debug_ops.debug_spawn_squirrel
squirrels.debug_clear_surface = debug_ops.debug_clear_surface
squirrels.debug_force_belt_sit = debug_ops.debug_force_belt_sit
squirrels.debug_force_single_belt_grab = debug_ops.debug_force_single_belt_grab
squirrels.debug_target_for_squirrel = debug_ops.debug_target_for_squirrel
squirrels.debug_report = debug_ops.debug_report
squirrels.debug_state_for_position = debug_ops.debug_state_for_position
squirrels.debug_item_desirability = debug_ops.debug_item_desirability
squirrels.debug_belt_block_count = debug_ops.debug_belt_block_count

return squirrels
