-- Behavioral tests for scripts/regions/events.lua: which events a region remembers, and for how long they count.

local constants = require("scripts.constants")
local events = require("scripts.regions.events")
local store = require("scripts.regions.store")
local scene = require("tests.scene")

local TICK = 900000

---@type table<RegionEventField, integer>
local WINDOWS = {
  tree_loss_events = constants.recent_tree_loss_window,
  squirrel_death_events = constants.squirrel_conflict_window,
  rough_handling_events = constants.squirrel_conflict_window,
  relocation_events = constants.squirrel_conflict_window
}

---@return Region
local function region()
  return store.get_or_create(scene.surface().index, 40, 40)
end

describe("regions.events submodule", function()
  before_each(function()
    scene.set_up()
  end)

  after_each(scene.tear_down)

  it("gives a region every list that it lacks, and keeps the others", function()
    local kept = {{tick = 1, amount = 1}}
    local shape = {relocation_events = kept}

    events.ensure_lists(shape)

    assert.equal(kept, shape.relocation_events)
    assert.same({}, shape.tree_loss_events)
    assert.same({}, shape.squirrel_death_events)
    assert.same({}, shape.rough_handling_events)
  end)

  it("notes one event at the current tick unless the caller says otherwise", function()
    events.note(region(), "tree_loss_events")
    events.note(region(), "tree_loss_events", 3, 12)

    assert.same({{tick = game.tick, amount = 1}, {tick = 12, amount = 3}}, region().tree_loss_events)
  end)

  it("adds up the events of one list that still count, and removes the others", function()
    for field, window in pairs(WINDOWS) do
      events.note(region(), field, 8, TICK - window - 1)
      events.note(region(), field, 2, TICK - window)
      events.note(region(), field, 1.26, TICK)

      assert.equal(3.3, events.recent_total(region(), field, TICK), field)
      assert.same({{tick = TICK - window, amount = 2}, {tick = TICK, amount = 1.26}}, region()[field], field)
    end
  end)

  it("forgets only the expired events of a list", function()
    for field, window in pairs(WINDOWS) do
      events.note(region(), field, 1, TICK - window - 1)
      events.note(region(), field, 1, TICK - window)
    end

    events.forget_expired(TICK)

    for field, window in pairs(WINDOWS) do
      assert.same({{tick = TICK - window, amount = 1}}, region()[field], field)
    end
  end)
end)
