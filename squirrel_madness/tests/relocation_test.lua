-- Behavioral tests for scripts/relocation.lua. The tests of the choice set the values of the regions.
-- The others use a real forest and show that the values and the choice fit together.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local relocation = require("scripts.relocation")
local retaliation = require("scripts.retaliation.module")
local scene = require("tests.scene")
local squirrels = require("scripts.squirrels.module")

local surface = scene.surface
local ORIGIN = {x = 3000, y = 3000}
-- The region to the east of the one with ORIGIN.
local DESTINATION_X = regions.position_to_region_coord(ORIGIN).x + 1
local DESTINATION_Y = regions.position_to_region_coord(ORIGIN).y
local AREA = regions.region_area(DESTINATION_X, DESTINATION_Y)

local function player()
  return game.players[1]
end

describe("relocation", function()
  before_each(function()
    scene.set_up({x = AREA.left_top.x + 32, y = AREA.left_top.y + 32})
  end)

  after_each(scene.tear_down)

  it("counts each nut tree of a destination once", function()
    local trees = scene.fill_region_with_forest(DESTINATION_X, DESTINATION_Y, 5)
    for index = 1, 5 do
      local position = trees[index].position
      trees[index].destroy()
      assert.is_not_nil(surface().create_entity({name = constants.names.nut_tree, position = position, force = "neutral"}))
    end

    local _, candidates = relocation.find_destination(surface(), ORIGIN, game.tick)
    local destination
    for _, candidate in ipairs(candidates) do
      if candidate.region_x == DESTINATION_X and candidate.region_y == DESTINATION_Y then
        destination = candidate
      end
    end

    assert.is_table(destination)
    assert.equal(#trees, destination.tree_mass)
  end)
end)

describe("choice of the relocation destination", function()
  local ORIGIN_REGION = regions.position_to_region_coord(ORIGIN)
  local RADIUS = constants.relocation_search_radius

  -- A valid destination. It has only as many trees as it needs, because the score counts no more than a certain number.
  local VALID = {
    forest_health = constants.relocation_min_forest_health + 10,
    squirrel_trust = constants.relocation_min_trust + 10,
    habitat_pressure = constants.relocation_max_habitat_pressure - 10,
    tree_count = constants.relocation_min_tree_count
  }

  -- Makes a region a valid destination. dx and dy are its distance from the region of the squirrel,
  -- and more is what its values have on top of VALID.
  ---@param dx integer
  ---@param dy integer
  ---@param more table<string, number>?
  local function set_valid_region(dx, dy, more)
    local values = {}
    for name, value in pairs(VALID) do
      values[name] = value + (more and more[name] or 0)
    end
    scene.set_region_values(ORIGIN_REGION.x + dx, ORIGIN_REGION.y + dy, values)
  end

  -- All valid destinations as {dx, dy}, the best one first.
  ---@return integer[][]
  local function ranking()
    local best, candidates = relocation.find_destination(surface(), ORIGIN, game.tick)
    assert.equal(candidates[1], best)

    local offsets = {}
    for index, candidate in ipairs(candidates) do
      offsets[index] = {candidate.region_x - ORIGIN_REGION.x, candidate.region_y - ORIGIN_REGION.y}
    end
    return offsets
  end

  before_each(function()
    scene.set_up(ORIGIN)
    -- Natural trees and the trees of other tests must not add destinations.
    for dx = -RADIUS, RADIUS do
      for dy = -RADIUS, RADIUS do
        scene.set_region_values(ORIGIN_REGION.x + dx, ORIGIN_REGION.y + dy, {})
      end
    end
  end)

  after_each(scene.tear_down)

  it("searches every region within the radius except the one of the squirrel", function()
    local expected = {}
    for dx = -RADIUS - 1, RADIUS + 1 do
      for dy = -RADIUS - 1, RADIUS + 1 do
        set_valid_region(dx, dy)
        if math.max(math.abs(dx), math.abs(dy)) <= RADIUS then
          expected[dx .. "," .. dy] = 1
        end
      end
    end
    expected["0,0"] = nil

    local found = {}
    for _, offset in ipairs(ranking()) do
      local key = offset[1] .. "," .. offset[2]
      found[key] = (found[key] or 0) + 1
    end

    assert.same(expected, found)
  end)

  for name, limit in pairs({
    ["the least forest health"] = {
      field = "forest_health", value = constants.relocation_min_forest_health, beyond = -1
    },
    ["the least trust"] = {
      field = "squirrel_trust", value = constants.relocation_min_trust, beyond = -1
    },
    ["the least number of trees"] = {
      field = "tree_count", value = constants.relocation_min_tree_count, beyond = -1
    },
    ["the highest habitat pressure"] = {
      field = "habitat_pressure", value = constants.relocation_max_habitat_pressure, beyond = 1
    }
  }) do
    it("accepts a region with " .. name .. " that is allowed, and none beyond it", function()
      local to_limit = limit.value - VALID[limit.field]
      set_valid_region(1, 0, {[limit.field] = to_limit})
      assert.same({{1, 0}}, ranking())

      set_valid_region(1, 0, {[limit.field] = to_limit + limit.beyond})
      assert.same({}, ranking())
    end)
  end

  -- In each case the other region lies further west, so it would win if both had the same score.
  for name, case in pairs({
    ["more health"] = {better = {forest_health = 1}, other = {}},
    ["more trust"] = {better = {squirrel_trust = 1}, other = {}},
    ["more trees"] = {better = {tree_count = 1}, other = {}},
    ["less pressure"] = {better = {}, other = {habitat_pressure = 1}},
    ["more health, when the other has as much more trust"] = {
      better = {forest_health = 10}, other = {squirrel_trust = 10}
    },
    ["more trust, when the other has as many more trees"] = {
      better = {squirrel_trust = 4}, other = {tree_count = 4}
    },
    ["less pressure, when the other has as much more trust"] = {
      better = {}, other = {habitat_pressure = 4, squirrel_trust = 4}
    }
  }) do
    it("prefers a region with " .. name, function()
      set_valid_region(1, 0, case.better)
      set_valid_region(-1, 0, case.other)

      assert.same({{1, 0}, {-1, 0}}, ranking())
    end)
  end

  it("counts more trees as no advantage when both regions have a very dense forest", function()
    set_valid_region(1, 0, {tree_count = 2000})
    set_valid_region(-1, 0, {tree_count = 1000})

    -- With equal scores, the western region comes first.
    assert.same({{-1, 0}, {1, 0}}, ranking())
  end)

  -- The farther region lies further west or north, so it would win if both had the same score.
  for name, case in pairs({
    ["from west to east"] = {near = {1, 0}, far = {-2, 0}},
    ["from north to south"] = {near = {0, 1}, far = {0, -2}},
    ["as the sum of both directions"] = {near = {1, 1}, far = {0, 3}}
  }) do
    it("prefers the nearer of two equal regions, measured " .. name, function()
      set_valid_region(case.near[1], case.near[2])
      set_valid_region(case.far[1], case.far[2])

      assert.same({case.near, case.far}, ranking())
    end)
  end

  -- One region per distance, on alternating sides, so that neither side decides.
  ---@param health_per_step integer
  ---@return integer[][] nearest_first
  ---@return integer[][] farthest_first
  local function set_regions_healthier_with_distance(health_per_step)
    local nearest_first, farthest_first = {}, {}
    for distance = 1, RADIUS do
      local dx = distance % 2 == 0 and distance or -distance
      set_valid_region(dx, 0, {forest_health = distance * health_per_step})
      nearest_first[distance] = {dx, 0}
      farthest_first[RADIUS + 1 - distance] = {dx, 0}
    end
    return nearest_first, farthest_first
  end

  it("prefers a nearer region when a farther one is only a little healthier", function()
    local nearest_first = set_regions_healthier_with_distance(2)

    assert.same(nearest_first, ranking())
  end)

  it("prefers a farther region when it is much healthier", function()
    local _, farthest_first = set_regions_healthier_with_distance(4)

    assert.same(farthest_first, ranking())
  end)

  it("prefers the healthier region when the scores are equal", function()
    -- One step of distance costs as much as three points of health bring.
    local _, farthest_first = set_regions_healthier_with_distance(3)

    local best, candidates = relocation.find_destination(surface(), ORIGIN, game.tick)
    assert.is_not_nil(best)
    ---@cast best -?
    for _, candidate in ipairs(candidates) do
      assert.equal(best.score, candidate.score)
    end
    assert.same(farthest_first, ranking())
  end)

  it("prefers the western and then the northern region when score and health are equal", function()
    local expected = {{-2, 0}, {-1, -1}, {-1, 1}, {0, -2}, {0, 2}, {1, -1}, {1, 1}, {2, 0}}
    for _, offset in ipairs(expected) do
      set_valid_region(offset[1], offset[2])
    end

    assert.same(expected, ranking())
  end)
end)

describe("relocation of a squirrel", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    -- Removes the map pin of the destination.
    retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration)
    scene.tear_down()
  end)

  it("records the destination metrics when a squirrel is relocated", function()
    local origin_trees = scene.spawn_forest(18, ORIGIN)
    local origin_coord = regions.position_to_region_coord(ORIGIN)
    scene.fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5)

    for index = 1, 4 do
      regions.note_tree_loss(surface().index, origin_trees[index].position, 1, game.tick)
      origin_trees[index].destroy()
    end

    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    local destination = remote.call(constants.mod_name, "debug_find_relocation_destination", surface().index, ORIGIN.x, ORIGIN.y)
    local incident = remote.call(constants.mod_name, "debug_relocate_squirrel", squirrel_id, player().index)
    scene.track_entity(squirrels.entity_for_squirrel_id(squirrel_id))

    assert.is_table(incident)
    assert.equal("relocation", incident.kind)
    assert.equal(destination.best.region_x, incident.destination_region_x)
    assert.equal(destination.best.region_y, incident.destination_region_y)
    assert.equal(destination.best.forest_health, incident.destination_forest_health)
    assert.equal(destination.best.squirrel_trust, incident.destination_squirrel_trust)
    assert.equal(destination.best.habitat_pressure, incident.destination_habitat_pressure)
    assert.equal(destination.best.tree_mass, incident.destination_tree_mass)
    assert.equal(destination.best.score, incident.destination_score)
  end)
end)
