-- Draws the nuts on a feeder. The feeder itself is one entity, whether it is empty or filled.

local constants = require("scripts.constants")

local M = {}

---@type table<string, string>
local SPRITE_BY_NAME = {
  [constants.names.feeder] = "wooden-feeder-nuts",
  [constants.names.steel_feeder] = "steel-feeder-nuts"
}

---@param record FeederRecord?
function M.remove(record)
  if record and record.nuts_drawing then
    record.nuts_drawing.destroy()
    record.nuts_drawing = nil
  end
end

---@param record FeederRecord
---@param entity LuaEntity
---@param has_nuts boolean
---@return boolean changed
function M.sync(record, entity, has_nuts)
  local shown = record.nuts_drawing ~= nil and record.nuts_drawing.valid
  if shown == has_nuts then
    return false
  end

  M.remove(record)
  if has_nuts then
    record.nuts_drawing = rendering.draw_sprite({
      sprite = SPRITE_BY_NAME[entity.name],
      -- No offset: the sprite has the shift of the feeder picture, and an offset would change the sorting.
      target = entity,
      surface = entity.surface,
      -- The layer of the feeder. What stands south of the feeder covers the nuts like it covers the feeder.
      render_layer = "object"
    })
  end
  return true
end

return M
