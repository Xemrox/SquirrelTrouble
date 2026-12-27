-- Tests of tests/scene.lua, the shared scene that other tests set up and tear down.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")

local FIRST_PLACE = {x = 4200, y = 4200}
local SECOND_PLACE = {x = 4400, y = 4200}
-- The chunks of these two are new, because only one test uses each of them. In a rerun in the same
-- world they exist already, so these tests have the tag "no_rerun", which FactorioTest skips then.
local NEW_PLACE = {x = 4400, y = 4800}
local NEW_REGION = {x = 75, y = 75}
local FAR_REGION = {x = 75, y = 65}
local FACTORIO_TEST_KEY = "__factorio_test"

---@param position MapPosition.struct
---@param radius number
---@return Area
local function area_around(position, radius)
  return {
    left_top = {x = position.x - radius, y = position.y - radius},
    right_bottom = {x = position.x + radius, y = position.y + radius}
  }
end

---@param position MapPosition.struct
---@return boolean
local function chunk_is_generated(position)
  return scene.surface().is_chunk_generated({x = math.floor(position.x / 32), y = math.floor(position.y / 32)})
end

---@param name string
---@param position MapPosition
---@return LuaEntity
local function place(name, position)
  local entity = scene.surface().create_entity({name = name, position = position, force = "player"})
  assert.is_not_nil(entity)
  ---@cast entity -?
  return entity
end

describe("test scene", function()
  before_each(function()
    scene.set_up(FIRST_PLACE, SECOND_PLACE)
  end)

  after_each(scene.tear_down)

  for name, reset in pairs({
    ["set up"] = function() scene.set_up(FIRST_PLACE) end,
    ["tear down"] = scene.tear_down
  }) do
    it("resets the storage of the mod and keeps the state of FactorioTest on " .. name, function()
      local old_key = "key_without_default"
      local test_state = storage[FACTORIO_TEST_KEY]
      assert.is_not_nil(test_state)
      storage[old_key] = {1}
      storage.feeders = {[1] = {}}
      storage.next_squirrel_id = 7
      storage.squirrel_incidents = nil

      reset()

      assert.is_nil(storage[old_key])
      assert.same({}, storage.feeders)
      assert.equal(1, storage.next_squirrel_id)
      assert.same({}, storage.squirrel_incidents)
      assert.equal(test_state, storage[FACTORIO_TEST_KEY])
    end)
  end

  it("prepares every place with grass and without entities or pollution", function()
    for _, position in ipairs({FIRST_PLACE, SECOND_PLACE}) do
      scene.surface().set_tiles({{name = "water", position = {position.x + 30, position.y}}})
      place("wooden-chest", {x = position.x + 60, y = position.y})
      scene.surface().pollute(position, 100)
    end

    scene.set_up(FIRST_PLACE, SECOND_PLACE)

    for _, position in ipairs({FIRST_PLACE, SECOND_PLACE}) do
      assert.equal("grass-1", scene.surface().get_tile(position.x + 30, position.y).name)
      assert.equal(0, scene.surface().count_entities_filtered({area = area_around(position, 64)}))
      assert.equal(0, scene.surface().get_pollution(position))
    end
  end)

  tags("no_rerun")
  it("generates the chunks of a place and leaves none of them marked as seeded", function()
    assert.is_false(chunk_is_generated(NEW_PLACE))

    scene.set_up(NEW_PLACE)

    local area = area_around(NEW_PLACE, 64)
    assert.is_true(chunk_is_generated(area.left_top))
    assert.is_true(chunk_is_generated(area.right_bottom))
    -- The game raises on_chunk_generated for each new chunk. The mod then marks the chunk as seeded.
    assert.same({}, storage.seeded_chunks)
  end)

  it("removes on tear down what the test placed", function()
    local placed = {
      place("wooden-chest", FIRST_PLACE),
      place(constants.names.squirrel, {x = SECOND_PLACE.x + 50, y = SECOND_PLACE.y}),
      scene.track_entity(place("wooden-chest", {x = FIRST_PLACE.x, y = FIRST_PLACE.y + 90}))
    }
    for _, tree in ipairs(scene.spawn_forest(3, FIRST_PLACE)) do
      placed[#placed + 1] = tree
    end
    for _, tree in ipairs(scene.fill_region_with_forest(FAR_REGION.x, FAR_REGION.y, 8)) do
      placed[#placed + 1] = tree
    end
    scene.surface().pollute(FIRST_PLACE, 100)

    scene.tear_down()

    for _, entity in ipairs(placed) do
      assert.is_false(entity.valid)
    end
    assert.equal(0, scene.surface().get_pollution(FIRST_PLACE))
  end)

  it("creates a second surface with the wanted chunks, and removes it on tear down", function()
    async(5)
    local second = scene.create_second_surface(FIRST_PLACE)
    assert.is_true(second.index > scene.surface().index)
    assert.is_true(second.is_chunk_generated({x = math.floor(FIRST_PLACE.x / 32), y = math.floor(FIRST_PLACE.y / 32)}))

    scene.tear_down()

    -- The game deletes a surface at the end of the tick.
    after_ticks(1, function()
      assert.is_false(second.valid)
      assert.is_true(scene.surface().valid)
      done()
    end)
  end)

  it("plants the number of trees that the test asks for", function()
    local trees = scene.spawn_forest(8, FIRST_PLACE)

    assert.equal(8, #trees)
    assert.equal(8, scene.surface().count_entities_filtered({area = area_around(FIRST_PLACE, 32), type = "tree"}))
    assert.same(FIRST_PLACE, trees[1].position)
  end)

  tags("no_rerun")
  it("fills a region that is outside of the places with forest", function()
    local area = regions.region_area(NEW_REGION.x, NEW_REGION.y)
    assert.is_false(chunk_is_generated(area.left_top))

    local trees = scene.fill_region_with_forest(NEW_REGION.x, NEW_REGION.y, 8)

    assert.is_true(chunk_is_generated(area.left_top))
    assert.is_true(chunk_is_generated({x = area.right_bottom.x - 1, y = area.right_bottom.y - 1}))
    assert.equal(64, #trees)
    for _, tree in ipairs(trees) do
      assert.same(NEW_REGION, regions.position_to_region_coord(tree.position))
    end
  end)

  it("sets the values of a region, and the reports use them instead of the trees", function()
    local coord = regions.position_to_region_coord(FIRST_PLACE)
    scene.spawn_forest(8, FIRST_PLACE)

    scene.set_region_values(coord.x, coord.y, {
      forest_health = 81,
      squirrel_trust = 52,
      habitat_pressure = 13,
      tree_count = constants.survey_cluster_min_tree_count + 30,
      drivers = {"dense-canopy"}
    })

    local region_report = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, {fresh = true})
    local cluster_report = regions.get_forest_cluster_report_at_position(scene.surface(), FIRST_PLACE)
    assert.equal(1, cluster_report.region_count)
    for _, report in ipairs({region_report, cluster_report}) do
      assert.equal(81, report.forest_health)
      assert.equal(52, report.squirrel_trust)
      assert.equal(13, report.habitat_pressure)
      assert.equal(constants.survey_cluster_min_tree_count + 30, report.tree_count)
      assert.same({"dense-canopy"}, report.drivers)
    end
  end)

  it("keeps no earlier value of a region when it sets new ones", function()
    local coord = regions.position_to_region_coord(FIRST_PLACE)
    scene.spawn_forest(8, FIRST_PLACE)
    regions.note_tree_loss(scene.surface().index, FIRST_PLACE, 1, game.tick)
    local before = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, {fresh = true})
    assert.equal(8, before.tree_count)
    assert.equal(1, before.recent_tree_loss)

    scene.set_region_values(coord.x, coord.y, {squirrel_trust = 52})

    local after = regions.get_region_report_at_position(scene.surface(), FIRST_PLACE, {fresh = true})
    assert.equal(52, after.squirrel_trust)
    assert.equal(0, after.tree_count)
    assert.equal(0, after.recent_tree_loss)
  end)
end)
