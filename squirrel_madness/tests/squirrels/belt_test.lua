-- Behavioral tests for scripts/squirrels/belt.lua. Exercises the
-- belt mechanics against a live transport
-- belt and rider entity plus real storage, so the ongoing decomposition of the
-- squirrel runtime cannot silently change belt riding, blocking or theft.

local constants = require("scripts.constants")
local belt = require("scripts.squirrels.belt")
local scene = require("tests.scene")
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
    local progress_per_belt = constants.squirrel_belt_ride_end_progress - constants.squirrel_belt_ride_start_progress
    return math.floor(belts * progress_per_belt / constants.squirrel_belt_ride_speed)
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

      belt.advance_belt_ride(record, rider, 130)

      assert.equal(exit, record.belt_ride.belt.entity)
    end)

    it("keeps the rider at an exit that leads nowhere", function()
      local record = ({squirrel_id = 1, surface_index = surface().index, target = {line_index = 1}}) --[[@as SquirrelRecord]]
      belt.begin_belt_ride(record, rider, exit, 100)

      belt.advance_belt_ride(record, rider, 130)

      assert.equal(exit, record.belt_ride.belt.entity)
    end)
  end)

  it("prunes active-rider entries that no longer have a record", function()
    storage.squirrel_active_belt_riders[999] = true

    belt.advance_active_belt_riders(200)

    assert.is_nil(storage.squirrel_active_belt_riders[999])
  end)
end)
