-- What a squirrel does next: idle, go home, retreat, roam, or approach a target. The caller has already
-- decided. Each of these functions ends what the squirrel did before. All can replace the entity, so
-- callers must read record.entity afterwards.
-- The other files that start an activity also use begin, so that nothing of the old one stays behind.

local constants = require("scripts.constants")
local math2d = require("math2d")
local belt_ops = require("scripts.squirrels.belt")
local excursion = require("scripts.squirrels.excursion")
local intent_ops = require("scripts.squirrels.intent")
local movement_ops = require("scripts.squirrels.movement")
local position_ops = require("scripts.squirrels.position")
local render_ops = require("scripts.squirrels.render")
local roam_ops = require("scripts.squirrels.roam")
local stash_ops = require("scripts.squirrels.stash")
local target_ops = require("scripts.squirrels.target")
local variant_ops = require("scripts.squirrels.variant")

-- Ends what the squirrel did before and gives it the variant for what comes next: it sits only on a belt.
-- The caller sets the times, and the destination of a walk. Returns the current entity.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param mode SquirrelMode
---@param intent SquirrelIntent?
---@param target SquirrelTarget?
---@return LuaEntity
local function begin(record, entity, mode, intent, target)
  belt_ops.clear_belt_ride(record)
  excursion.set_excursion_focus(record, nil, nil)
  record.feeder_nibbles_remaining = nil
  record.blocking_until_tick = nil
  record.destination = nil
  record.arrival_distance = nil
  record.mode = mode
  record.intent = intent
  record.target = target

  if mode == "blocking" and target and target.target_type == "belt" then
    return variant_ops.ensure_entity_variant(record, constants.names.squirrel_sitting, target.entity.direction) or entity
  end
  return variant_ops.ensure_entity_variant(record, constants.names.squirrel) or entity
end

---@param record SquirrelRecord
---@param entity LuaEntity
---@param destination MapPosition
---@param arrival_distance number
---@param tick integer
local function walk_to(record, entity, destination, arrival_distance, tick)
  record.destination = position_ops.clone(destination)
  record.arrival_distance = arrival_distance
  record.action_due_tick = tick + constants.squirrel_move_timeout
  record.next_decision_tick = tick + constants.squirrel_decision_interval
  movement_ops.move_entity(entity, destination)
end

---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
local function enter_idle(record, entity, tick)
  entity = begin(record, entity, "idle")
  record.action_due_tick = tick + roam_ops.idle_pause_duration(record)
  record.next_decision_tick = record.action_due_tick
  movement_ops.stop_entity(entity)
  render_ops.sync_render(record, entity)
end

---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
local function send_home(record, entity, tick)
  entity = begin(record, entity, "roam")
  stash_ops.set_record_stash(record, nil)
  walk_to(record, entity, record.home_position, 0.8, tick)
  render_ops.sync_render(record, entity)
end

-- The time for the retreat grows with the distance, because the loot is dropped when the time is over.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
local function start_retreat(record, entity, tick)
  local stash = stash_ops.ensure_stash(record, record.carrying, record.home_position)
  entity = begin(record, entity, "retreat", "deposit", target_ops.serialize_target(stash, "stash"))
  walk_to(record, entity, stash and stash.position or record.home_position, constants.squirrel_stash_reach, tick)
  local distance = math2d.position.distance(entity.position, record.destination --[[@as MapPosition.struct]])
  record.action_due_tick = record.action_due_tick + math.ceil(distance / entity.speed)
  render_ops.sync_render(record, entity)
end

-- Reads record.state, so set it first. With a focus, the squirrel roams towards it.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
---@param report RegionReport?
---@param focus SquirrelTarget?
---@param focus_intent SquirrelIntent?
local function start_roam(record, entity, tick, report, focus, focus_intent)
  entity = begin(record, entity, "roam")
  record.roam_step = (record.roam_step or 0) + 1
  ---@type MapPosition
  local destination = roam_ops.bounded_roam_destination(
    record,
    entity,
    intent_ops.state_wander_distance(record.state, report),
    focus and focus.position,
    record.state
  )

  local surface = game.surfaces[record.surface_index]
  if surface then
    destination = surface.find_non_colliding_position(constants.names.squirrel, destination, 4, 0.5, true) or destination
  end

  excursion.set_excursion_focus(record, focus, focus_intent)
  walk_to(record, entity, destination, 0.8, tick)
end

---@param record SquirrelRecord
---@param entity LuaEntity
---@param target SquirrelTarget
---@param intent SquirrelIntent?
---@param tick integer
local function start_target_run(record, entity, target, intent, tick)
  entity = begin(record, entity, "approach", intent, target)
  walk_to(record, entity, target.position, target.target_type == "belt" and 0.18 or 0.45, tick)
end

-- The squirrel looks at a chest without a theft.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
local function start_inspection(record, entity, tick)
  entity = begin(record, entity, "inspect", record.intent, record.target)
  record.action_due_tick = tick + constants.squirrel_curious_pause_duration
  movement_ops.stop_entity(entity)
end

return {
  begin = begin,
  enter_idle = enter_idle,
  send_home = send_home,
  start_inspection = start_inspection,
  start_retreat = start_retreat,
  start_roam = start_roam,
  start_target_run = start_target_run
}
