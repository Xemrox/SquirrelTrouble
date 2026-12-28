-- Behavioral tests for scripts/retaliation/waves.lua: which incidents count, from which nest the revenge comes, and
-- which biters it sends.

local constants = require("scripts.constants")
local waves = require("scripts.retaliation.waves")
local death_scene = require("tests.retaliation.death_scene")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = death_scene.ORIGIN
local player = death_scene.player
local build_nest = death_scene.build_nest
local from_origin = death_scene.from_origin
local new_incident = death_scene.new_incident
local launched_wave_units = death_scene.launched_wave_units
local set_up = death_scene.set_up
local tear_down = death_scene.tear_down

---@return RetaliationState
local function current_state()
  return waves.state(surface().index, player().index)
end

-- Reports one death for each severity, and returns the wave that answers the last one.
---@param ... number
---@return LaunchedWave
local function wave_after(...)
  for _, severity in ipairs({...}) do
    waves.escalate(new_incident({severity = severity}))
  end
  waves.process_waves(game.tick + constants.retaliation_wave_delay)
  local wave = current_state().last_wave
  assert.is_not_nil(wave)
  ---@cast wave -?
  return wave
end

describe("retaliation incidents", function()
  before_each(set_up)
  after_each(tear_down)

  it("adds up the severity of all incidents within the time window", function()
    local first = waves.escalate(new_incident({severity = 2}))
    local second = waves.escalate(new_incident({severity = 3}))

    assert.equal(2, first.retaliation_level)
    assert.equal(5, second.retaliation_level)
    assert.equal(5, current_state().total_severity)
  end)

  it("forgets an incident after the time window, and not before", function()
    local oldest_tick = game.tick - constants.retaliation_window
    waves.escalate(new_incident({incident_id = 1, tick = oldest_tick - 1}))
    waves.escalate(new_incident({incident_id = 2, tick = oldest_tick, severity = 2}))

    local state = current_state()
    assert.equal(1, #state.recent_incidents)
    assert.equal(2, state.recent_incidents[1].incident_id)
    assert.equal(2, state.total_severity)
  end)

  it("still starts a late wave at the end of the time window", function()
    build_nest(from_origin(18, 0))
    waves.escalate(new_incident())

    assert.equal(1, waves.process_waves(game.tick + constants.retaliation_window).launched)
  end)

  it("gives up a wave that did not start within the time window", function()
    build_nest(from_origin(18, 0))
    waves.escalate(new_incident())

    assert.equal(0, waves.process_waves(game.tick + constants.retaliation_window + 1).launched)
    assert.is_nil(current_state().pending_wave)
    assert.is_nil(current_state().last_wave)
  end)

  it("forgets the last wave after the time window, and not before", function()
    build_nest(from_origin(18, 0))
    wave_after(constants.retaliation_death_severity)

    waves.process_waves(game.tick + constants.retaliation_window)
    assert.is_table(current_state().last_wave)

    waves.process_waves(game.tick + constants.retaliation_window + 1)
    assert.is_nil(current_state().last_wave)
  end)
end)

describe("retaliation nests", function()
  before_each(set_up)
  after_each(tear_down)

  for name, side in pairs({west = {-1, 0}, east = {1, 0}, north = {0, -1}, south = {0, 1}}) do
    it("finds a nest in the " .. name .. " only within the search radius", function()
      local radius = constants.retaliation_spawner_search_radius
      scene.set_up(ORIGIN, from_origin(side[1] * radius, side[2] * radius))

      build_nest(from_origin(side[1] * (radius + 8), side[2] * (radius + 8)))
      assert.is_nil(waves.escalate(new_incident()).revenge_source)

      local nest = build_nest(from_origin(side[1] * (radius - 8), side[2] * (radius - 8)))
      assert.same(nest.position, waves.escalate(new_incident()).revenge_source.position)
    end)
  end

  for name, side in pairs({west = -1, east = 1}) do
    it("chooses the nearest nest when it is in the " .. name, function()
      build_nest(from_origin(-side * 24, 0))
      local nearest = build_nest(from_origin(side * 12, 0))
      build_nest(from_origin(side * 24, 0))

      assert.same(nearest.position, waves.escalate(new_incident()).revenge_source.position)
    end)
  end

  it("sends the wave from the chosen nest, also when a nearer one appears before the start", function()
    local chosen = build_nest(from_origin(18, 0))
    waves.escalate(new_incident())
    build_nest(from_origin(-10, 0))

    waves.process_waves(game.tick + constants.retaliation_wave_delay)

    assert.same(chosen.position, current_state().last_wave.source_position)
  end)

  it("sends the wave from another nest when the chosen one is gone", function()
    local chosen = build_nest(from_origin(18, 0))
    local other = build_nest(from_origin(-24, 0))
    waves.escalate(new_incident())
    chosen.destroy()

    assert.equal(1, waves.process_waves(game.tick + constants.retaliation_wave_delay).launched)

    assert.same(other.position, current_state().last_wave.source_position)
  end)

  it("starts no wave without a nest, and does not try again", function()
    waves.escalate(new_incident())

    assert.equal(0, waves.process_waves(game.tick + constants.retaliation_wave_delay).launched)
    assert.equal("no-source", current_state().last_wave.status)
    assert.is_nil(current_state().pending_wave)
  end)
end)

describe("retaliation biters", function()
  local NEST = from_origin(18, 0)
  local evolution_before = 0 ---@type number

  before_each(function()
    set_up()
    build_nest(NEST)
    evolution_before = game.forces.enemy.get_evolution_factor(surface())
    game.forces.enemy.set_evolution_factor(0, surface())
  end)

  after_each(function()
    game.forces.enemy.set_evolution_factor(evolution_before, surface())
    tear_down()
  end)

  for level, unit_name in pairs({
    [3] = "small-biter", [4] = "medium-biter", [6] = "medium-biter", [7] = "big-biter", [9] = "big-biter"
  }) do
    it("sends a " .. unit_name .. " at retaliation level " .. level, function()
      local wave = wave_after(level - 1, 1)

      assert.equal(unit_name, wave.unit_name)
      assert.equal(unit_name, launched_wave_units(current_state())[1].name)
    end)
  end

  for evolution, unit_name in pairs({
    [0.29] = "small-biter", [0.3] = "medium-biter", [0.69] = "medium-biter", [0.7] = "big-biter", [0.9] = "big-biter"
  }) do
    it("sends a " .. unit_name .. " at evolution " .. evolution, function()
      game.forces.enemy.set_evolution_factor(evolution, surface())

      assert.equal(unit_name, wave_after(1).unit_name)
    end)
  end

  it("sends more biters after a more severe incident", function()
    local mild = wave_after(1)
    storage.squirrel_retaliation = {}
    local severe = wave_after(3)

    assert.is_true(severe.unit_count > mild.unit_count)
  end)

  it("sends more biters when there were incidents before", function()
    local first = wave_after(1)
    storage.squirrel_retaliation = {}
    local later = wave_after(2, 1)

    assert.is_true(later.unit_count > first.unit_count)
  end)

  it("counts the severity of the incident more than that of earlier ones", function()
    local mild_after_others = wave_after(4, 1)
    storage.squirrel_retaliation = {}
    local severe = wave_after(3)

    assert.is_true(severe.unit_count > mild_after_others.unit_count)
  end)

  it("sends the largest wave after a very severe incident, on all sides of the nest", function()
    local wave = wave_after(constants.retaliation_wave_max_members * 2)
    assert.equal(constants.retaliation_wave_max_members, wave.unit_count)
    assert.equal(wave.unit_count, #wave.unit_positions)

    -- The middle of all biters is the nest when they stand on all sides of it.
    local sum_x, sum_y = 0, 0 ---@type number, number
    for _, position in ipairs(wave.unit_positions) do
      local dx, dy = position.x - NEST.x, position.y - NEST.y
      local distance = math.sqrt(dx * dx + dy * dy)
      assert.is_true(math.abs(distance - constants.retaliation_wave_spawn_radius) < 2, "distance " .. distance)
      sum_x, sum_y = sum_x + dx, sum_y + dy
    end
    assert.is_true(math.abs(sum_x / wave.unit_count) < 1, "too far east or west")
    assert.is_true(math.abs(sum_y / wave.unit_count) < 1, "too far north or south")
  end)

  it("starts no wave when there is no place for a biter around the nest", function()
    local tiles, names = {}, {}
    for _, tile in ipairs(surface().find_tiles_filtered({area = {{NEST.x - 48, NEST.y - 48}, {NEST.x + 48, NEST.y + 48}}})) do
      tiles[#tiles + 1] = {name = "water", position = tile.position}
      names[#names + 1] = {name = tile.name, position = tile.position}
    end
    surface().set_tiles(tiles, false, false)

    waves.escalate(new_incident())
    local result = waves.process_waves(game.tick + constants.retaliation_wave_delay)
    surface().set_tiles(names, false)

    assert.equal(0, result.launched)
    assert.equal("no-units", current_state().last_wave.status)
    assert.equal(0, current_state().last_wave.unit_count)
    assert.is_nil(current_state().pending_wave)
  end)
end)
