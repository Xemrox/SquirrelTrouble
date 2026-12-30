-- The mutation test of a TypeScript module puts this file into the built mod, as scripts/mutation_switch.lua.
-- It turns on one change of the module, and tells the program that started the game what happens. See tooling/mutation/.

-- { active = id of the change, limit = number of steps, depth = number of calls inside each other } or { record = true }. Each game gets its own file.
---@diagnostic disable-next-line: unresolved-require
local run = require("scripts.mutation_run")

-- So many instructions of Lua are one step. A step takes about a millisecond.
local STEP = 100000

local plain_print = print
local reached = {}
local steps, reported_steps, tick = 0, 0, nil
local announced = false

---@param message string
local function tell(message)
  plain_print("MUTATION:" .. message)
end

-- Returns whether the change is on.
function mutation_active(id)
  if id == run.active then
    if not announced then
      announced = true
      tell("active")
    end
    return true
  end
  if run.record and not reached[id] then
    reached[id] = true
    tell("reached " .. id)
  end
  return false
end

-- `mutation_unbox(mutation_active(id) and mutation_box(changed) or mutation_box(original))` evaluates only one of the two
-- values, also when it is nil or false. It needs no local variable, because a function of Lua can have only 200.
local boxed

function mutation_box(value)
  boxed = value
  return true
end

function mutation_unbox()
  local value = boxed
  boxed = nil
  return value
end

local function start_measuring()
  steps, reported_steps = 0, 0
end

-- FactorioTest prints an event before and after each test.
function print(...)
  if tostring((...)):find("^FACTORIO%-TEST%-EVENT:") then
    reached = {}
    start_measuring()
  end
  plain_print(...)
end

-- An endless loop never leaves its tick and its test. This also finds one that starts while the mod loads, or that never
-- reaches a change. The limit of the depth finds functions that call themselves again and again, because Factorio needs minutes
-- to describe a stack overflow. An error alone would not end it, because the mod or a test can catch it. So the other program ends the game.
---@diagnostic disable-next-line: param-type-mismatch
debug.sethook(function()
  local now = game and game.tick
  if now ~= tick then
    tick = now
    start_measuring()
  end

  steps = steps + 1
  if run.record then
    -- Not each step, because that would fill the output. So the last number can be too small by this factor, see output.ts.
    if steps >= 1.25 * reported_steps then
      reported_steps = steps
      tell("steps " .. steps)
    end
  elseif steps > run.limit or debug.getinfo(run.depth, "l") then
    tell("endless")
    error("This change causes an endless loop")
  end
end, "", STEP)
