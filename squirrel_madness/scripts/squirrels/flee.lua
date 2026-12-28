-- The fear of a squirrel, and its flight from the engineer who scared it.

local constants = require("scripts.constants")
local math2d = require("math2d")
local modes = require("scripts.squirrels.modes")
local movement_ops = require("scripts.squirrels.movement")
local position_ops = require("scripts.squirrels.position")
local render_ops = require("scripts.squirrels.render")
local storage_ops = require("scripts.squirrels.storage")

---@param record SquirrelRecord?
---@param tick integer
---@return boolean?
local function squirrel_fear_is_active(record, tick)
  return record and record.fear_until_tick and tick < record.fear_until_tick
end

---@param record SquirrelRecord
---@param goal MapPosition?
local function set_flight_goal(record, goal)
  record.flight_goal_position = goal and position_ops.clone(goal) or nil
  record.flight_nearest_goal_distance = nil
  record.flight_nearest_goal_tick = nil
  record.flight_goal_min_distance_squared = nil
end

---@param record SquirrelRecord?
local function clear_squirrel_fear(record)
  if not record then
    return
  end

  record.feared_player_index = nil
  record.fear_until_tick = nil
  record.fear_position = nil
  set_flight_goal(record, nil)
end

---@param record SquirrelRecord?
---@param tick integer
---@return MapPosition.struct?
local function current_fear_position(record, tick)
  if not squirrel_fear_is_active(record, tick) then
    clear_squirrel_fear(record)
    return nil
  end

  local player_position = position_ops.player_position_for_index(record.surface_index, record.feared_player_index)
  if player_position then
    record.fear_position = position_ops.clone(player_position)
  end

  return record.fear_position and position_ops.clone(record.fear_position) or nil
end

---@param record SquirrelRecord?
---@param player LuaPlayer?
---@param tick integer
---@return integer?
local function set_squirrel_fear(record, player, tick)
  if not (record and player and player.valid) then
    return nil
  end

  record.feared_player_index = player.index
  record.fear_until_tick = tick + constants.squirrel_fear_duration
  record.fear_position = position_ops.clone(player.physical_position)
  return record.fear_until_tick
end

---@param record SquirrelRecord?
---@param entity LuaEntity?
---@param tick integer
local function reset_flee_progress(record, entity, tick)
  if not record then
    return
  end

  record.flee_last_progress_tick = tick
  record.flee_last_progress_position = entity and entity.valid and position_ops.clone(entity.position) or nil
end

---@param from_position MapPosition
---@param to_position MapPosition
---@return MapPosition.struct?
local function normalized_direction(from_position, to_position)
  local dx = to_position.x - from_position.x
  local dy = to_position.y - from_position.y
  local length = math.sqrt((dx * dx) + (dy * dy))

  if length < 0.01 then
    return nil
  end

  return {
    x = dx / length,
    y = dy / length
  }
end

---@param origin MapPosition
---@param direction MapPosition
---@return MapPosition.struct
local function flight_goal_in_direction(origin, direction)
  return {
    x = origin.x + (direction.x * constants.squirrel_flight_goal_distance),
    y = origin.y + (direction.y * constants.squirrel_flight_goal_distance)
  }
end

---@param record SquirrelRecord
---@param entity LuaEntity?
---@param avoid_position MapPosition
---@return MapPosition.struct
local function compute_flight_goal_position(record, entity, avoid_position)
  local origin = (entity and entity.valid and entity.position) or record.home_position
  local home_direction = normalized_direction(origin, record.home_position)
  local player_away_direction = normalized_direction(avoid_position, origin)
  local preferred_direction = home_direction or player_away_direction

  if not preferred_direction then
    local angle = ((((record.squirrel_id or 1) * 67) + ((record.roam_step or 0) * 31)) % 360) * (math.pi / 180)
    preferred_direction = {
      x = math.cos(angle),
      y = math.sin(angle)
    }
  end

  local goal = flight_goal_in_direction(origin, preferred_direction)

  if math2d.position.distance_squared(goal, avoid_position) < (constants.squirrel_flee_min_distance_from_player ^ 2) then
    goal = flight_goal_in_direction(origin, player_away_direction or preferred_direction)
  end

  return goal
end

-- The place becomes the goal. When the engineer is already near, the squirrel flees again
-- only when the engineer comes closer than now.
---@param record SquirrelRecord
---@param origin MapPosition
---@param avoid_position MapPosition
local function rest_in_place(record, origin, avoid_position)
  set_flight_goal(record, origin)
  record.flight_goal_min_distance_squared = math.min(
    constants.squirrel_flee_min_distance_from_player ^ 2,
    math2d.position.distance_squared(origin, avoid_position)
  )
end

---@param record SquirrelRecord
---@param entity LuaEntity?
---@param avoid_position MapPosition
---@return MapPosition.struct
local function flight_goal_position(record, entity, avoid_position)
  local current_goal = record.flight_goal_position
  if current_goal and avoid_position then
    local min_distance_squared = record.flight_goal_min_distance_squared or (constants.squirrel_flee_min_distance_from_player ^ 2)
    if math2d.position.distance_squared(current_goal, avoid_position) >= min_distance_squared then
      return position_ops.clone(current_goal)
    end
  elseif current_goal then
    return position_ops.clone(current_goal)
  end

  local computed_goal = compute_flight_goal_position(record, entity, avoid_position)
  set_flight_goal(record, computed_goal)
  return computed_goal
end

---@param record SquirrelRecord
---@param origin MapPosition
---@param goal MapPosition
---@param avoid_position MapPosition
---@return MapPosition?
local function next_flee_step(record, origin, goal, avoid_position)
  local goal_direction = normalized_direction(origin, goal)

  if not goal_direction then
    return nil
  end

  local base_angle = math.atan2(goal_direction.y, goal_direction.x)
  local surface = game.surfaces[record.surface_index]
  local candidate_offsets = {0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4}
  local best_candidate
  local best_score

  for _, angle_offset in ipairs(candidate_offsets) do
    local angle = base_angle + angle_offset
    local candidate = position_ops.with_offset(origin, angle, constants.squirrel_flee_step_distance)

    if surface then
      local resolved = surface.find_non_colliding_position(constants.names.squirrel, candidate, 1.5, 0.25, true)
      if
        resolved
        and math2d.position.distance_squared(resolved, avoid_position) > math2d.position.distance_squared(origin, avoid_position)
        and math2d.position.distance_squared(resolved, origin) >= (constants.squirrel_flee_min_step_distance ^ 2)
      then
        local score = math2d.position.distance_squared(resolved, goal)
        if not best_candidate or score < best_score then
          best_candidate = resolved
          best_score = score
        end
      end
    else
      return candidate
    end
  end

  return best_candidate
end

-- A detour around an obstacle brings the squirrel no nearer to its goal for a while.
---@param record SquirrelRecord
---@param origin MapPosition
---@param goal MapPosition
---@param tick integer
---@return boolean
local function detour_takes_too_long(record, origin, goal, tick)
  local distance = math2d.position.distance(origin, goal)
  local nearest = record.flight_nearest_goal_distance
  if not nearest or distance <= nearest - constants.squirrel_flee_progress_distance then
    record.flight_nearest_goal_distance = distance
    record.flight_nearest_goal_tick = tick
    return false
  end

  return tick >= record.flight_nearest_goal_tick + constants.squirrel_flee_detour_ticks
end

---@param record SquirrelRecord
---@param entity LuaEntity?
---@param avoid_position MapPosition
---@param tick integer
---@return MapPosition?
local function flee_destination(record, entity, avoid_position, tick)
  local origin = (entity and entity.valid and entity.position) or record.home_position
  local goal = flight_goal_position(record, entity, avoid_position)
  if math2d.position.distance_squared(origin, goal) < (constants.squirrel_flee_step_distance ^ 2) then
    return nil
  end

  if detour_takes_too_long(record, origin, goal, tick) then
    rest_in_place(record, origin, avoid_position)
    return nil
  end

  local destination = next_flee_step(record, origin, goal, avoid_position)
  local away_direction = normalized_direction(avoid_position, origin)
  if destination or not away_direction then
    return destination
  end

  -- Every step toward the goal is blocked or leads closer to the engineer.
  set_flight_goal(record, flight_goal_in_direction(origin, away_direction))
  return next_flee_step(record, origin, record.flight_goal_position --[[@as MapPosition.struct]], avoid_position)
end

-- Returns whether a fleeing squirrel needs a new step because it has hardly moved for some ticks. Its flight goes on,
-- so this is not yet a blocked flight.
---@param record SquirrelRecord?
---@param entity LuaEntity?
---@param tick integer
---@return boolean
local function makes_no_progress(record, entity, tick)
  if not (record and entity and entity.valid and record.mode == "flee") then
    return false
  end

  local last_position = record.flee_last_progress_position
  if not last_position then
    reset_flee_progress(record, entity, tick)
    return false
  end

  if math2d.position.distance_squared(entity.position, last_position) >= (constants.squirrel_flee_progress_distance ^ 2) then
    reset_flee_progress(record, entity, tick)
    return false
  end

  return tick >= ((record.flee_last_progress_tick or tick) + constants.squirrel_flee_no_progress_ticks)
end

---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
---@param avoid_position MapPosition
local function start_flee(record, entity, tick, avoid_position)
  entity = modes.begin(record, entity, "flee")
  record.roam_step = (record.roam_step or 0) + 1
  record.destination = flee_destination(record, entity, avoid_position, tick)
  record.arrival_distance = 0.6
  record.action_due_tick = math.min(
    tick + constants.squirrel_flee_repath_interval,
    record.fear_until_tick or (tick + constants.squirrel_flee_repath_interval)
  )
  record.next_decision_tick = record.action_due_tick
  reset_flee_progress(record, entity, tick)
  if not record.destination then
    movement_ops.stop_entity(entity)
    render_ops.sync_render(record, entity)
    return
  end

  movement_ops.move_entity(entity, record.destination)
  render_ops.sync_render(record, entity)
end

-- Returns whether the squirrel is afraid. Then its flight starts or goes on. Can replace the entity.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param tick integer
---@return boolean
local function flee_if_afraid(record, entity, tick)
  local fear_position = current_fear_position(record, tick)
  if not fear_position then
    return false
  end

  start_flee(record, entity, tick, fear_position)
  return true
end

-- The squirrel starts to fear the player, and its flight starts. Can replace the entity.
---@param record SquirrelRecord
---@param entity LuaEntity
---@param player LuaPlayer
---@param tick integer
local function scare(record, entity, player, tick)
  set_squirrel_fear(record, player, tick)
  flee_if_afraid(record, entity, tick)
end

---@param record SquirrelRecord
---@param player LuaPlayer
---@param tick integer
---@return boolean
local function was_just_scared_by(record, player, tick)
  if record.feared_player_index ~= player.index then
    return false
  end

  local scared_tick = record.fear_until_tick - constants.squirrel_fear_duration
  return tick < scared_tick + constants.squirrel_step_reaction_cooldown
end

-- For squirrels from saves of older versions, which called the flight goal "flee goal".
local function rename_flee_goals()
  for _, record in pairs(storage_ops.get_squirrel_store()) do
    local old = record --[[@as table<string, any>]]
    record.flight_goal_position, old.flee_goal_position = old.flee_goal_position, nil
    record.flight_goal_min_distance_squared, old.flee_goal_min_distance_squared = old.flee_goal_min_distance_squared, nil
    record.flight_nearest_goal_distance, old.flee_nearest_goal_distance = old.flee_nearest_goal_distance, nil
    record.flight_nearest_goal_tick, old.flee_nearest_goal_tick = old.flee_nearest_goal_tick, nil
  end
end

return {
  scare = scare,
  was_just_scared_by = was_just_scared_by,
  flee_if_afraid = flee_if_afraid,
  clear_squirrel_fear = clear_squirrel_fear,
  current_fear_position = current_fear_position,
  set_squirrel_fear = set_squirrel_fear,
  makes_no_progress = makes_no_progress,
  start_flee = start_flee,
  rename_flee_goals = rename_flee_goals
}
