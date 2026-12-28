-- What happens when the engineer steps on a squirrel. The runtime and the debug commands both report steps.

local constants = require("scripts.constants")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")
local nearest = require("scripts.util.nearest")

local squirrel_steps = {}

-- A step of player at position scares the squirrel there, if there is one. It is not rough handling.
---@param player LuaPlayer
---@param surface LuaSurface
---@param position MapPosition
---@param tick integer
function squirrel_steps.step(player, surface, position, tick)
  local squirrel, distance_squared = nearest.find(surface, position, constants.squirrel_step_trigger_radius, {
    name = constants.squirrel_entity_name_list
  })
  if squirrel and distance_squared <= constants.squirrel_step_trigger_radius ^ 2 then
    squirrels.on_step(squirrel, tick, player)
    selection.squirrel.clear_player(player)
  end
end

return squirrel_steps
