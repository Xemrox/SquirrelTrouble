-- Counts what the mod stores and what stands on the map. It requires no module of the mod, so that it works with every version.

local M = {}

---@param entries table
---@param matches fun(entry: any): any
---@return integer
local function count_if(entries, matches)
  local total = 0
  for _, entry in pairs(entries) do
    if matches(entry) then
      total = total + 1
    end
  end
  return total
end

---@param entries table
---@param key string
---@return table<string, integer>
local function count_by(entries, key)
  local totals = {}
  for _, entry in pairs(entries) do
    totals[entry[key]] = (totals[entry[key]] or 0) + 1
  end
  return totals
end

---@param name string
---@param entries table<integer, TrackedTree>
---@return integer
local function count_trees(name, entries)
  return count_if(entries, function(entry)
    return game.surfaces[entry.surface_index].count_entities_filtered({name = name, position = entry.position}) > 0
  end)
end

---@param container LuaEntity
---@return integer
local function count_items(container)
  local total = 0
  for _, item in pairs(container.get_inventory(defines.inventory.chest).get_contents()) do
    total = total + item.count
  end
  return total
end

---@param tick integer
---@return table<string, any>
function M.run(tick)
  local living, stashes, feeders = {}, {}, {}
  for _, record in pairs(storage.squirrels) do
    if record.entity.valid then
      living[#living + 1] = record
    end
  end
  for _, of_surface in pairs(storage.squirrel_stashes) do
    for _, stash in pairs(of_surface) do
      if stash.entity.valid then
        stashes[#stashes + 1] = count_items(stash.entity)
      end
    end
  end
  for _, surface in pairs(game.surfaces) do
    for _, entity in pairs(surface.find_entities_filtered({name = {"squirrel-feeder", "steel-squirrel-feeder"}})) do
      if storage.feeders[entity.unit_number] then
        feeders[#feeders + 1] = count_items(entity)
      end
    end
  end

  local stash_items, regions = 0, 0
  for _, items in pairs(stashes) do
    stash_items = stash_items + items
  end
  for _, of_surface in pairs(storage.regions) do
    regions = regions + table_size(of_surface)
  end

  return {
    tick = tick,
    players = #game.connected_players,
    squirrels = #living,
    lost_squirrels = table_size(storage.squirrels) - #living,
    modes = count_by(living, "mode"),
    states = count_by(living, "state"),
    belt_rides = count_if(living, function(record) return record.belt_ride end),
    carrying = count_if(living, function(record) return record.carrying end),
    filled_stashes = count_if(stashes, function(items) return items > 0 end),
    stash_items = stash_items,
    -- The mod calls a feeder stocked from 20 nuts on.
    stocked_feeders = count_if(feeders, function(nuts) return nuts >= 20 end),
    empty_feeders = count_if(feeders, function(nuts) return nuts == 0 end),
    saplings = count_trees("nut-sapling", storage.saplings),
    picked_nut_trees = count_trees("nut-tree-harvested", storage.harvested_nut_trees),
    regions = regions,
    incidents = count_by(storage.squirrel_incidents, "kind"),
    pending_waves = count_if(storage.squirrel_retaliation, function(state) return state.pending_wave end),
    launched_waves = count_if(storage.squirrel_retaliation, function(state)
      return state.last_wave and state.last_wave.status == "launched"
    end),
    biters = game.surfaces["nauvis"].count_entities_filtered({type = "unit", force = "enemy"})
  }
end

return M
