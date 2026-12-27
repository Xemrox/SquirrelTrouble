-- Behavioral tests for scripts/regions/queue.lua, the active-region refresh
-- queue owned by the regions package. Driven through the regions interface:
-- a region note or mark_dirty queues the region itself, and processing the
-- queue updates the cached report. Only regions inside a connected player's
-- active area are queued; far regions wait for the active-region refresh.

local queue = require("scripts.regions.queue")
local regions = require("scripts.regions.module")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local SPAN = constants.region_tile_span
local RADIUS = constants.active_region_radius
local REGION_X, REGION_Y = 30, 30
local POSITION = {
  x = (REGION_X * SPAN) + 8,
  y = (REGION_Y * SPAN) + 8
}
local FAR_REGION_X = REGION_X + RADIUS + 1
local FAR_POSITION = {
  x = (FAR_REGION_X * SPAN) + 8,
  y = (REGION_Y * SPAN) + 8
}

local function player()
  return game.players[1]
end

-- A position in the region that is dx, dy regions away from the region of POSITION.
---@param dx integer
---@param dy integer
---@return MapPosition.struct
local function position_at(dx, dy)
  return {x = POSITION.x + (dx * SPAN), y = POSITION.y + (dy * SPAN)}
end

describe("regions refresh queue", function()
  before_each(function()
    scene.set_up(POSITION, FAR_POSITION)
    player().teleport(POSITION, surface())
  end)

  after_each(function()
    scene.tear_down()
    player().teleport({x = 0, y = 0}, surface())
  end)

  it("a tree-loss note queues its region so processing updates the cached report", function()
    local tick = game.tick
    regions.note_tree_loss(surface().index, POSITION, 1, tick)

    local stale = regions.get_region_report_at_position(surface(), POSITION)
    local result = regions.process_queue(10, tick)
    local refreshed = regions.get_region_report_at_position(surface(), POSITION)

    assert.equal(0, stale.recent_tree_loss)
    assert.equal(1, result.processed)
    assert.equal(0, result.queued)
    assert.equal(1, refreshed.recent_tree_loss)
    assert.equal(tick, refreshed.last_updated_tick)
  end)

  local note_functions = {
    {"note_squirrel_death", "recent_squirrel_deaths"},
    {"note_rough_handling", "recent_rough_handling"},
    {"note_successful_relocation", "recent_relocations"}
  }

  for _, entry in ipairs(note_functions) do
    local function_name, report_field = entry[1], entry[2]
    it(function_name .. " queues its region so processing updates the cached report", function()
      local tick = game.tick
      regions[function_name](surface().index, POSITION, 1, tick)

      local result = regions.process_queue(10, tick)
      local refreshed = regions.get_region_report_at_position(surface(), POSITION)

      assert.equal(1, result.processed)
      assert.equal(1, refreshed[report_field])
      assert.equal(tick, refreshed.last_updated_tick)
    end)
  end

  it("a relocation note also queues the destination region", function()
    local tick = game.tick
    local destination = {x = POSITION.x + SPAN, y = POSITION.y}

    regions.note_successful_relocation(surface().index, POSITION, 1, tick, destination)
    local result = regions.process_queue(10, tick)
    local destination_report = regions.get_region_report_at_position(surface(), destination)

    assert.equal(2, result.processed)
    assert.equal(tick, destination_report.last_updated_tick)
    -- the relocation event counts for the origin region only
    assert.equal(0, destination_report.recent_relocations)
  end)

  it("a relocation note does not queue a destination region that is current", function()
    local tick = game.tick
    local destination = {x = POSITION.x + SPAN, y = POSITION.y}
    regions.get_region_report_at_position(surface(), destination, {fresh = true, tick = tick})

    regions.note_successful_relocation(surface().index, POSITION, 1, tick, destination)
    local result = regions.process_queue(10, tick)

    assert.equal(1, result.processed)
  end)

  it("mark_dirty queues its region so processing recomputes it", function()
    local first = regions.process_queue(10, game.tick)
    regions.mark_dirty(surface().index, POSITION)
    local second = regions.process_queue(10, game.tick)

    assert.equal(0, first.processed)
    assert.equal(1, second.processed)
    assert.equal(game.tick, regions.get_region_report_at_position(surface(), POSITION).last_updated_tick)
  end)

  it("does not queue a noted region outside every player's active area", function()
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, game.tick)

    local result = regions.process_queue(10, game.tick)
    local report = regions.get_region_report_at_position(surface(), FAR_POSITION)

    assert.equal(0, result.processed)
    assert.equal(0, report.recent_tree_loss)
  end)

  it("refresh queues a dirty far region once a player comes near", function()
    local tick = game.tick
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, tick)
    player().teleport(FAR_POSITION, surface())

    local enqueued = regions.refresh_active_regions(true)
    local result = regions.process_queue(25, tick)
    local report = regions.get_region_report_at_position(surface(), FAR_POSITION)

    assert.is_true(enqueued >= 1)
    assert.equal(0, result.queued)
    assert.equal(1, report.recent_tree_loss)
  end)

  it("skips a queued region that a fresh read recomputed in the meantime", function()
    local tick = game.tick
    regions.note_tree_loss(surface().index, POSITION, 1, tick)
    regions.get_region_report_at_position(surface(), POSITION, {fresh = true, tick = tick})

    local result = regions.process_queue(10, tick)

    assert.equal(0, result.processed)
    assert.equal(0, result.queued)
  end)

  it("queues noted regions around the engineer and around the map view", function()
    local engineer = player().character
    local tick = game.tick
    player().set_controller({type = defines.controllers.remote, surface = surface(), position = FAR_POSITION})
    local view_position = player().position
    regions.note_tree_loss(surface().index, POSITION, 1, tick)
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, tick)
    local result = regions.process_queue(10, tick)
    player().set_controller({type = defines.controllers.character, character = engineer})

    assert.are.same(FAR_POSITION, view_position)
    assert.equal(2, result.processed)
  end)

  it("refreshes the regions around the map view when only the view moves", function()
    local engineer = player().character
    regions.refresh_active_regions(true)
    regions.process_queue(100, game.tick)
    player().set_controller({type = defines.controllers.remote, surface = surface(), position = FAR_POSITION})
    local enqueued = regions.refresh_active_regions(false)
    local enqueued_again = regions.refresh_active_regions(false)
    player().set_controller({type = defines.controllers.character, character = engineer})

    assert.is_true(enqueued >= 1)
    assert.equal(0, enqueued_again)
  end)

  it("calculates the regions around a player from the nearest to the farthest, in a fixed order", function()
    local tick = game.tick
    local waiting = {}
    for dx = -RADIUS, RADIUS do
      for dy = -RADIUS, RADIUS do
        waiting[#waiting + 1] = {dx = dx, dy = dy}
      end
    end
    local region_count = #waiting

    regions.refresh_active_regions(true)
    local order = {}
    local distances = {}
    while regions.process_queue(1, tick).processed == 1 do
      for index, offset in ipairs(waiting) do
        local report = regions.get_region_report_at_position(surface(), position_at(offset.dx, offset.dy))
        if report.last_updated_tick == tick then
          order[#order + 1] = offset.dx .. "," .. offset.dy
          distances[#distances + 1] = (offset.dx ^ 2) + (offset.dy ^ 2)
          table.remove(waiting, index)
          break
        end
      end
    end

    assert.equal(region_count, #order)
    for index = 2, #distances do
      assert.is_true(distances[index - 1] <= distances[index], "a farther region came before " .. order[index])
    end
    -- At the same distance, west comes before east, and then north before south.
    assert.equal("0,0 -1,0 0,-1 0,1 1,0 -1,-1 -1,1 1,-1 1,1", table.concat(order, " ", 1, 9))
  end)

  it("queues a region up to the active radius in every direction, and none beyond it", function()
    local beyond = RADIUS + 1
    local inside = {{RADIUS, RADIUS}, {-RADIUS, RADIUS}, {RADIUS, -RADIUS}, {-RADIUS, -RADIUS}}
    local outside = {{beyond, 0}, {-beyond, 0}, {0, beyond}, {0, -beyond}}

    for _, offset in ipairs(inside) do
      regions.mark_dirty(surface().index, position_at(offset[1], offset[2]))
    end
    assert.equal(#inside, regions.process_queue(100, game.tick).processed)

    for _, offset in ipairs(outside) do
      regions.mark_dirty(surface().index, position_at(offset[1], offset[2]))
    end
    assert.equal(0, regions.process_queue(100, game.tick).processed)
  end)

  it("tells whether it added the region", function()
    local tick = game.tick
    local index = surface().index

    assert.is_true(queue.enqueue_if_active(index, POSITION, tick))
    -- it waits already
    assert.is_false(queue.enqueue_if_active(index, POSITION, tick))
    regions.process_queue(1, tick)
    -- it is up to date
    assert.is_false(queue.enqueue_if_active(index, POSITION, tick))
    assert.is_false(queue.enqueue_if_active(index, FAR_POSITION, tick))
  end)

  it("uses the given tick to decide which regions are due", function()
    local tick = game.tick
    local later = tick + constants.region_update_interval
    regions.get_region_report_at_position(surface(), POSITION, {fresh = true, tick = tick})

    assert.is_true(queue.enqueue_if_active(surface().index, POSITION, later))
    assert.equal(1, regions.process_queue(1, later).processed)
    assert.equal(later, regions.get_region_report_at_position(surface(), POSITION).last_updated_tick)
  end)

  -- The test of a moving map view covers the east.
  local moves = {west = {-1, 0}, north = {0, -1}, south = {0, 1}}
  for direction, offset in pairs(moves) do
    it("adds the regions that come near when a player moves one region " .. direction, function()
      local tick = game.tick
      regions.refresh_active_regions(false)
      regions.process_queue(100, tick)
      player().teleport(position_at(offset[1], offset[2]), surface())

      regions.refresh_active_regions(false)
      regions.process_queue(100, tick)

      local edge = position_at(offset[1] * (RADIUS + 1), offset[2] * (RADIUS + 1))
      assert.equal(tick, regions.get_region_report_at_position(surface(), edge).last_updated_tick)
    end)
  end

  describe("with a second surface", function()
    local other_surface ---@type LuaSurface

    before_each(function()
      other_surface = game.create_surface("queue-test-" .. game.tick)
    end)

    after_each(function()
      player().teleport(POSITION, surface())
      game.delete_surface(other_surface)
    end)

    it("queues only regions of the surface where the player is", function()
      regions.mark_dirty(other_surface.index, POSITION)
      assert.equal(0, regions.process_queue(10, game.tick).processed)

      player().teleport(POSITION, other_surface)
      regions.mark_dirty(surface().index, POSITION)
      assert.equal(0, regions.process_queue(10, game.tick).processed)

      regions.mark_dirty(other_surface.index, POSITION)
      assert.equal(1, regions.process_queue(10, game.tick).processed)
    end)

    it("adds the regions of the new surface when a player changes the surface at the same position", function()
      local tick = game.tick

      for _, step in ipairs({{from = surface(), to = other_surface}, {from = other_surface, to = surface()}}) do
        storage.regions = {}
        player().teleport(POSITION, step.from)
        regions.refresh_active_regions(false)
        regions.process_queue(100, tick)
        player().teleport(POSITION, step.to)
        regions.refresh_active_regions(false)
        regions.process_queue(100, tick)

        assert.equal(tick, regions.get_region_report_at_position(step.to, POSITION).last_updated_tick)
      end
    end)
  end)
end)
