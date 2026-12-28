-- The events that a region remembers, and how long each kind counts. A new kind needs only one line here.

local constants = require("scripts.constants")
local math_ops = require("scripts.regions.math")

local M = {}

---@alias RegionEventField "tree_loss_events"|"squirrel_death_events"|"rough_handling_events"|"relocation_events"

---@class RegionEvent
---@field tick integer
---@field amount number

---@type table<RegionEventField, integer>
local WINDOWS = {
  tree_loss_events = constants.recent_tree_loss_window,
  squirrel_death_events = constants.squirrel_conflict_window,
  rough_handling_events = constants.squirrel_conflict_window,
  relocation_events = constants.squirrel_conflict_window
}

local FIELDS = {} ---@type RegionEventField[]
for field in pairs(WINDOWS) do
  FIELDS[#FIELDS + 1] = field
end

---@param events RegionEvent[]
---@param cutoff_tick integer
---@return number total
local function prune(events, cutoff_tick)
  local total = 0 ---@type number
  local write_index = 1

  for read_index = 1, #events do
    local entry = events[read_index]
    if entry.tick >= cutoff_tick then
      events[write_index] = entry
      write_index = write_index + 1
      total = total + (entry.amount or 0)
    end
  end

  for index = write_index, #events do
    events[index] = nil
  end

  return total
end

-- A region from an old save can lack a list.
---@param region table
function M.ensure_lists(region)
  for field in pairs(WINDOWS) do
    region[field] = region[field] or {}
  end
end

---@param region Region
---@param field RegionEventField
---@param amount number?
---@param tick integer?
function M.note(region, field, amount, tick)
  region[field][#region[field] + 1] = {
    tick = tick or game.tick,
    amount = amount or 1
  }
end

-- Also removes the events that no longer count.
---@param region Region
---@param field RegionEventField
---@param tick integer
---@return number
function M.recent_total(region, field, tick)
  return math_ops.round_tenths(prune(region[field], tick - WINDOWS[field]))
end

-- A recompute removes old events too, but only regions near a player are recomputed.
-- The first event of a list is the oldest, so a list with a recent first event needs no call. This check runs
-- for every region, so it stands directly in the loop.
---@param tick integer
function M.forget_expired(tick)
  local cutoff_ticks = {}
  for index, field in ipairs(FIELDS) do
    cutoff_ticks[index] = tick - WINDOWS[field]
  end

  for _, surface_regions in pairs(storage.regions) do
    for _, region in pairs(surface_regions) do
      for index = 1, #FIELDS do
        local events = region[FIELDS[index]] ---@type RegionEvent[]?
        local oldest = events and events[1]
        if oldest and oldest.tick < cutoff_ticks[index] then
          ---@cast events -?
          prune(events, cutoff_ticks[index])
        end
      end
    end
  end
end

return M
