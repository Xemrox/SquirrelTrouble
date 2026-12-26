-- PROTOTYPE #164: draws the nuts on a feeder that stays the same entity.

local constants = require("scripts.constants")

local M = {}

-- The layer of the feeder itself. There the game sorts by the y of the target, so what stands south of the
-- feeder covers the nuts like it covers the feeder.
M.render_layer = "object" ---@type data.RenderLayer

---@type table<string, string>
local SPRITE_BY_NAME = {
  [constants.names.feeder_empty] = "wooden-feeder-nuts",
  [constants.names.steel_feeder_empty] = "steel-feeder-nuts"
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
  local sprite = SPRITE_BY_NAME[entity.name]
  local shown = record.nuts_drawing ~= nil and record.nuts_drawing.valid
  if not sprite or shown == has_nuts then
    return false
  end

  M.remove(record)
  if has_nuts then
    -- No offset: the sprite itself has the shift of the feeder picture, and an offset would change the sorting.
    record.nuts_drawing = rendering.draw_sprite({
      sprite = sprite,
      target = entity,
      surface = entity.surface,
      render_layer = M.render_layer
    })
  end
  return true
end

return M
