-- Behavioral tests for scripts/squirrel_steps.lua: which squirrel flees when the engineer steps near it.
-- runtime_test.lua checks that a step of the engineer gets here.

local scene = require("tests.scene")
local squirrel_steps = require("scripts.squirrel_steps")
local squirrels = require("scripts.squirrels.module")

local ORIGIN = {x = 5200, y = -5200}
local surface = scene.surface

---@return LuaPlayer
local function player()
  return game.players[1]
end

---@param dx number
---@param dy number
---@return MapPosition.struct
local function at(dx, dy)
  return {x = ORIGIN.x + dx, y = ORIGIN.y + dy}
end

---@param position MapPosition
---@return LuaEntity
---@return integer
local function spawn_squirrel(position)
  local squirrel_id = squirrels.debug_spawn_squirrel(surface().index, position)
  local entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.same(position, entity.position)
  ---@cast squirrel_id -?
  ---@cast entity -?
  return entity, squirrel_id
end

describe("squirrel_steps", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    squirrels.debug_clear_surface(surface().index)
    scene.tear_down()
  end)

  ---@param position MapPosition
  ---@param tick integer?
  local function step_to(position, tick)
    squirrel_steps.step(player(), surface(), position, tick or game.tick)
  end

  ---@param squirrel_id integer
  ---@return boolean
  local function flees(squirrel_id)
    local snapshot = squirrels.snapshot(squirrel_id)
    assert.is_not_nil(snapshot)
    ---@cast snapshot -?
    return snapshot.mode == "flee" and snapshot.feared_player_index == player().index
  end

  for name, offset in pairs({
    east = {x = 0.5, y = 0},
    west = {x = -0.5, y = 0},
    south = {x = 0, y = 0.5},
    north = {x = 0, y = -0.5}
  }) do
    it("lets a squirrel flee from a step beside it to the " .. name, function()
      local _, squirrel_id = spawn_squirrel(at(10 + offset.x, offset.y))

      step_to(at(10, 0))

      assert.is_true(flees(squirrel_id))
      assert.same({}, storage.squirrel_incidents)
    end)
  end

  it("lets a squirrel flee from a step in the opposite quarter of the map", function()
    local position = {x = -ORIGIN.x, y = -ORIGIN.y}
    scene.set_up(position)
    local _, squirrel_id = spawn_squirrel(position)

    step_to(position)

    assert.is_true(flees(squirrel_id))
    assert.same({}, storage.squirrel_incidents)
  end)

  it("lets a squirrel flee from a step diagonally beside it, within the step radius", function()
    local _, squirrel_id = spawn_squirrel(at(10.4375, 0.4375))

    step_to(at(10, 0))

    assert.is_true(flees(squirrel_id))
  end)

  it("lets no squirrel flee when it is outside of the step radius", function()
    local _, south_east = spawn_squirrel(at(10.5, 0.5))
    local _, north_west = spawn_squirrel(at(9.5, -0.5))

    step_to(at(10, 0))

    assert.is_false(flees(south_east))
    assert.is_false(flees(north_west))
    assert.same({}, storage.squirrel_incidents)
  end)

  it("lets only the nearest of three squirrels flee from a step", function()
    local _, east = spawn_squirrel(at(10.5, 0))
    local _, nearest = spawn_squirrel(at(10, 0.25))
    local _, west = spawn_squirrel(at(9.5, 0))

    step_to(at(10, 0))

    assert.is_false(flees(east))
    assert.is_true(flees(nearest))
    assert.is_false(flees(west))
  end)

  it("lets a squirrel react again only when the time after the last step is over", function()
    local _, squirrel_id = spawn_squirrel(at(10, 0))
    local first_tick = game.tick
    local record = storage.squirrels[squirrel_id]
    step_to(at(10, 0), first_tick)
    local first_fear_end = record.fear_until_tick

    step_to(at(10, 0), first_tick + 179)
    assert.equal(first_fear_end, record.fear_until_tick)

    step_to(at(10, 0), first_tick + 180)
    assert.equal(first_fear_end + 180, record.fear_until_tick)
  end)

  it("lets a squirrel react to a step long after the last one", function()
    local _, squirrel_id = spawn_squirrel(at(10, 0))
    local first_tick = game.tick
    local record = storage.squirrels[squirrel_id]
    step_to(at(10, 0), first_tick)
    local first_fear_end = record.fear_until_tick

    step_to(at(10, 0), first_tick + 900)
    assert.equal(first_fear_end + 900, record.fear_until_tick)
  end)
end)
