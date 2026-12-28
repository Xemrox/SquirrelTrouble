local math2d = require("math2d")
local position_util = require("scripts.util.position")

local M = {}

-- The nearest entity in the square around the position. In a corner it can be further away than the radius, so compare
-- the distance when that matters.
---@param surface LuaSurface
---@param position MapPosition
---@param radius number
---@param filter EntitySearchFilters without an area
---@return LuaEntity?
---@return number? distance_squared
function M.find(surface, position, radius, filter)
  local nearest
  local nearest_distance

  filter.area = position_util.square_around(position, radius)
  for _, entity in ipairs(surface.find_entities_filtered(filter)) do
    local distance = math2d.position.distance_squared(position, entity.position)
    if not nearest or distance < nearest_distance then
      nearest = entity
      nearest_distance = distance
    end
  end

  return nearest, nearest_distance
end

return M
