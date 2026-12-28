-- Behavioral tests for scripts/squirrels/belt.lua. Exercises the
-- belt mechanics against a live transport
-- belt and rider entity plus real storage, so the ongoing decomposition of the
-- squirrel runtime cannot silently change belt riding, blocking or theft.

local constants = require("scripts.constants")
local belt = require("scripts.squirrels.belt")
local belt_theft = require("scripts.squirrels.belt_theft")
local math2d = require("math2d")
local scene = require("tests.scene")
local squirrels = require("scripts.squirrels.module")
local target_ops = require("scripts.squirrels.target")

local BELT_POS = {x = 220, y = 220}
local surface = scene.surface

describe("squirrels.belt submodule", function()
  local belt_entity ---@type LuaEntity
  local rider ---@type LuaEntity

  before_each(function()
    scene.set_up(BELT_POS)

    belt_entity = surface().create_entity({
      name = "transport-belt",
      position = BELT_POS,
      force = game.forces.player,
      direction = defines.direction.east
    }) --[[@as LuaEntity]]
    assert.is_not_nil(belt_entity)

    local squirrel_force = game.forces[constants.squirrel_force_name] or game.forces.player
    rider = surface().create_entity({
      name = constants.names.squirrel,
      position = {x = BELT_POS.x, y = BELT_POS.y},
      force = squirrel_force
    }) --[[@as LuaEntity]]
    assert.is_not_nil(rider)
  end)

  after_each(scene.tear_down)

  ---@param squirrel_id integer
  ---@return SquirrelRecord
  local function new_record(squirrel_id)
    return ({squirrel_id = squirrel_id, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
  end

  -- The time that a squirrel needs to ride along this number of belts.
  ---@param belts number
  ---@return integer
  local function ride_ticks(belts)
    return math.floor(belts / prototypes.entity["transport-belt"].belt_speed)
  end

  ---@return MapPosition.struct
  local function rider_position()
    return rider.position --[[@as MapPosition.struct]]
  end

  ---@param name string
  ---@param position MapPosition
  ---@return LuaEntity
  local function place_eastward(name, position)
    return surface().create_entity({
      name = name, position = position, direction = defines.direction.east, force = "player"
    }) --[[@as LuaEntity]]
  end

  it("begins a belt ride: blocks the belt, registers the rider, records the ride", function()
    local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]

    belt.begin_belt_ride(record, rider, belt_entity, 100)

    assert.is_not_nil(record.belt_ride)
    assert.is_true(storage.squirrel_active_belt_riders[1])
    assert.is_false(belt_entity.active)
    assert.equal("belt", record.target.target_type)
  end)

  it("clears a belt ride: releases the block and deregisters the rider", function()
    local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
    belt.begin_belt_ride(record, rider, belt_entity, 100)

    local function total_blocks()
      local total = 0
      for _, count in pairs(storage.squirrel_belt_block_counts) do
        total = total + count
      end
      return total
    end

    assert.equal(1, total_blocks())

    belt.clear_belt_ride(record)

    assert.is_nil(record.belt_ride)
    assert.is_nil(storage.squirrel_active_belt_riders[1])
    -- The block count is the deterministic contract. (belt_entity.active toggles
    -- back to true here too, but Factorio only reflects that on the next tick,
    -- and begin/clear run on the same tick in this test.)
    assert.equal(0, total_blocks())
  end)

  it("removes items from a belt transport line", function()
    local line = belt_entity.get_transport_line(defines.transport_line.left_line)
    line.insert_at_back({name = constants.names.nut, count = 1})

    local removed = belt.remove_belt_item(belt_entity, constants.names.nut, 1)

    assert.is_true(removed >= 1)
  end)

  it("takes the item that it looks for, not another item that comes first", function()
    local left = belt_entity.get_transport_line(defines.transport_line.left_line)
    local right = belt_entity.get_transport_line(defines.transport_line.right_line)
    left.insert_at_back({name = "coal", count = 1})
    right.insert_at_back({name = "iron-plate", count = 1})

    assert.equal(1, belt.remove_belt_item(belt_entity, "iron-plate", 1))

    assert.equal(1, left.get_item_count("coal"))
    assert.equal(0, right.get_item_count("iron-plate"))
  end)

  it("starts no ride on a belt that is gone", function()
    local record = new_record(1)
    belt_entity.destroy()

    belt.begin_belt_ride(record, rider, belt_entity, 100)

    assert.is_nil(record.belt_ride)
    assert.same({}, storage.squirrel_active_belt_riders)
  end)

  it("does not move a squirrel without a ride", function()
    local before = rider_position()

    assert.is_false(belt.advance_belt_ride(new_record(1), rider, 110))

    assert.same(before, rider_position())
  end)

  for direction, ahead in pairs({north = {0, -1}, east = {1, 0}, south = {0, 1}, west = {-1, 0}}) do
    it("moves steadily along a belt to the " .. direction, function()
      belt_entity.direction = defines.direction[direction]
      local record = new_record(1)
      belt.begin_belt_ride(record, rider, belt_entity, 100)

      local step = ride_ticks(0.25)
      for tick = 100 + step, 100 + 3 * step, step do
        local before = rider_position()
        assert.is_true(belt.advance_belt_ride(record, rider, tick))
        local after = rider_position()
        local x, y = after.x - before.x, after.y - before.y
        assert.is_true(x * ahead[1] + y * ahead[2] > 0, "forward at tick " .. tick)
        assert.equal(0, x * ahead[2] + y * ahead[1], "sideways at tick " .. tick)
      end
      assert.equal(belt_entity, record.belt_ride.belt.entity)
    end)
  end

  it("gets equally far over several belts in one long step and in many short steps", function()
    local last_belt = belt_entity
    for index = 1, 5 do
      last_belt = place_eastward("transport-belt", {x = BELT_POS.x + index, y = BELT_POS.y})
    end

    local duration = ride_ticks(2.7)

    ---@param ticks_per_step integer
    ---@return LuaEntity
    ---@return MapPosition.struct
    local function ride(ticks_per_step)
      local record = new_record(1)
      belt.begin_belt_ride(record, rider, belt_entity, 100)
      for tick = 100 + ticks_per_step, 100 + duration, ticks_per_step do
        belt.advance_belt_ride(record, rider, tick)
      end
      return record.belt_ride.belt.entity, rider_position()
    end

    local belt_after_short_steps, short_steps = ride(1)
    local belt_after_long_step, long_step = ride(duration)

    assert.is_true(short_steps.x > belt_entity.position.x + 1)
    assert.are_not.equal(last_belt, belt_after_short_steps)
    assert.equal(belt_after_short_steps, belt_after_long_step)
    assert.is_true(math.abs(short_steps.x - long_step.x) < 0.01)
    assert.equal(short_steps.y, long_step.y)
  end)

  it("keeps the item, the count, and the line of the target on the next belt", function()
    local next_belt = place_eastward("transport-belt", {x = BELT_POS.x + 1, y = BELT_POS.y})
    local record = new_record(1)
    record.target = target_ops.serialize_target(belt_entity, "belt", "iron-plate", 3)
    record.target.line_index = 2
    belt.begin_belt_ride(record, rider, belt_entity, 100)

    belt.advance_belt_ride(record, rider, 100 + ride_ticks(1.4))

    assert.equal(next_belt, record.target.entity)
    assert.equal("iron-plate", record.target.item_name)
    assert.equal(3, record.target.count)
    assert.equal(2, record.target.line_index)
  end)

  for half, line_index in pairs({left = 2, right = 4}) do
    it("stays on the " .. half .. " half from one splitter to the next", function()
      belt_entity.destroy()
      local splitter = place_eastward("splitter", BELT_POS)
      local next_splitter = place_eastward("splitter", {x = BELT_POS.x + 1, y = BELT_POS.y})
      local record = new_record(1)
      record.target.line_index = line_index
      belt.begin_belt_ride(record, rider, splitter, 100)
      local y_before = rider_position().y

      belt.advance_belt_ride(record, rider, 100 + ride_ticks(1.4))

      assert.equal(next_splitter, record.belt_ride.belt.entity)
      assert.equal(y_before, rider_position().y)
    end)
  end

  for name, change in pairs({
    ["roams"] = function(record) record.mode = "roam" end,
    ["walks to a target"] = function(record) record.mode = "approach" end,
    ["wants a chest"] = function(record) record.target.target_type = "chest" end,
    ["is gone"] = function(record) record.entity.destroy() end
  } --[[@as table<string, fun(record: SquirrelRecord)>]]) do
    it("ends the ride when the squirrel " .. name, function()
      local record = new_record(1)
      record.entity = rider
      record.mode = "blocking"
      storage.squirrels[1] = record
      belt.begin_belt_ride(record, rider, belt_entity, 100)
      belt.advance_active_belt_riders(105)
      assert.is_not_nil(record.belt_ride)

      change(record)
      belt.advance_active_belt_riders(110)

      assert.is_nil(record.belt_ride)
      assert.same({}, storage.squirrel_active_belt_riders)
      assert.same({}, storage.squirrel_belt_block_counts)
    end)
  end

  it("ends the ride when the belt is no longer valid", function()
    local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
    belt.begin_belt_ride(record, rider, belt_entity, 100)
    belt_entity.destroy()

    local advanced = belt.advance_belt_ride(record, rider, 110)

    assert.is_false(advanced)
    assert.is_nil(record.belt_ride)
  end)

  describe("with two squirrels on one belt", function()
    local second_rider ---@type LuaEntity
    local records ---@type SquirrelRecord[]

    before_each(function()
      second_rider = surface().create_entity({
        name = constants.names.squirrel,
        position = BELT_POS,
        force = game.forces[constants.squirrel_force_name] or game.forces.player
      }) --[[@as LuaEntity]]
      records = {}
      for id, entity in ipairs({rider, second_rider}) do
        records[id] = ({squirrel_id = id, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
        storage.squirrels[id] = records[id]
        belt.begin_belt_ride(records[id], entity, belt_entity, 100)
      end
      assert.same({[tostring(belt_entity.unit_number)] = 2}, storage.squirrel_belt_block_counts)
    end)

    it("keeps the count through the cleanup until the last squirrel leaves", function()
      local key = tostring(belt_entity.unit_number)

      belt.forget_unused_belt_blocks()
      assert.same({[key] = 2}, storage.squirrel_belt_block_counts)

      belt.clear_belt_ride(records[1])
      belt.forget_unused_belt_blocks()
      assert.same({[key] = 1}, storage.squirrel_belt_block_counts)

      belt.clear_belt_ride(records[2])
      assert.same({}, storage.squirrel_belt_block_counts)
    end)

    it("forgets the count when the belt is gone", function()
      belt_entity.destroy()

      belt.clear_belt_ride(records[1])
      assert.same({}, storage.squirrel_belt_block_counts)

      belt.clear_belt_ride(records[2])
      assert.same({}, storage.squirrel_belt_block_counts)
    end)

    it("keeps the count of a new belt on the same tile", function()
      belt_entity.destroy()
      belt_entity = surface().create_entity({
        name = "transport-belt",
        position = BELT_POS,
        force = game.forces.player,
        direction = defines.direction.east
      }) --[[@as LuaEntity]]
      belt.clear_belt_ride(records[2])
      belt.begin_belt_ride(records[2], second_rider, belt_entity, 110)

      belt.clear_belt_ride(records[1])

      assert.same({[tostring(belt_entity.unit_number)] = 1}, storage.squirrel_belt_block_counts)
    end)
  end)

  it("forgets the count of a replaced belt when the squirrel rides on to the next belt", function()
    belt_entity.destroy()
    local belts = {} ---@type LuaEntity[]
    for index = 1, 2 do
      belts[index] = surface().create_entity({
        name = "transport-belt",
        position = {x = BELT_POS.x + index - 1, y = BELT_POS.y},
        force = game.forces.player,
        direction = defines.direction.east
      }) --[[@as LuaEntity]]
    end
    local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
    belt.begin_belt_ride(record, rider, belts[1], 100)
    belts[1].destroy()
    belt_entity = surface().create_entity({
      name = "transport-belt",
      position = BELT_POS,
      force = game.forces.player,
      direction = defines.direction.east
    }) --[[@as LuaEntity]]

    belt.advance_belt_ride(record, rider, 130)

    assert.equal(belts[2], record.belt_ride.belt.entity)
    assert.same({[tostring(belts[2].unit_number)] = 1}, storage.squirrel_belt_block_counts)
  end)

  describe("on an underground belt", function()
    local entrance ---@type LuaEntity?
    local exit ---@type LuaEntity?

    before_each(function()
      belt_entity.destroy()
      entrance = surface().create_entity({
        name = "underground-belt",
        position = BELT_POS,
        force = game.forces.player,
        direction = defines.direction.east,
        type = "input"
      })
      exit = surface().create_entity({
        name = "underground-belt",
        position = {x = BELT_POS.x + 4, y = BELT_POS.y},
        force = game.forces.player,
        direction = defines.direction.east,
        type = "output"
      })
      assert.is_not_nil(entrance)
      assert.is_not_nil(exit)
    end)

    it("carries the rider from the entrance to the exit", function()
      local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
      belt.begin_belt_ride(record, rider, entrance, 100)

      belt.advance_belt_ride(record, rider, 100 + ride_ticks(3))
      assert.equal(entrance, record.belt_ride.belt.entity)
      belt.advance_belt_ride(record, rider, 100 + ride_ticks(4.5))

      assert.equal(exit, record.belt_ride.belt.entity)
    end)

    it("lets a rider that leaves the tunnel come out at the entrance", function()
      ---@cast entrance -?
      local record = new_record(1)
      record.entity = rider
      belt.begin_belt_ride(record, rider, entrance, 100)
      belt.advance_belt_ride(record, rider, 100 + ride_ticks(2))
      assert.is_true(rider_position().x > BELT_POS.x + 1)

      belt.clear_belt_ride(record)

      assert.same(entrance.position, rider_position())
    end)

    it("lets a rider in the tunnel come out where the entrance was", function()
      ---@cast entrance -?
      local record = new_record(1)
      record.entity = rider
      belt.begin_belt_ride(record, rider, entrance, 100)
      belt.advance_belt_ride(record, rider, 100 + ride_ticks(2))
      local entrance_position = entrance.position
      entrance.destroy()

      assert.is_false(belt.advance_belt_ride(record, rider, 100 + ride_ticks(2.1)))

      assert.same(entrance_position, rider_position())
    end)

    for line_index, lane in ipairs({"left", "right"}) do
      it("leaves a rider on the " .. lane .. " lane where it is when it is not in the tunnel", function()
        local record = new_record(1)
        record.entity = rider
        record.target.line_index = line_index
        belt.begin_belt_ride(record, rider, entrance, 100)
        local before = rider_position()

        belt.clear_belt_ride(record)

        assert.same(before, rider_position())
      end)
    end

    it("keeps the rider at an exit that leads nowhere", function()
      local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
      belt.begin_belt_ride(record, rider, exit, 100)

      belt.advance_belt_ride(record, rider, 130)

      assert.equal(exit, record.belt_ride.belt.entity)
    end)
  end)

  ---@param ridden LuaEntity
  local function expect_squirrel_stays_at_the_end(ridden)
    local record = new_record(1)
    belt.begin_belt_ride(record, rider, ridden, 100)

    for tick = 101, 100 + ride_ticks(3) do
      belt.advance_belt_ride(record, rider, tick)
    end

    assert.equal(ridden, record.belt_ride.belt.entity)
    local line_end = ridden.get_line_item_position(1 --[[@as defines.transport_line]], constants.squirrel_belt_ride_edge_distance)
    assert.is_true(math2d.position.distance(line_end, rider_position()) < 0.01)
  end

  it("passes a splitter at the speed of the belt", function()
    place_eastward("splitter", {x = BELT_POS.x + 1, y = BELT_POS.y + 0.5})
    place_eastward("transport-belt", {x = BELT_POS.x + 2, y = BELT_POS.y})
    local record = new_record(1)
    belt.begin_belt_ride(record, rider, belt_entity, 100)
    local start = rider_position().x

    belt.advance_belt_ride(record, rider, 100 + ride_ticks(2))

    assert.is_true(math.abs(rider_position().x - start - 2) < 0.02, "moved " .. rider_position().x - start .. " tiles")
  end)

  it("leaves a squirrel on the right half of a splitter where it is when the ride ends", function()
    belt_entity.destroy()
    local record = new_record(1)
    record.entity = rider
    record.target.line_index = 3
    belt.begin_belt_ride(record, rider, place_eastward("splitter", BELT_POS), 100)
    local before = rider_position()

    belt.clear_belt_ride(record)

    assert.same(before, rider_position())
  end)

  for name, course in pairs({
    ["to the east"] = {from = defines.direction.south, to = defines.direction.east, before = {x = 0, y = -1}, behind = {x = -1, y = 0}},
    ["to the south"] = {from = defines.direction.east, to = defines.direction.south, before = {x = -1, y = 0}, behind = {x = 0, y = -1}}
  }) do
    it("enters a belt " .. name .. " from the side near its middle", function()
      belt_entity.destroy()
      ---@param offset MapPosition.struct
      ---@param direction defines.direction
      ---@return LuaEntity
      local function place(offset, direction)
        return surface().create_entity({
          name = "transport-belt", position = {x = BELT_POS.x + offset.x, y = BELT_POS.y + offset.y}, direction = direction, force = "player"
        }) --[[@as LuaEntity]]
      end
      place(course.behind, course.to)
      local crossed = place({x = 0, y = 0}, course.to)
      local record = new_record(1)
      belt.begin_belt_ride(record, rider, place(course.before, course.from), 100)

      belt.advance_belt_ride(record, rider, 100 + ride_ticks(0.9))

      assert.equal(crossed, record.belt_ride.belt.entity)
      local remaining = record.belt_ride.remaining
      assert.is_true(remaining > 0.2 and remaining < 0.8, remaining .. " tiles before the end")
    end)
  end

  it("holds the squirrel near the end of a belt that leads nowhere", function()
    expect_squirrel_stays_at_the_end(belt_entity)
  end)

  it("holds the squirrel near the end of a belt that leads into a loader", function()
    local loader = surface().create_entity({
      name = "loader", position = {x = BELT_POS.x + 1.5, y = BELT_POS.y}, direction = defines.direction.east, type = "input", force = "player"
    })
    assert.equal(loader, belt_entity.belt_neighbours.outputs[1])

    expect_squirrel_stays_at_the_end(belt_entity)
  end)

  it("holds the squirrel at the entrance of an underground belt without an exit", function()
    belt_entity.destroy()
    expect_squirrel_stays_at_the_end(surface().create_entity({
      name = "underground-belt", position = BELT_POS, direction = defines.direction.east, type = "input", force = "player"
    }) --[[@as LuaEntity]])
  end)

  -- Each case is a ride as an older version stored it, and the line that continues it.
  for name, case in pairs({
    ["a belt"] = {belt = "transport-belt", line_index = 2, half_offset = 0, line_after = 2},
    ["the belt after a splitter"] = {belt = "transport-belt", line_index = 3, half_offset = 0, line_after = 1},
    ["the left half of a splitter"] = {belt = "splitter", line_index = 6, half_offset = -0.5, line_after = 2},
    ["the right half of a splitter"] = {belt = "splitter", line_index = 1, half_offset = 0.5, line_after = 3},
    ["a splitter, without its half"] = {belt = "splitter", line_index = 2, line_after = 2}
  }) do
    it("continues a ride from an old save on " .. name, function()
      belt_entity.destroy()
      belt_entity = place_eastward(case.belt, BELT_POS)
      local record = new_record(1)
      record.belt_ride = ({
        belt = target_ops.serialize_target(belt_entity, "belt", nil, 1),
        line_index = case.line_index,
        half_offset = case.half_offset,
        progress = 0.2,
        last_tick = 100
      } --[[@as any]]) --[[@as BeltRide]]
      storage.squirrels[1] = record
      storage.squirrels[2] = new_record(2)

      belt.convert_old_rides()
      -- A second run changes nothing.
      belt.convert_old_rides()

      assert.is_true(math.abs(record.belt_ride.remaining - 0.3) < 0.001)
      record.belt_ride.remaining = nil
      assert.same({belt = record.belt_ride.belt, line_index = case.line_after, last_tick = 100}, record.belt_ride)
      assert.is_nil(storage.squirrels[2].belt_ride)
    end)
  end

  it("prunes active-rider entries that no longer have a record", function()
    storage.squirrel_active_belt_riders[999] = true

    belt.advance_active_belt_riders(200)

    assert.is_nil(storage.squirrel_active_belt_riders[999])
  end)
end)

-- The squirrel rides in the real game loop, and the tests look at it in every tick.
tags("slow_belts")
describe("squirrels.belt ride in the game loop", function()
  local player_position ---@type MapPosition

  before_each(function()
    scene.set_up(BELT_POS)
    local player = game.players[1]
    player_position = player.position
    player.teleport({x = BELT_POS.x - 12, y = BELT_POS.y}, surface())
  end)

  after_each(function()
    scene.tear_down()
    game.players[1].teleport(player_position, surface())
  end)

  local EAST, NORTH, SOUTH = defines.direction.east, defines.direction.north, defines.direction.south

  ---@class CourseBelt
  ---@field [1] number how far east of the start it lies
  ---@field [2] number how far south of the start it lies
  ---@field direction defines.direction
  ---@field name string?
  ---@field type "input"|"output"?

  -- Places the belts and puts a squirrel onto the first one.
  ---@param course CourseBelt[]
  ---@param line_index integer
  ---@return SquirrelRecord
  ---@return LuaEntity[]
  local function start_ride(course, line_index)
    local belts = {} ---@type LuaEntity[]
    for index, part in ipairs(course) do
      belts[index] = surface().create_entity({
        name = part.name or "transport-belt",
        position = {x = BELT_POS.x + part[1], y = BELT_POS.y + part[2]},
        direction = part.direction,
        type = part.type,
        force = "player"
      }) --[[@as LuaEntity]]
    end
    local squirrel_id = squirrels.debug_spawn_squirrel(surface().index, {x = BELT_POS.x, y = BELT_POS.y + 2}, game.tick)
    local record = storage.squirrels[squirrel_id]
    record.intent = "inspect"
    record.target = target_ops.serialize_target(belts[1], "belt", "iron-plate", 1) --[[@as SquirrelTarget]]
    record.target.line_index = line_index
    belt_theft.start_belt_block(record, record.entity, belts[1] --[[@as LuaEntity]], game.tick)
    return record, belts
  end

  -- Calls check in every tick with the way that the squirrel moved, until it rests on the last belt.
  ---@param record SquirrelRecord
  ---@param last_belt LuaEntity
  ---@param check fun(moved: number, belt: LuaEntity)
  ---@param on_finished fun()?
  local function watch_ride(record, last_belt, check, on_finished)
    async(constants.squirrel_belt_inspect_duration)
    local before = record.entity.position
    on_tick(function()
      local position = record.entity.position
      local moved = math2d.position.distance(before, position)
      local belt_under_squirrel = record.belt_ride.belt.entity
      check(moved, belt_under_squirrel)
      before = position
      if belt_under_squirrel == last_belt and moved == 0 then
        if on_finished then
          on_finished()
        end
        done()
      end
    end)
  end

  -- Positions in the game are multiples of 1/256, so a step can be a little longer than the way.
  local ROUNDING = 0.01

  ---@param course CourseBelt[]
  ---@param name string
  ---@return CourseBelt[]
  local function with_belts(course, name)
    local result = {}
    for index, part in ipairs(course) do
      result[index] = {part[1], part[2], direction = part.direction, name = name}
    end
    return result
  end

  local LEFT_CURVE = {{0, 0, direction = EAST}, {1, 0, direction = NORTH}, {1, -1, direction = NORTH}, {1, -2, direction = NORTH}}
  local RIGHT_CURVE = {{0, 0, direction = EAST}, {1, 0, direction = SOUTH}, {1, 1, direction = SOUTH}, {1, 2, direction = SOUTH}}

  for name, course in pairs({
    ["straight belts"] = {{0, 0, direction = EAST}, {1, 0, direction = EAST}, {2, 0, direction = EAST}, {3, 0, direction = EAST}},
    ["a curve to the left"] = LEFT_CURVE,
    ["a curve to the right"] = RIGHT_CURVE,
    ["fast belts with a curve"] = with_belts(LEFT_CURVE, "fast-transport-belt"),
    ["express belts with a curve"] = with_belts(RIGHT_CURVE, "express-transport-belt"),
    ["belts that become faster"] = {
      {0, 0, direction = EAST}, {1, 0, direction = EAST},
      {2, 0, direction = EAST, name = "express-transport-belt"}, {3, 0, direction = EAST, name = "express-transport-belt"}
    },
    ["an underground belt"] = {
      {0, 0, direction = EAST}, {1, 0, direction = EAST, name = "underground-belt", type = "input"},
      {4, 0, direction = EAST, name = "underground-belt", type = "output"}, {5, 0, direction = EAST}
    }
  } --[[@as table<string, CourseBelt[]>]]) do
    for line_index, lane in ipairs({"left", "right"}) do
      it("moves smoothly beside an item over " .. name .. " on the " .. lane .. " lane", function()
        local record, belts = start_ride(course, line_index)
        local line = belts[1].get_transport_line(line_index --[[@as defines.transport_line]])
        assert.is_true(line.insert_at(1 - constants.squirrel_belt_ride_edge_distance, {name = "iron-plate", count = 1}))

        ---@return MapPosition?
        local function item_position()
          for _, part in ipairs(belts) do
            for index = 1, part.get_max_transport_line_index() do
              local part_line = part.get_transport_line(index --[[@as defines.transport_line]])
              if #part_line > 0 then
                local _, position = part_line.get_item_position(1)
                return position
              end
            end
          end
        end

        watch_ride(record, belts[#belts], function(moved, belt_under_squirrel)
          local speed = belt_under_squirrel.prototype.belt_speed --[[@as number]]
          assert.is_true(moved <= speed + ROUNDING, "moved " .. moved .. " tiles in one tick")
          local distance = math2d.position.distance(record.entity.position, item_position() --[[@as MapPosition]])
          local is_at_end = belt_under_squirrel == belts[#belts] and record.belt_ride.remaining < 0.2
          -- At the end, only the item goes on to the edge.
          assert.is_true(distance < (is_at_end and 0.2 or 0.11), distance .. " tiles away from the item")
        end)
      end)
    end
  end

  for name, case in pairs({
    ["through a splitter on its half"] = {
      line_index = 1, line_after = 1,
      {0, 0, direction = EAST}, {1, 0.5, direction = EAST, name = "splitter"},
      {2, 1, direction = EAST}, {2, 0, direction = EAST}
    },
    ["through a splitter to the only half that leads on"] = {
      line_index = 1, line_after = 1,
      {0, 0, direction = EAST}, {1, 0.5, direction = EAST, name = "splitter"}, {2, 1, direction = EAST}
    },
    ["into the side of another belt"] = {
      line_index = 2, line_after = 2,
      {0, 0, direction = EAST}, {1, -1, direction = SOUTH}, {1, 0, direction = SOUTH}, {1, 1, direction = SOUTH}
    }
  }) do
    it("moves without a jump " .. name, function()
      local record, belts = start_ride(case, case.line_index)
      local last_belt = belts[#belts]

      watch_ride(record, last_belt, function(moved, belt_under_squirrel)
        -- Between two steps of the ride, the game also carries the squirrel along with the belt.
        local limit = belt_under_squirrel.prototype.belt_speed * (constants.squirrel_belt_ride_catch_up + 1) + ROUNDING
        assert.is_true(moved <= limit, "moved " .. moved .. " tiles in one tick")
      end, function()
        local place = last_belt.get_line_item_position(case.line_after --[[@as defines.transport_line]], constants.squirrel_belt_ride_edge_distance)
        assert.is_true(math2d.position.distance(place, record.entity.position) < ROUNDING)
      end)
    end)
  end

  it("stops while a circuit condition stops the belt, and rides on without a jump", function()
    local record, belts = start_ride({{0, 0, direction = EAST}, {1, 0, direction = EAST}, {2, 0, direction = EAST}}, 1)
    local stopped_belt = belts[2] --[[@as LuaEntity]]
    local combinator = surface().create_entity({
      name = "constant-combinator", position = {x = BELT_POS.x + 1, y = BELT_POS.y + 3}, force = "player"
    }) --[[@as LuaEntity]]
    local red = defines.wire_connector_id.circuit_red
    local belt_connector = stopped_belt.get_wire_connector(red, true) --[[@as LuaWireConnector]]
    assert.is_true(belt_connector.connect_to(combinator.get_wire_connector(red, true) --[[@as LuaWireConnector]]))
    local behavior = stopped_belt.get_or_create_control_behavior() --[[@as LuaTransportBeltControlBehavior]]
    behavior.circuit_condition = {comparator = ">", first_signal = {type = "virtual", name = "signal-A"}, constant = 0}
    behavior.circuit_enable_disable = true

    ---@return MapPosition
    local function squirrel_position()
      return record.entity.position
    end

    async(200)
    after_ticks(60, function()
      local place = squirrel_position()
      assert.equal(stopped_belt, record.belt_ride.belt.entity)

      after_ticks(30, function()
        assert.same(place, squirrel_position())
        behavior.circuit_enable_disable = false

        watch_ride(record, belts[3] --[[@as LuaEntity]], function(moved)
          assert.is_true(moved <= stopped_belt.prototype.belt_speed + ROUNDING, "moved " .. moved .. " tiles in one tick")
        end)
      end)
    end)
  end)
end)
