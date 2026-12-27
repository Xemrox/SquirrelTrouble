-- Behavioral tests for scripts/regions/recompute.lua. These target the caching
-- gate (region_needs_recompute / ensure_region_recomputed) and the time-windowed
-- event pruning + pollution sampling that recompute_region performs against a
-- real surface, and how saplings and feeders change the scores of a region.

local recompute = require("scripts.regions.recompute")
local regions = require("scripts.regions.module")
local store = require("scripts.regions.store")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local SURFACE_INDEX = 1
local REGION_X, REGION_Y = 40, 40
local ORIGIN = {
  x = (REGION_X * constants.region_tile_span) + 4,
  y = (REGION_Y * constants.region_tile_span) + 4
}

local TICK = 8000

---@param name string
---@param count integer
---@param dy number
local function place_entities(name, count, dy)
  for index = 1, count do
    local entity = surface().create_entity({
      name = name,
      position = {x = ORIGIN.x + (index * 4), y = ORIGIN.y + dy},
      force = game.forces.player
    })
    assert.is_not_nil(entity)
  end
end

---@param count integer
local function place_stocked_feeders(count)
  place_entities(constants.names.feeder, count, 28)
  for _, feeder in ipairs(surface().find_entities_filtered({
    area = store.region_area(REGION_X, REGION_Y),
    name = constants.names.feeder
  })) do
    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })
  end
end

-- Pollutes each of the chunks of the region with the same amount.
---@param amount number
local function pollute_region(amount)
  local area = store.region_area(REGION_X, REGION_Y)
  local size = constants.chunk_size
  for x = area.left_top.x, area.right_bottom.x - 1, size do
    for y = area.left_top.y, area.right_bottom.y - 1, size do
      surface().pollute({x = x + (size / 2), y = y + (size / 2)}, amount)
    end
  end
end

-- Calculates the region from what stands there now, without its history except for these events.
---@param events table<string, integer>? the number of recent events for each list of events
---@return Region
local function calculate(events)
  storage.regions = {}
  local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
  for list, count in pairs(events or {}) do
    (region --[[@as table]])[list] = {{tick = TICK, amount = count}}
  end
  return recompute.recompute_region(surface(), REGION_X, REGION_Y, TICK)
end

---@param before Region
---@param after Region
---@param directions table<string, "up"|"down">
local function assert_moved(before, after, directions)
  for name, direction in pairs(directions) do
    local change = (after --[[@as table]])[name] - (before --[[@as table]])[name]
    local moved = direction == "up" and change > 0 or direction == "down" and change < 0
    assert.is_true(moved, name .. " did not go " .. direction .. ", it changed by " .. change)
  end
end

describe("regions.recompute submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("requires recompute for a freshly created dirty region", function()
    local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
    assert.is_true(recompute.region_needs_recompute(region, 100))
  end)

  it("requires recompute when last_updated_tick is unset or non-positive", function()
    local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
    region.dirty = false
    region.last_updated_tick = 0
    assert.is_true(recompute.region_needs_recompute(region, 100))
  end)

  it("skips recompute inside the update interval and forces it once stale", function()
    local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
    region.dirty = false
    region.last_updated_tick = 1000

    -- still fresh: just before the interval elapses
    assert.is_false(recompute.region_needs_recompute(region, 1000 + constants.region_update_interval - 1))
    -- exactly at the interval it goes stale
    assert.is_true(recompute.region_needs_recompute(region, 1000 + constants.region_update_interval))
  end)

  it("recomputes and clears the dirty flag, stamping the update tick", function()
    local region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000)
    assert.is_false(region.dirty)
    assert.equal(5000, region.last_updated_tick)
    assert.is_string(region.forest_health_band)
  end)

  it("ensure_region_recomputed returns the cached region without recomputing when fresh", function()
    local first = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000)
    first.tree_count = 999

    -- a tick within the interval keeps the (stale-but-fresh) cached values
    local cached = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, 5001)
    assert.equal(999, cached.tree_count)
    assert.equal(5000, cached.last_updated_tick)
  end)

  it("ensure_region_recomputed recomputes when the cache is stale", function()
    local first = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000)
    first.tree_count = 999

    local refreshed = recompute.ensure_region_recomputed(
      surface(),
      REGION_X,
      REGION_Y,
      5000 + constants.region_update_interval
    )
    -- the empty region has no real trees, so the recompute overwrites the poke
    assert.equal(0, refreshed.tree_count)
    assert.equal(5000 + constants.region_update_interval, refreshed.last_updated_tick)
  end)

  it("drops tree-loss events older than the recent window during recompute", function()
    local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
    local window = constants.recent_tree_loss_window
    local now = window + 10000

    -- one event inside the window, one far outside it
    region.tree_loss_events = {
      {tick = now - (window - 1), amount = 2},
      {tick = now - (window + 1), amount = 5}
    }

    recompute.recompute_region(surface(), REGION_X, REGION_Y, now)

    assert.equal(1, #region.tree_loss_events)
    assert.equal(2, region.recent_tree_loss)
  end)

  it("credits a stocked steel feeder more region health than a stocked wooden feeder", function()
    ---@param feeder_name string
    ---@return number
    local function bonus_for(feeder_name)
      storage.regions = {}

      local feeder = surface().create_entity({
        name = feeder_name,
        position = ORIGIN,
        force = game.forces.player
      })

      assert.is_not_nil(feeder)

      feeder.get_inventory(defines.inventory.chest).insert({
        name = constants.names.nut,
        count = constants.stocked_feeder_threshold
      })

      local region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000)
      local bonus = region.stocked_feeder_bonus

      feeder.destroy()

      return bonus
    end

    local wooden_bonus = bonus_for(constants.names.feeder)
    local steel_bonus = bonus_for(constants.names.steel_feeder)

    assert.equal(constants.stocked_feeder_bonus_by_name[constants.names.feeder], wooden_bonus)
    assert.equal(constants.stocked_feeder_bonus_by_name[constants.names.steel_feeder], steel_bonus)
    assert.is_true(steel_bonus > wooden_bonus)
  end)

  it("keeps a stocked feeder out of forest health while still calming squirrels", function()
    local without_feeder = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000)
    local baseline_health = without_feeder.forest_health
    local baseline_unrest = without_feeder.squirrel_unrest
    local baseline_trust = without_feeder.squirrel_trust
    local baseline_pressure = without_feeder.habitat_pressure

    local feeder = surface().create_entity({
      name = constants.names.steel_feeder,
      position = ORIGIN,
      force = game.forces.player
    })

    assert.is_not_nil(feeder)

    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })

    storage.regions = {}
    local with_feeder = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000)

    assert.equal(1, with_feeder.stocked_feeders)
    assert.is_true(with_feeder.stocked_feeder_bonus > 0)
    -- a feeder is a diversion tool, not forest cover
    assert.equal(baseline_health, with_feeder.forest_health)
    -- but it still changes how the squirrels read the region
    assert.is_true(with_feeder.squirrel_unrest < baseline_unrest)
    assert.is_true(with_feeder.squirrel_trust > baseline_trust)
    assert.is_true(with_feeder.habitat_pressure < baseline_pressure)
  end)

  it("leaves an understocked steel feeder without any tier credit", function()
    local feeder = surface().create_entity({
      name = constants.names.steel_feeder,
      position = ORIGIN,
      force = game.forces.player
    })

    assert.is_not_nil(feeder)

    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold - 1
    })

    local region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000)

    assert.equal(0, region.stocked_feeder_bonus)
  end)

  it("names squirrel deaths, rough handling and relocations as main factors", function()
    local drivers_by_event = {
      squirrel_death_events = "squirrel-deaths",
      rough_handling_events = "rough-handling",
      relocation_events = "relocations"
    }

    for event_list, driver in pairs(drivers_by_event) do
      storage.regions = {}
      local quiet = recompute.recompute_region(surface(), REGION_X, REGION_Y, 8000)
      local before = table.concat(quiet.drivers, " ")
      assert.is_nil(string.find(before, driver, 1, true))

      quiet[event_list][1] = {tick = 8000, amount = 1}
      local after = table.concat(recompute.recompute_region(surface(), REGION_X, REGION_Y, 8001).drivers, " ")
      assert.is_not_nil(string.find(after, driver, 1, true))
    end
  end)

  it("ties squirrel trust to standing canopy rather than only to felling events", function()
    local planted = scene.spawn_forest(16, ORIGIN)

    assert.is_true(#planted > 0)

    storage.regions = {}
    local forested = recompute.recompute_region(surface(), REGION_X, REGION_Y, 7000)
    local forested_trust = forested.squirrel_trust
    local forested_canopy = forested.canopy_score

    assert.is_true(forested_canopy > 0)

    -- remove the trees without raising a mined event, so no tree-loss penalty is recorded, and
    -- recompute far enough ahead that any event would have decayed anyway
    for _, tree in ipairs(planted) do
      tree.destroy()
    end

    storage.regions = {}
    local bare = recompute.recompute_region(
      surface(),
      REGION_X,
      REGION_Y,
      7000 + constants.recent_tree_loss_window + 1
    )

    assert.equal(0, bare.recent_tree_loss)
    assert.equal(0, bare.recent_tree_loss_penalty)
    assert.is_true(bare.canopy_score < forested_canopy)
    -- no tree, no home: trust stays lower because the habitat is gone, not because of a recent event
    assert.is_true(bare.squirrel_trust < forested_trust)
  end)

  it("caps the rolling pollution sample buffer at the configured limit", function()
    local region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y)
    local limit = constants.pollution_sample_limit

    for index = 1, limit + 5 do
      region.dirty = true
      recompute.recompute_region(surface(), REGION_X, REGION_Y, index * constants.region_update_interval)
    end

    assert.equal(limit, #region.pollution_samples)
  end)

  it("keeps the pollution history when a region changes often in a short time", function()
    surface().pollute(ORIGIN, 3000)
    local polluted = recompute.recompute_region(surface(), REGION_X, REGION_Y, 9000)
    local pollution = polluted.pollution
    assert.is_true(pollution > 0)

    -- for example, the engineer fells one tree after another
    surface().clear_pollution()
    local region
    for tick = 9001, 9000 + constants.region_update_interval - 1, 20 do
      region = recompute.recompute_region(surface(), REGION_X, REGION_Y, tick)
    end
    assert.equal(pollution, region.pollution)
    assert.equal(0, region.instant_pollution)

    region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 9000 + constants.region_update_interval)
    assert.is_true(region.pollution < pollution)
  end)

  it("reports saplings separately from mature canopy", function()
    local before = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )
    local sapling = surface().create_entity({
      name = constants.names.nut_sapling,
      position = ORIGIN,
      force = "neutral",
      raise_built = true
    })
    local after = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    assert.is_not_nil(sapling)
    assert.equal(1, after.sapling_count)
    assert.equal(0, after.nut_tree_count)
    assert.equal(before.tree_count, after.tree_count)
    assert.is_true(after.reforestation_bonus > before.reforestation_bonus)
    assert.is_true(after.forest_health > before.forest_health)
    assert.is_true(after.squirrel_trust > before.squirrel_trust)
    assert.is_true(after.habitat_pressure < before.habitat_pressure)
  end)

  it("lets stocked feeders stabilize a deforested region", function()
    local recovery_forest = scene.spawn_forest(18, ORIGIN)
    for index = 1, 4 do
      local tree = recovery_forest[index]
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick)
      tree.destroy()
    end

    local without_feeder = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )
    local feeder = surface().create_entity({
      name = constants.names.feeder,
      position = {x = ORIGIN.x + 8, y = ORIGIN.y + 8},
      force = game.forces.player
    })
    local inventory = feeder.get_inventory(defines.inventory.chest)
    inventory.insert({name = constants.names.nut, count = constants.stocked_feeder_threshold})

    local with_feeder = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    assert.equal(1, with_feeder.stocked_feeders)
    assert.is_true(with_feeder.squirrel_unrest < without_feeder.squirrel_unrest)
    assert.is_true(with_feeder.squirrel_trust > without_feeder.squirrel_trust)
    assert.is_true(with_feeder.habitat_pressure < without_feeder.habitat_pressure)
  end)

  it("counts a stocked steel feeder and lowers squirrel unrest", function()
    scene.spawn_forest(18, ORIGIN)
    local position = {x = ORIGIN.x + 28, y = ORIGIN.y + 4}
    local steel_feeder = surface().create_entity({
      name = constants.names.steel_feeder,
      position = position,
      force = game.forces.player
    })
    local without_feeder = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )
    local inventory = steel_feeder.get_inventory(defines.inventory.chest)

    assert.equal(2, #inventory)
    assert.equal(constants.stocked_feeder_threshold, inventory.insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    }))
    remote.call(constants.mod_name, "debug_sync_feeders", surface().index)

    local with_feeder = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )
    local state = remote.call(
      constants.mod_name,
      "debug_get_feeder_state",
      surface().index,
      position.x,
      position.y
    )

    assert.equal(constants.names.steel_feeder, state.name)
    assert.equal(constants.stocked_feeder_threshold, state.nut_count)
    assert.equal(1, with_feeder.feeder_count)
    assert.equal(1, with_feeder.stocked_feeders)
    assert.is_true(with_feeder.squirrel_unrest < without_feeder.squirrel_unrest)
  end)

  it("measures the pollution of the whole region, and only of this region", function()
    pollute_region(20)

    assert.equal(20, calculate().instant_pollution)
  end)

  it("notices pollution in every chunk of the region", function()
    local area = store.region_area(REGION_X, REGION_Y)
    local size = constants.chunk_size

    for x = area.left_top.x, area.right_bottom.x - 1, size do
      for y = area.left_top.y, area.right_bottom.y - 1, size do
        surface().clear_pollution()
        surface().pollute({x = x + (size / 2), y = y + (size / 2)}, 20)
        assert.is_true(calculate().instant_pollution > 0, "no pollution noticed at " .. x .. ", " .. y)
      end
    end
  end)

  it("calculates a region and measures its pollution again when more than the interval has passed", function()
    pollute_region(20)
    local before = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, TICK).pollution
    surface().clear_pollution()

    local later = TICK + constants.region_update_interval + 1
    local region = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, later)

    assert.equal(later, region.last_updated_tick)
    assert.is_true(region.pollution < before)
  end)

  it("credits one nut tree, and charges one empty feeder, with the value for one", function()
    place_entities(constants.names.nut_tree, 1, 24)
    place_entities(constants.names.feeder, 1, 28)

    local region = calculate()

    assert.equal(constants.nut_tree_bonus_per_tree, region.nut_tree_bonus)
    assert.equal(1, region.empty_feeders)
    assert.equal(constants.empty_feeder_penalty_per_feeder, region.empty_feeder_penalty)
  end)

  describe("in a region with some trees", function()
    before_each(function()
      scene.spawn_forest(18, ORIGIN)
    end)

    it("more trees raise health and trust, and lower unrest and pressure", function()
      local before = calculate()
      scene.spawn_forest(18, {x = ORIGIN.x, y = ORIGIN.y + 12})

      assert_moved(before, calculate(), {
        forest_health = "up", squirrel_trust = "up", squirrel_unrest = "down", habitat_pressure = "down"
      })
    end)

    it("saplings raise health and trust, and lower unrest and pressure", function()
      local before = calculate()
      place_entities(constants.names.nut_sapling, 6, 24)

      assert_moved(before, calculate(), {
        forest_health = "up", squirrel_trust = "up", squirrel_unrest = "down", habitat_pressure = "down"
      })
    end)

    it("pollution lowers health and trust, and raises unrest and pressure", function()
      local before = calculate()
      pollute_region(4)

      assert_moved(before, calculate(), {
        forest_health = "down", squirrel_trust = "down", squirrel_unrest = "up", habitat_pressure = "up"
      })
    end)

    it("an empty feeder lowers trust, raises unrest and pressure, and leaves health as it is", function()
      local before = calculate()
      place_entities(constants.names.feeder, 1, 28)
      local after = calculate()

      assert_moved(before, after, {squirrel_trust = "down", squirrel_unrest = "up", habitat_pressure = "up"})
      assert.equal(before.forest_health, after.forest_health)
    end)

    it("rough handling lowers trust, and raises unrest and pressure", function()
      assert_moved(calculate(), calculate({rough_handling_events = 1}), {
        squirrel_trust = "down", squirrel_unrest = "up", habitat_pressure = "up"
      })
    end)
  end)

  -- Unrest is part of the pressure. Here it stays at 0, so only the direct effect on the pressure is left.
  describe("in a region with completely calm squirrels", function()
    -- Each number is just large enough for the largest effect.
    local CALMING_FEEDERS = math.ceil(
      constants.max_stocked_feeder_bonus / constants.stocked_feeder_bonus_by_name[constants.names.feeder]
    )
    local CALMING_RELOCATIONS = math.ceil(constants.max_relocation_bonus / constants.relocation_bonus_per_event)
    local ROUGH_HANDLINGS = math.ceil(
      constants.max_squirrel_rough_handling_penalty / constants.squirrel_rough_handling_penalty_per_event
    )

    ---@param before Region
    ---@param after Region
    ---@param direction "up"|"down"
    local function assert_only_pressure_moved(before, after, direction)
      assert.equal(0, before.squirrel_unrest)
      assert.equal(0, after.squirrel_unrest)
      assert_moved(before, after, {habitat_pressure = direction})
    end

    it("squirrel deaths and rough handling still raise the pressure", function()
      place_stocked_feeders(CALMING_FEEDERS)
      local before = calculate({relocation_events = CALMING_RELOCATIONS})

      for list, count in pairs({squirrel_death_events = 1, rough_handling_events = ROUGH_HANDLINGS}) do
        assert_only_pressure_moved(before, calculate({relocation_events = CALMING_RELOCATIONS, [list] = count}), "up")
      end
    end)

    it("a relocation still lowers the pressure", function()
      place_stocked_feeders(CALMING_FEEDERS)

      assert_only_pressure_moved(calculate(), calculate({relocation_events = 1}), "down")
    end)

    it("a stocked feeder still lowers the pressure", function()
      local before = calculate({relocation_events = CALMING_RELOCATIONS})
      place_stocked_feeders(1)

      assert_only_pressure_moved(before, calculate({relocation_events = CALMING_RELOCATIONS}), "down")
    end)
  end)
end)
