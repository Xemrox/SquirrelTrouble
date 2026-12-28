-- The scene of the retaliation tests: a place where a squirrel died, and nests around it.

local constants = require("scripts.constants")
local feedback = require("scripts.retaliation.feedback")
local scene = require("tests.scene")

local M = {}

M.ORIGIN = {x = 2400, y = 2400}

function M.player()
  return game.players[1]
end

function M.clear_chart_tags()
  for _, tag in ipairs(M.player().force.find_chart_tags(scene.surface())) do
    if tag.valid then
      tag.destroy()
    end
  end
end

---@param position MapPosition
---@return LuaEntity
function M.build_nest(position)
  local nest = scene.track_entity(scene.surface().create_entity({
    name = "biter-spawner",
    position = position,
    force = game.forces.enemy
  }))
  assert.is_not_nil(nest)
  ---@cast nest -?
  return nest
end

---@param dx number
---@param dy number
---@return MapPosition.struct
function M.from_origin(dx, dy)
  return {x = M.ORIGIN.x + dx, y = M.ORIGIN.y + dy}
end

-- The death of a squirrel at M.ORIGIN in this tick, except for the given values.
---@param values Partial<Incident>?
---@return Incident
function M.new_incident(values)
  local incident = {
    incident_id = 1,
    surface_index = scene.surface().index,
    player_index = M.player().index,
    kind = "death",
    tick = game.tick,
    position = M.ORIGIN,
    severity = constants.retaliation_death_severity,
    message_key = "message.squirrel-madness-squirrel-killed-warning"
  }
  for name, value in pairs(values or {} --[[@as table<string, any>]]) do
    incident[name] = value
  end
  return incident --[[@as Incident]]
end

---@param tick_offset integer?
---@return integer
function M.expire_feedback(tick_offset)
  return feedback.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration + (tick_offset or 0))
end

---@param state RetaliationState?
---@return LuaEntity[]
function M.launched_wave_units(state)
  local units = {}
  local wave = state and state.last_wave or nil
  if not (wave and wave.source_position and wave.target_position) then
    return units
  end

  local search_radius = constants.retaliation_wave_spawn_search_radius + constants.retaliation_wave_spawn_radius + 4
  local source = wave.source_position
  for _, entity in ipairs(scene.surface().find_entities_filtered({
    area = {
      {source.x - search_radius, source.y - search_radius},
      {source.x + search_radius, source.y + search_radius}
    },
    force = game.forces.enemy,
    type = "unit"
  })) do
    if entity.valid and entity.commandable and entity.commandable.has_command then
      local command = entity.commandable.command
      if command
        and command.type == defines.command.attack_area
        and command.destination
        and command.destination.x == wave.target_position.x
        and command.destination.y == wave.target_position.y
      then
        units[#units + 1] = entity
      end
    end
  end

  return units
end

function M.set_up()
  scene.set_up(M.ORIGIN)
  M.clear_chart_tags()
end

function M.tear_down()
  -- Also removes the pins of relocations.
  M.expire_feedback()
  M.clear_chart_tags()
  scene.tear_down()
end

return M
