-- What happens when the engineer steps on a squirrel. The runtime and the debug commands both report steps.

local constants = require("scripts.constants")
local math2d = require("math2d")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")

local squirrel_steps = {}

---@param surface LuaSurface
---@param position MapPosition
---@return LuaEntity?
local function find_squirrel_at_position(surface, position)
  local nearest
  local nearest_distance

  for _, entity in ipairs(surface.find_entities_filtered({
    area = {
      {position.x - constants.squirrel_step_trigger_radius, position.y - constants.squirrel_step_trigger_radius},
      {position.x + constants.squirrel_step_trigger_radius, position.y + constants.squirrel_step_trigger_radius}
    },
    name = constants.squirrel_entity_name_list
  })) do
    if entity.valid then
      local distance = math2d.position.distance_squared(position, entity.position)
      if distance <= (constants.squirrel_step_trigger_radius * constants.squirrel_step_trigger_radius)
        and (not nearest or distance < nearest_distance)
      then
        nearest = entity
        nearest_distance = distance
      end
    end
  end

  return nearest
end

-- A step of player at position scares the squirrel there, if there is one. It is not rough handling.
---@param player LuaPlayer
---@param surface LuaSurface
---@param position MapPosition
---@param tick integer
function squirrel_steps.step(player, surface, position, tick)
  local squirrel = find_squirrel_at_position(surface, position)
  if squirrel then
    squirrels.on_step(squirrel, tick, player)
    selection.squirrel.clear_player(player)
  end
end

return squirrel_steps
