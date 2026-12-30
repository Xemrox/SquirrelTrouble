-- Plays a save for some thousand ticks, counts its contents before and after, and measures the script time of the mod.
-- tooling/busy-save.ts adds this file to a copy of a built mod, as the first line of control.lua, so that it sees all handlers
-- of the mod. It requires no module of the mod.

local count = require("busy-save.count")
local options = require("busy-save.options")

local BLOCK = 1000

local real_script = script
local profiler ---@type LuaProfiler
local depth = 0
local ticks = 0
local before ---@type table
local periodic = {} ---@type table<integer, function>

-- A handler can raise an event, which starts another handler. Only the outer one counts.
---@param handler function
---@return function
local function measured(handler)
  return function(event)
    profiler = profiler or helpers.create_profiler(true)
    if depth == 0 then
      profiler.restart()
    end
    depth = depth + 1
    handler(event)
    depth = depth - 1
    if depth == 0 then
      profiler.stop()
    end
  end
end

-- The handlers of on_nth_tick run too rarely to see their time in the whole script time. So this calls them again and again, after
-- everything else is counted and measured. Each time, all regions wait for an update and none is in the queue, so that each call
-- has the same work. The game ends afterwards, so the changes do no harm.
---@param tick integer
---@return integer queued how many regions the last call put into the queue
local function measure_refresh(tick)
  local only = helpers.create_profiler(true)
  for _ = 1, options.refreshes do
    storage.region_refresh_queue = {}
    storage.region_refresh_enqueued = {}
    for _, of_surface in pairs(storage.regions) do
      for _, region in pairs(of_surface) do
        region.dirty = true
      end
    end
    only.restart()
    for interval, handler in pairs(periodic) do
      handler({name = defines.events.on_tick, tick = tick, nth_tick = interval})
    end
    only.stop()
  end
  helpers.write_file("refresh.txt", {"", only, "\n"})
  return #storage.region_refresh_queue
end

---@param tick integer
local function after_tick(tick)
  ticks = ticks + 1
  if ticks % BLOCK == 0 then
    helpers.write_file("times.txt", {"", profiler, "\n"}, true)
    profiler.reset()
    profiler.stop()
  end
  if ticks == options.ticks then
    local after = count.run(tick)
    helpers.write_file("result.json", helpers.table_to_json({
      code = options.code,
      mods = script.active_mods,
      ticks = ticks,
      before = before,
      after = after,
      queued = measure_refresh(tick)
    }))
    real_script.finish_test(true)
  end
end

---@param handler function
---@return function
local function on_tick(handler)
  local run = measured(handler)
  return function(event)
    before = before or count.run(event.tick)
    run(event)
    after_tick(event.tick)
  end
end

-- The mod can register one handler for a list of events, so only the event itself tells whether it is a tick.
---@param handler function
---@return function
local function on_any(handler)
  local run, run_tick = measured(handler), on_tick(handler)
  return function(event)
    if event.name == defines.events.on_tick then
      run_tick(event)
    else
      run(event)
    end
  end
end

local stand_in = {
  on_event = function(events, handler, filters)
    local wrapped = handler and on_any(handler)
    if filters then
      real_script.on_event(events, wrapped, filters)
    else
      real_script.on_event(events, wrapped)
    end
  end,
  on_nth_tick = function(tick, handler)
    periodic[tick] = handler
    real_script.on_nth_tick(tick, handler and measured(handler))
  end
}
rawset(_G, "script", setmetatable(stand_in, {__index = function(_, key)
  return real_script[key]
end}))
