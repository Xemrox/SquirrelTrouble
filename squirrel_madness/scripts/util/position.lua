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
