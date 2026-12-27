-- With a target, the squirrel walks up to its edge. The game cannot find a way to a position inside a
-- solid entity such as a chest: the squirrel would wander off at once.
---@param entity LuaEntity?
---@param destination MapPosition
---@param target LuaEntity?
---@param radius number? how near the way must lead to the destination or to the edge of the target
---@return boolean
local function move_entity(entity, destination, target, radius)
  if not (entity and entity.valid) then
    return false
  end

  local commandable = entity.commandable
  if not commandable then
    error(("Expected squirrel entity '%s' to be commandable"):format(entity.name))
  end

  commandable.set_command({
    type = defines.command.go_to_location,
    destination = destination,
    destination_entity = target,
    radius = radius or 0.8,
    distraction = defines.distraction.none
  })

  return true
end

---@param entity LuaEntity?
local function stop_entity(entity)
  if not (entity and entity.valid) then
    return
  end

  local commandable = entity.commandable
  if not commandable then
    error(("Expected squirrel entity '%s' to be commandable"):format(entity.name))
  end

  commandable.set_command({
    type = defines.command.stop,
    distraction = defines.distraction.none
  })
end

local M = {}

M.move_entity = move_entity
M.stop_entity = stop_entity

return M
