local squirrels = require("scripts.squirrels.module")
local storage_lib = require("scripts.storage")

local surface_data = {}

---@param is_gone fun(surface_index: integer): boolean
local function remove_data(is_gone)
  -- First, because this also cleans the counts of belts and stashes.
  squirrels.remove_records_by_surface(is_gone)
  storage_lib.drop_surfaces(is_gone)
end

-- A new surface can get the index of a deleted one, and would start with its history.
---@param surface_index integer
function surface_data.remove(surface_index)
  remove_data(function(index)
    return index == surface_index
  end)
end

function surface_data.remove_of_missing_surfaces()
  remove_data(function(index)
    return game.surfaces[index] == nil
  end)
end

return surface_data
