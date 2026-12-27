-- Behavioral tests for scripts/regions/module.lua, the public regions API hub.
-- Covers the event-recording helpers (note_tree_loss / note_squirrel_death /
-- note_rough_handling / note_successful_relocation), mark_dirty, serialization
-- field mapping, and the two report functions (cached by default, fresh on
-- request). These public entry points are what the rest of the mod calls, so
-- their direct contract is pinned here.

local regions = require("scripts.regions.module")
local regions_debug = require("scripts.regions.debug")
local store = require("scripts.regions.store")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local SPAN = constants.region_tile_span
local REGION_X, REGION_Y = 30, 30
local POSITION = {
  x = (REGION_X * SPAN) + 8,
  y = (REGION_Y * SPAN) + 8
}

local function surface_index()
  return surface().index
end

describe("regions.module public API", function()
  before_each(function()
    scene.set_up(POSITION)
  end)

  after_each(scene.tear_down)

  it("maps a position to a region coordinate", function()
    assert.same({x = REGION_X, y = REGION_Y}, regions.position_to_region_coord(POSITION))
  end)

  it("records a tree-loss event and marks the region dirty", function()
    local region = regions.note_tree_loss(surface_index(), POSITION, 3, 7000)

    assert.equal(1, #region.tree_loss_events)
    assert.equal(3, region.tree_loss_events[1].amount)
    assert.equal(7000, region.tree_loss_events[1].tick)
    assert.is_true(region.dirty)
  end)

  it("defaults the loss amount to one when omitted", function()
    local region = regions.note_tree_loss(surface_index(), POSITION, nil, 7000)
    assert.equal(1, region.tree_loss_events[1].amount)
  end)

  it("routes the conflict-event helpers to their distinct event buckets", function()
    regions.note_squirrel_death(surface_index(), POSITION, 1, 100)
    regions.note_rough_handling(surface_index(), POSITION, 1, 100)
    regions.note_successful_relocation(surface_index(), POSITION, 1, 100)

    local region = regions_debug.get_raw_region_at_position(surface(), POSITION)
    assert.equal(1, #region.squirrel_death_events)
    assert.equal(1, #region.rough_handling_events)
    assert.equal(1, #region.relocation_events)
    -- the buckets are independent: a death event does not land in tree-loss
    assert.equal(0, #region.tree_loss_events)
  end)

  it("counts a conflict event without an amount once", function()
    regions.note_rough_handling(surface_index(), POSITION, nil, 50)

    local report = regions.get_region_report_at_position(surface(), POSITION, {fresh = true, tick = 60})

    assert.equal(1, report.recent_rough_handling)
  end)

  it("marks a region dirty without recording any event", function()
    local region = store.get_or_create(surface_index(), REGION_X, REGION_Y)
    region.dirty = false

    local marked = regions.mark_dirty(surface_index(), POSITION)
    assert.is_true(marked.dirty)
    assert.equal(0, #marked.tree_loss_events)
  end)

  it("serializes a region into a flat report with the documented field mapping", function()
    local region = store.get_or_create(surface_index(), REGION_X, REGION_Y)
    region.forest_health = 73
    region.pollution = 4.2
    region.last_updated_tick = 9999

    local report = regions.serialize(region)

    assert.equal(REGION_X, report.region_x)
    assert.equal(73, report.forest_health)
    -- the serialized report renames region.pollution to rolling_pollution
    assert.equal(4.2, report.rolling_pollution)
    assert.equal(9999, report.last_updated_tick)
    -- window constants are surfaced for the UI
    assert.equal(constants.recent_tree_loss_window, report.recent_tree_loss_window_ticks)
    assert.equal(constants.squirrel_conflict_window, report.recent_conflict_window_ticks)
  end)

  it("returns the cached report by coordinate by default", function()
    local region = store.get_or_create(surface_index(), REGION_X, REGION_Y)
    region.dirty = true
    region.forest_health = 55
    region.last_updated_tick = 4000

    local report = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y)

    assert.equal(55, report.forest_health)
    assert.equal(4000, report.last_updated_tick)
    -- the dirty region stays dirty: the read did not recompute it
    assert.is_true(store.get_or_create(surface_index(), REGION_X, REGION_Y).dirty)
  end)

  it("returns the cached report by position by default", function()
    regions.note_tree_loss(surface_index(), POSITION, 1, 50)

    local report = regions.get_region_report_at_position(surface(), POSITION)

    -- never recomputed: no update tick and the tree loss is not counted yet
    assert.equal(0, report.recent_tree_loss)
    assert.is_true(store.get_or_create(surface_index(), REGION_X, REGION_Y).dirty)
  end)

  it("recomputes a dirty region by position when asked for a fresh report", function()
    regions.note_tree_loss(surface_index(), POSITION, 1, 50)

    local report = regions.get_region_report_at_position(surface(), POSITION, {fresh = true, tick = 60})

    -- recompute stamps the tick, counts the loss and clears dirty
    assert.equal(60, report.last_updated_tick)
    assert.equal(1, report.recent_tree_loss)
    assert.is_false(store.get_or_create(surface_index(), REGION_X, REGION_Y).dirty)
  end)

  it("recomputes a dirty region by coordinate when asked for a fresh report", function()
    regions.note_tree_loss(surface_index(), POSITION, 1, 50)

    local report = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, {fresh = true, tick = 60})

    assert.equal(60, report.last_updated_tick)
    assert.equal(1, report.recent_tree_loss)
  end)

  it("keeps a clean region on a fresh read", function()
    local first = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, {fresh = true, tick = 100})
    local second = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, {fresh = true, tick = 101})

    assert.equal(100, first.last_updated_tick)
    assert.equal(100, second.last_updated_tick)
  end)
end)

describe("regions.module forgets expired events", function()
  local EVENT_TICK = 7000
  local EVENT_KINDS = {
    {list = "tree_loss_events", note = regions.note_tree_loss, window = constants.recent_tree_loss_window},
    {list = "squirrel_death_events", note = regions.note_squirrel_death, window = constants.squirrel_conflict_window},
    {list = "rough_handling_events", note = regions.note_rough_handling, window = constants.squirrel_conflict_window},
    {list = "relocation_events", note = regions.note_successful_relocation, window = constants.squirrel_conflict_window}
  }

  before_each(function()
    scene.set_up(POSITION)
  end)

  after_each(scene.tear_down)

  it("right after the last tick of their time window", function()
    for _, kind in ipairs(EVENT_KINDS) do
      local region = kind.note(surface_index(), POSITION, 1, EVENT_TICK)

      regions.forget_expired_events(EVENT_TICK + kind.window)
      assert.equal(1, #region[kind.list], kind.list)

      regions.forget_expired_events(EVENT_TICK + kind.window + 1)
      assert.equal(0, #region[kind.list], kind.list)
    end
  end)

  it("also in a region from an old save that lacks one of the lists", function()
    for _, missing in ipairs(EVENT_KINDS) do
      local region ---@type Region
      for _, kind in ipairs(EVENT_KINDS) do
        region = kind.note(surface_index(), POSITION, 1, EVENT_TICK)
      end
      region[missing.list] = nil

      local longest_window = math.max(constants.recent_tree_loss_window, constants.squirrel_conflict_window)
      regions.forget_expired_events(EVENT_TICK + longest_window + 1)

      for _, kind in ipairs(EVENT_KINDS) do
        if kind ~= missing then
          assert.equal(0, #region[kind.list], kind.list .. " without " .. missing.list)
        end
      end
    end
  end)
end)
