-- Behavioral tests for scripts/squirrels/roam.lua. Exercises the deterministic
-- roam/excursion distance math, the home-distance clamp, and the state-scaled
-- idle pause so decomposition cannot silently change wandering behavior.

local roam_ops = require("scripts.squirrels.roam")
local constants = require("scripts.constants")
local field = require("tests.squirrels.field")
local math2d = require("math2d")

local HOME = {x = 40, y = -25}
local FAR_AWAY = 1000
local STATES = {"calm", "curious", "mischievous", "agitated", "grieving"} ---@type SquirrelState[]

---@param squirrel_id integer
---@param roam_step integer
---@param state SquirrelState?
---@return SquirrelRecord
local function squirrel(squirrel_id, roam_step, state)
  return ({squirrel_id = squirrel_id, roam_step = roam_step, state = state, home_position = HOME}) --[[@as SquirrelRecord]]
end

-- Calls check with the lowest and the highest value of each group: first of some steps in a row of one
-- squirrel, for many squirrels, then of some squirrels with neighbouring numbers that do the same step.
---@param value_of fun(squirrel_id: integer, roam_step: integer): number
---@param check fun(lowest: number, highest: number, group: string)
---@param group_size integer? 20 when it is missing
local function check_groups(value_of, check, group_size)
  for fixed = 1, 200 do
    local steps, squirrels = {}, {}
    for i = 1, group_size or 20 do
      steps[i] = value_of(fixed, i)
      squirrels[i] = value_of(i, fixed)
    end
    check(math.min(table.unpack(steps)), math.max(table.unpack(steps)), "steps of squirrel " .. fixed)
    check(math.min(table.unpack(squirrels)), math.max(table.unpack(squirrels)), "squirrels in step " .. fixed)
  end
end

-- Both short and long distances occur, and none is outside of the limits.
---@param distance_of fun(squirrel_id: integer, roam_step: integer): number
---@param shortest number
---@param longest number
local function assert_varied_distances(distance_of, shortest, longest)
  local quarter = (longest - shortest) / 4
  check_groups(distance_of, function(lowest, highest, group)
    assert.is_true(lowest >= shortest and highest <= longest, group .. ": outside of the limits")
    assert.is_true(lowest < shortest + quarter, group .. ": no short distance")
    assert.is_true(highest > longest - quarter, group .. ": no long distance")
  end)
end

describe("squirrels.roam submodule", function()
  it("keeps roam step distance within the configured band", function()
    for id = 1, 25 do
      local record = ({squirrel_id = id, roam_step = id * 3}) --[[@as SquirrelRecord]]
      local distance = roam_ops.roam_step_distance(record)
      assert.is_true(distance >= constants.squirrel_roam_step_min_distance)
      assert.is_true(distance <= constants.squirrel_roam_step_max_distance)
    end
  end)

  it("is deterministic for the same squirrel id and roam step", function()
    local a = roam_ops.roam_step_distance(({squirrel_id = 7, roam_step = 4}) --[[@as SquirrelRecord]])
    local b = roam_ops.roam_step_distance(({squirrel_id = 7, roam_step = 4}) --[[@as SquirrelRecord]])
    assert.equal(a, b)
  end)

  it("pushes excursion distance further for more agitated states", function()
    local record = ({squirrel_id = 3, roam_step = 2}) --[[@as SquirrelRecord]]
    local calm = roam_ops.excursion_step_distance(record, "calm")
    assert.equal(calm + 0.4, roam_ops.excursion_step_distance(record, "mischievous"))
    assert.equal(calm + 0.75, roam_ops.excursion_step_distance(record, "agitated"))
    assert.equal(calm + 1.25, roam_ops.excursion_step_distance(record, "grieving"))
  end)

  it("clamps an unbounded destination back toward home", function()
    local record = ({
      squirrel_id = 9,
      roam_step = 5,
      home_position = {x = 0, y = 0}
    }) --[[@as SquirrelRecord]]
    local allowed = 6
    local destination = roam_ops.bounded_roam_destination(record, nil, allowed, nil, "calm")
    local home_distance = math2d.position.distance(destination, record.home_position)
    assert.is_true(home_distance <= allowed + 0.0001)
  end)

  it("aims an excursion toward a preferred target direction", function()
    local record = ({
      squirrel_id = 2,
      roam_step = 1,
      home_position = {x = 0, y = 0}
    }) --[[@as SquirrelRecord]]
    -- A far preferred target to the east should bias the destination east of home.
    local destination = roam_ops.bounded_roam_destination(
      record, nil, constants.squirrel_home_wander_distance, {x = 100, y = 0}, "calm"
    )
    assert.is_true(destination.x > 0)
  end)

  it("scales the idle pause by mood, calmer squirrels resting longest", function()
    local base = ({squirrel_id = 4, roam_step = 6}) --[[@as SquirrelRecord]]
    ---@param state SquirrelState
    ---@return integer
    local function pause(state)
      base.state = state
      return roam_ops.idle_pause_duration(base)
    end
    assert.is_true(pause("calm") > pause("curious"))
    assert.is_true(pause("curious") > pause("mischievous"))
    assert.is_true(pause("mischievous") > pause("agitated"))
  end)

  it("mixes short and long roam steps within the limits", function()
    assert_varied_distances(function(squirrel_id, roam_step)
      return roam_ops.roam_step_distance(squirrel(squirrel_id, roam_step))
    end, constants.squirrel_roam_step_min_distance, constants.squirrel_roam_step_max_distance)
  end)

  it("mixes short and long excursion steps within the limits", function()
    assert_varied_distances(function(squirrel_id, roam_step)
      return roam_ops.excursion_step_distance(squirrel(squirrel_id, roam_step), "calm")
    end, constants.squirrel_excursion_step_min_distance, constants.squirrel_excursion_step_max_distance)
  end)

  it("roams in all directions", function()
    for _, axis in ipairs({"x", "y"}) do
      check_groups(function(squirrel_id, roam_step)
        local record = squirrel(squirrel_id, roam_step)
        local destination = roam_ops.bounded_roam_destination(record, nil, FAR_AWAY, nil, "calm")
        return (destination[axis] - HOME[axis]) / math2d.position.distance(destination, HOME)
      end, function(lowest, highest, group)
        assert.is_true(lowest < -0.5 and highest > 0.5, group .. ": only one direction on " .. axis)
      end)
    end
  end)

  it("walks roughly towards a target, sometimes left and sometimes right of the straight line", function()
    local target = {x = HOME.x + 100, y = HOME.y}
    check_groups(function(squirrel_id, roam_step)
      local record = squirrel(squirrel_id, roam_step)
      local destination = roam_ops.bounded_roam_destination(record, nil, FAR_AWAY, target, "calm")
      local sideways = destination.y - HOME.y
      assert.is_true(destination.x - HOME.x > math.abs(sideways), "not towards the target")
      return sideways
    end, function(lowest, highest, group)
      assert.is_true(lowest < 0 and highest > 0, group .. ": always on the same side")
    end)
  end)

  it("varies the pause without leaving the limits", function()
    local limit_ratio = constants.squirrel_idle_pause_max / constants.squirrel_idle_pause_min
    check_groups(function(squirrel_id, roam_step)
      return roam_ops.idle_pause_duration(squirrel(squirrel_id, roam_step, "calm"))
    end, function(shortest, longest, group)
      assert.is_true(shortest >= constants.squirrel_idle_pause_min, group .. ": pause too short")
      assert.is_true(longest / shortest <= limit_ratio, group .. ": pauses too different")
      assert.is_true(longest / shortest > (1 + limit_ratio) / 2, group .. ": pauses too similar")
    end, 100)
  end)

  it("lets only an upset squirrel leave before the shortest normal pause ends", function()
    for _, state in ipairs(STATES) do
      local upset = state == "agitated" or state == "grieving"
      local shortest, longest = math.huge, 0
      for roam_step = 1, 400 do
        local pause = roam_ops.idle_pause_duration(squirrel(1, roam_step, state))
        shortest, longest = math.min(shortest, pause), math.max(longest, pause)
      end
      assert.equal(upset, shortest < constants.squirrel_idle_pause_min, state)
      assert.equal(not upset, longest > constants.squirrel_idle_pause_max, state)
    end
  end)

  describe("far from home", function()
    before_each(field.set_up)
    after_each(field.tear_down)

    for side, offset in pairs({
      east = {x = 20, y = 0},
      west = {x = -20, y = 0},
      south = {x = 0, y = 20},
      north = {x = 0, y = -20}
    }) do
      it("walks back to the " .. side .. " edge of the area around its home", function()
        local home, limit = field.CENTER, constants.squirrel_home_wander_distance
        local record = field.spawn_squirrel(field.at(offset.x, offset.y), home)

        local destination = roam_ops.bounded_roam_destination(record, record.entity, limit, nil, "calm")

        local edge = {x = home.x + offset.x * limit / 20, y = home.y + offset.y * limit / 20}
        assert.is_true(math.abs(math2d.position.distance(destination, home) - limit) < 0.01)
        assert.is_true(math2d.position.distance(destination, edge) < limit / 2)
      end)
    end
  end)
end)
