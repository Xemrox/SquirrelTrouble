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

---@param tick integer
local function after_tick(tick)
  ticks = ticks + 1
  if ticks % BLOCK == 0 then
    helpers.write_file("times.txt", {"", profiler, "\n"}, true)
    profiler.reset()
    profiler.stop()
  end
  if ticks == options.ticks then
    helpers.write_file("result.json", helpers.table_to_json({
      code = options.code,
      mods = script.active_mods,
      ticks = ticks,
      before = before,
      after = count.run(tick)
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
    real_script.on_nth_tick(tick, handler and measured(handler))
  end
}
rawset(_G, "script", setmetatable(stand_in, {__index = function(_, key)
  return real_script[key]
end}))
