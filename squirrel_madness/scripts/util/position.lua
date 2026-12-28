local constants = require("scripts.constants")

local M = {}

---@alias Area {left_top: MapPosition.struct, right_bottom: MapPosition.struct}

---@overload fun(position: MapPosition): MapPosition.struct
---@param position MapPosition?
---@return MapPosition.struct?
function M.clone(position)
  if not position then
    return nil
  end

  return {
    x = position.x,
    y = position.y
  } --[[@as MapPosition.struct]]
end

---@param position MapPosition
---@param radius number
---@return Area
function M.square_around(position, radius)
  return {
    left_top = {x = position.x - radius, y = position.y - radius},
    right_bottom = {x = position.x + radius, y = position.y + radius}
  }
end

-- Tries the origin and then places on growing rings around it, half a tile apart, and returns the first place that
-- is accepted.
---@param origin MapPosition
---@param max_radius number
---@param accept fun(position: MapPosition.struct): boolean
---@return MapPosition.struct?
function M.first_in_rings(origin, max_radius, accept)
  local center = M.clone(origin)
  if accept(center) then
    return center
  end

  for radius = 0.5, max_radius, 0.5 do
    local samples = math.max(8, math.floor((radius * math.pi * 2) / 0.5))

    for sample = 1, samples do
      local angle = (sample / samples) * math.pi * 2
      local position = {
        x = origin.x + (math.cos(angle) * radius),
        y = origin.y + (math.sin(angle) * radius)
      } --[[@as MapPosition.struct]]

      if accept(position) then
        return position
      end
    end
  end

  return nil
end

---@param chunk_position ChunkPosition
---@return Area
function M.chunk_area(chunk_position)
  local left = chunk_position.x * constants.chunk_size
  local top = chunk_position.y * constants.chunk_size

  return {
    left_top = {x = left, y = top},
    right_bottom = {
      x = left + constants.chunk_size,
      y = top + constants.chunk_size
    }
  }
end

return M
