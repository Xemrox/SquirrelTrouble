local constants = require("scripts.constants")

local M = {}

---@param name string
---@return boolean
function M.is_feeder_name(name)
  return constants.is_feeder_name[name] == true
end

---@param entity LuaEntity
---@return LuaInventory?
function M.get_inventory(entity)
  return entity.get_inventory(defines.inventory.chest)
end

-- A nut of any quality counts as one nut.
---@param entity LuaEntity
---@return integer
function M.get_nut_count(entity)
  local inventory = M.get_inventory(entity)
  if not (inventory and inventory.valid) then
    return 0
  end

  local count = 0
  for _, item in ipairs(inventory.get_contents()) do
    if item.name == constants.names.nut then
      count = count + item.count
    end
  end

  return count
end

-- Removes one nut of the first quality that it finds. Call it only for a feeder that has nuts.
---@param entity LuaEntity
function M.remove_nut(entity)
  local inventory = M.get_inventory(entity) --[[@as LuaInventory]]
  for _, item in ipairs(inventory.get_contents()) do
    if item.name == constants.names.nut then
      inventory.remove({name = item.name, count = 1, quality = item.quality})
      return
    end
  end
end

---@param nut_count integer
---@return boolean
function M.is_stocked(nut_count)
  return nut_count >= constants.stocked_feeder_threshold
end

---@param nut_count integer
---@return boolean
function M.shows_nuts(nut_count)
  return nut_count >= constants.feeder_visual_stock_threshold
end

return M
