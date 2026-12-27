local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")

local POS = {x = 128, y = 128}
local FOREST_ORIGIN = {x = 0, y = 0}
local surface = scene.surface

local function player()
  return game.players[1]
end

local function prepare()
  scene.set_up(FOREST_ORIGIN, POS)
  player().teleport({x = 0, y = 0}, surface())
  local inventory = player().get_main_inventory()
  if inventory then
    inventory.clear()
  end
end

local function restore()
  scene.tear_down()
  local inventory = player().get_main_inventory()
  if inventory then
    inventory.clear()
  end
end

describe("regions.position_to_region_coord", function()
  it("groups tiles into 2x2 chunk regions", function()
    assert.same({x = 0, y = 0}, regions.position_to_region_coord({x = 0, y = 0}))
    assert.same({x = 0, y = 0}, regions.position_to_region_coord({x = 63, y = 63}))
    assert.same({x = 1, y = 0}, regions.position_to_region_coord({x = 64, y = 0}))
    assert.same({x = -1, y = -1}, regions.position_to_region_coord({x = -1, y = -1}))
  end)
end)

describe("squirrel_madness remote interface", function()
  local feeder

  before_each(prepare)
  after_each(restore)

  before_each(function()
    feeder = surface().create_entity({
      name = constants.names.feeder,
      position = POS,
      force = game.forces.player
    })

    assert.is_not_nil(feeder)

    local inventory = feeder.get_inventory(defines.inventory.chest)
    inventory.insert({name = constants.names.nut, count = constants.stocked_feeder_threshold})
  end)

  it("reports stocked feeders after recomputing a region", function()
    local report = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, POS.x, POS.y)

    assert.is_table(report)
    assert.equal(1, report.feeder_count)
    assert.equal(1, report.stocked_feeders)
    assert.equal("strained", report.squirrel_trust_band)
    assert.is_number(report.stocked_feeder_bonus)
  end)
end)

describe("region ecology metrics", function()
  local trees ---@type LuaEntity[]

  before_each(prepare)
  after_each(restore)

  before_each(function()
    trees = scene.spawn_forest(18, FOREST_ORIGIN)
  end)

  it("raises unrest and pressure after recent deforestation", function()
    local before = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, FOREST_ORIGIN.x, FOREST_ORIGIN.y)

    for index = 1, 4 do
      local tree = trees[index]
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick)
      tree.destroy()
    end

    local after = remote.call(constants.mod_name, "get_region_at_position", surface().index, FOREST_ORIGIN.x, FOREST_ORIGIN.y)

    assert.equal(4, after.recent_tree_loss)
    assert.is_true(after.tree_count < before.tree_count)
    assert.is_true(after.forest_health < before.forest_health)
    assert.is_true(after.squirrel_trust < before.squirrel_trust)
    assert.is_true(after.squirrel_unrest > before.squirrel_unrest)
    assert.is_true(after.habitat_pressure > before.habitat_pressure)
    assert.is_true(after.recent_tree_loss_penalty > 0)
  end)

  it("tracks actual player mining as recent tree loss", function()
    local tree = assert(trees[1])

    player().teleport({x = tree.position.x + 1, y = tree.position.y}, surface())

    assert.is_true(player().mine_entity(tree, true))

    local after = remote.call(constants.mod_name, "get_region_at_position", surface().index, FOREST_ORIGIN.x, FOREST_ORIGIN.y)

    assert.equal(1, after.recent_tree_loss)
    assert.is_true(after.recent_tree_loss_penalty > 0)
    assert.is_true(after.squirrel_unrest > 0)
  end)

  it("updates the region report through the tick queue when a player mines a nut sapling", function()
    local sapling_position = {x = 40, y = 40}
    local sapling = surface().create_entity({
      name = constants.names.nut_sapling,
      position = sapling_position,
      force = "neutral",
      raise_built = true
    })
    assert.is_not_nil(sapling)

    player().teleport({x = sapling_position.x + 1, y = sapling_position.y}, surface())
    -- Record the player's region so the tick refresh does not re-queue the area.
    remote.call(constants.mod_name, "debug_enqueue_active_regions", true)
    remote.call(constants.mod_name, "debug_process_region_refresh_queue", 25)
    local baseline = regions.get_region_report_at_position(surface(), sapling_position)

    assert.is_true(player().mine_entity(assert(sapling), true))
    local stale = regions.get_region_report_at_position(surface(), sapling_position)

    assert.equal(1, baseline.sapling_count)
    assert.equal(1, stale.sapling_count)

    async(60)
    after_ticks(2, function()
      local refreshed = regions.get_region_report_at_position(surface(), sapling_position)
      assert.equal(0, refreshed.sapling_count)
      done()
    end)
  end)

  it("uses a rolling pollution average in exact reports", function()
    surface().clear_pollution()

    -- A region takes one pollution sample per update interval.
    local tick = game.tick
    local function report_after_interval()
      tick = tick + constants.region_update_interval
      return regions.get_region_report_at_position(surface(), FOREST_ORIGIN, {fresh = true, tick = tick})
    end

    local baseline = report_after_interval()
    surface().pollute(FOREST_ORIGIN, 30)
    local polluted = report_after_interval()
    surface().clear_pollution()
    local retained = report_after_interval()

    assert.equal(0, baseline.rolling_pollution)
    assert.is_true(polluted.rolling_pollution > 0)
    assert.is_true(polluted.rolling_pollution_penalty > 0)
    assert.equal(0, retained.instant_pollution)
    assert.is_true(retained.rolling_pollution > 0)
    assert.is_true(retained.forest_health < baseline.forest_health)
  end)

  it("reuses clean region reports without recomputing every read", function()
    local first = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, {fresh = true, tick = 100})
    local second = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, {fresh = true, tick = 101})

    assert.equal(100, first.last_updated_tick)
    assert.equal(100, second.last_updated_tick)
  end)

  it("recomputes a region again after it is marked dirty", function()
    local first = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, {fresh = true, tick = 100})

    regions.mark_dirty(surface().index, FOREST_ORIGIN)

    local second = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, {fresh = true, tick = 101})

    assert.equal(100, first.last_updated_tick)
    assert.equal(101, second.last_updated_tick)
  end)

  it("batches active region refreshes instead of recomputing the full player area at once", function()
    player().teleport(FOREST_ORIGIN, surface())

    local before = regions.get_region_report_at_position(surface(), FOREST_ORIGIN)
    local enqueued = remote.call(constants.mod_name, "debug_enqueue_active_regions", true)
    local processed = remote.call(constants.mod_name, "debug_process_region_refresh_queue", 1)
    local after = regions.get_region_report_at_position(surface(), FOREST_ORIGIN)

    assert.equal(0, before.tree_count)
    assert.is_true(enqueued > 1)
    assert.equal(1, processed.processed)
    assert.is_true(processed.queued > 0)
    assert.is_true(after.tree_count > 0)
  end)

  it("queues a dirty active region by itself without forcing all active regions immediately", function()
    player().teleport(FOREST_ORIGIN, surface())
    remote.call(constants.mod_name, "debug_enqueue_active_regions", true)
    remote.call(constants.mod_name, "debug_process_region_refresh_queue", 25)

    local baseline = regions.get_region_report_at_position(surface(), FOREST_ORIGIN)
    local tree = trees[1]

    assert.is_true(baseline.tree_count > 0)
    assert.is_not_nil(tree)

    tree.destroy()
    regions.mark_dirty(surface().index, FOREST_ORIGIN)

    local stale = regions.get_region_report_at_position(surface(), FOREST_ORIGIN)
    local processed = remote.call(constants.mod_name, "debug_process_region_refresh_queue", 1)
    local refreshed = regions.get_region_report_at_position(surface(), FOREST_ORIGIN)

    assert.equal(baseline.tree_count, stale.tree_count)
    assert.equal(1, processed.processed)
    assert.equal(0, processed.queued)
    assert.equal(baseline.tree_count - 1, refreshed.tree_count)
  end)
end)
