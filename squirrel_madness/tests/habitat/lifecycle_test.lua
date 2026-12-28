-- Behavioral tests for scripts/habitat/lifecycle.lua: how saplings mature, and how
-- nut trees are picked, recover, and are felled, with the effect on the region.
-- Also the edges: harvest_nut_tree scheduling, resolve_pending_replacements
-- with mixed due/not-due entries and its empty-list fast path, surface-scoped
-- maturation, and the per-surface filtering of all commands.

local habitat = require("scripts.habitat.module")
local lifecycle = require("scripts.habitat.lifecycle")
local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local world = require("scripts.habitat.world")

local surface = scene.surface

-- Origin placed well clear of the other tests.
local ORIGIN = {x = 1400, y = 1400}

local function player()
  return game.players[1]
end

---@param entries table?
---@return integer
local function count(entries)
  local total = 0
  for _ in pairs(entries or {}) do
    total = total + 1
  end
  return total
end

describe("habitat.lifecycle submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  ---@param name string
  ---@param position MapPosition?
  ---@return LuaEntity
  local function new_entity(name, position)
    local entity = surface().create_entity({
      name = name,
      position = position or ORIGIN,
      force = "neutral"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  it("resolve_pending_replacements is a no-op when nothing is pending", function()
    assert.equal(0, lifecycle.resolve_pending_replacements(game.tick + 10, surface().index))
  end)

  it("schedules a harvested-tree replacement and reports success without removing the tree", function()
    local position = {x = ORIGIN.x, y = ORIGIN.y}
    local nut_tree = new_entity(constants.names.nut_tree, position)

    local ok = lifecycle.harvest_nut_tree(nut_tree, 500)

    assert.is_true(ok)
    assert.equal(1, #storage.pending_entity_replacements)
    local scheduled = storage.pending_entity_replacements[1] ---@type table
    assert.equal(constants.names.nut_tree_harvested, scheduled.name)
    assert.equal(501, scheduled.due_tick)
    -- NOTE: harvest_nut_tree does not destroy the original entity. In runtime it
    -- is driven from the mining event, which removes the tree; called directly the
    -- original nut tree remains standing. Documented edge, asserted as-is.
    assert.is_true(nut_tree.valid)
  end)

  it("harvest_nut_tree rejects non-nut-tree entities", function()
    local sapling = new_entity(constants.names.nut_sapling, ORIGIN)
    assert.is_false(lifecycle.harvest_nut_tree(sapling, 500))
    assert.equal(0, #storage.pending_entity_replacements)
  end)

  it("only resolves replacements whose due tick has arrived", function()
    local due_position = {x = ORIGIN.x, y = ORIGIN.y}
    local future_position = {x = ORIGIN.x + 8, y = ORIGIN.y}

    storage.pending_entity_replacements = {
      {surface_index = surface().index, position = due_position, name = constants.names.nut_tree, due_tick = 100},
      {surface_index = surface().index, position = future_position, name = constants.names.nut_tree, due_tick = 10000}
    }

    local created = lifecycle.resolve_pending_replacements(200, surface().index)

    assert.equal(1, created)
    -- the not-yet-due replacement is retained for later
    assert.equal(1, #storage.pending_entity_replacements)
    assert.equal(10000, storage.pending_entity_replacements[1].due_tick)

    local created_tree = surface().find_entities_filtered({
      position = due_position,
      name = constants.names.nut_tree,
      limit = 1
    })[1]
    assert.is_not_nil(created_tree)
  end)

  it("re-registers a harvested nut tree when its scheduled replacement resolves", function()
    local position = {x = ORIGIN.x, y = ORIGIN.y}
    storage.pending_entity_replacements = {
      {
        surface_index = surface().index,
        position = position,
        name = constants.names.nut_tree_harvested,
        due_tick = 100
      }
    }

    local created = lifecycle.resolve_pending_replacements(200, surface().index)

    assert.equal(1, created)
    -- resolving a harvested-tree replacement re-enters the regrowth tracker
    assert.equal(1, count(storage.harvested_nut_trees))

    local harvested = surface().find_entities_filtered({
      position = position,
      name = constants.names.nut_tree_harvested,
      limit = 1
    })[1]
    assert.is_not_nil(harvested)
  end)

  it("registers a sapling with the configured maturation delay", function()
    local sapling = new_entity(constants.names.nut_sapling, ORIGIN)
    local record = lifecycle.register_sapling(sapling, 1000)

    assert.is_not_nil(record)
    assert.equal(1000 + constants.nut_sapling_growth_time, record.mature_tick)
    assert.equal(1, count(storage.saplings))
  end)

  it("tells the region about a new sapling and a removed one", function()
    local region = regions.mark_dirty(surface().index, ORIGIN)
    local sapling = new_entity(constants.names.nut_sapling, ORIGIN)

    region.dirty = false
    lifecycle.register_sapling(sapling, 1000)
    assert.is_true(region.dirty)

    region.dirty = false
    lifecycle.unregister_sapling(surface().index, ORIGIN)
    assert.is_true(region.dirty)
  end)

  it("only matures saplings that are due", function()
    local sapling = new_entity(constants.names.nut_sapling, ORIGIN)
    lifecycle.register_sapling(sapling, 1000)

    -- before the maturation tick: nothing matures
    assert.equal(0, lifecycle.mature_ready_saplings(1000, surface().index))
    assert.equal(1, count(storage.saplings))

    -- forcing the maturation tick to now matures it into a nut tree
    assert.equal(1, lifecycle.force_mature_all_saplings(2000, surface().index))
    assert.equal(0, count(storage.saplings))

    local matured = surface().find_entities_filtered({
      position = ORIGIN,
      name = constants.names.nut_tree,
      limit = 1
    })[1]
    assert.is_not_nil(matured)
  end)

  it("force_mature_all_saplings ignores saplings on other surfaces", function()
    local sapling = new_entity(constants.names.nut_sapling, ORIGIN)
    lifecycle.register_sapling(sapling, 1000)

    -- a non-matching surface index leaves the sapling untouched
    local other_surface = surface().index + 99
    assert.equal(0, lifecycle.force_mature_all_saplings(99999, other_surface))
    assert.equal(1, count(storage.saplings))
  end)

  ---@param name string
  ---@param on_surface LuaSurface?
  ---@return integer
  local function count_entities(name, on_surface)
    return (on_surface or surface()).count_entities_filtered({position = ORIGIN, radius = 20, name = name})
  end

  it("grows each sapling once, also when its time is already over", function()
    local started = game.tick
    local late_start = started + constants.nut_sapling_growth_time
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling), started)
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling, {x = ORIGIN.x + 8, y = ORIGIN.y}), late_start)

    local first_check = late_start + 1
    assert.equal(1, lifecycle.mature_ready_saplings(first_check))
    assert.equal(1, count_entities(constants.names.nut_tree))
    assert.equal(1, count_entities(constants.names.nut_sapling))
    assert.equal(0, lifecycle.mature_ready_saplings(first_check))

    assert.equal(1, lifecycle.mature_ready_saplings(first_check + constants.nut_sapling_growth_time))
    assert.equal(2, count_entities(constants.names.nut_tree))
    assert.equal(0, count_entities(constants.names.nut_sapling))
  end)

  it("lets a picked nut tree recover after the regrowth time, not before", function()
    local picked_tick = game.tick + 100
    lifecycle.register_harvested_nut_tree(new_entity(constants.names.nut_tree_harvested), picked_tick)

    local due_tick = picked_tick + constants.nut_tree_harvest_regrowth_time
    assert.equal(0, lifecycle.recover_ready_harvested_nut_trees(due_tick - 1))
    assert.equal(1, lifecycle.recover_ready_harvested_nut_trees(due_tick))
    assert.equal(1, count_entities(constants.names.nut_tree))
  end)

  it("keeps the saplings of a loaded save when new ones are planted", function()
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling), game.tick)
    -- In a save that was played for a while, the numbers of the earlier saplings are used up.
    storage.saplings = {[4] = storage.saplings[next(storage.saplings)]}
    storage.next_sapling_id = 5

    for offset = 8, 16, 8 do
      lifecycle.register_sapling(new_entity(constants.names.nut_sapling, {x = ORIGIN.x + offset, y = ORIGIN.y}), game.tick)
    end

    assert.equal(3, lifecycle.force_mature_all_saplings(game.tick))
  end)

  it("registers only entities of the right kind", function()
    local names = constants.names
    -- In the alphabet, the chest comes before all of them and the forest tree after them.
    local all_names = {"iron-chest", names.nut_sapling, names.nut_tree, names.nut_tree_harvested, "tree-01"}
    local register = {
      [names.nut_sapling] = lifecycle.register_sapling,
      [names.nut_tree] = lifecycle.harvest_nut_tree,
      [names.nut_tree_harvested] = lifecycle.register_harvested_nut_tree
    }

    for _, name in ipairs(all_names) do
      local entity = new_entity(name)
      for accepted_name, register_entity in pairs(register) do
        local accepted = register_entity(entity, game.tick)
        assert.equal(name == accepted_name, accepted ~= nil and accepted ~= false, accepted_name .. " got " .. name)
      end
      entity.destroy()
    end
  end)

  it("registers nothing for an entity that is missing or gone", function()
    local gone = new_entity(constants.names.nut_sapling)
    gone.destroy()

    assert.is_nil(lifecycle.register_sapling(nil))
    assert.is_nil(lifecycle.register_sapling(gone))
    assert.is_nil(lifecycle.register_harvested_nut_tree(nil))
    assert.is_nil(lifecycle.register_harvested_nut_tree(gone))
  end)

  describe("when the game creates no entity", function()
    local create_neutral_entity = world.create_neutral_entity

    before_each(function()
      world.create_neutral_entity = function()
        return nil
      end
    end)

    after_each(function()
      world.create_neutral_entity = create_neutral_entity
    end)

    it("tries again later for all picked nut trees", function()
      for offset = 0, 8, 8 do
        local nut_tree = new_entity(constants.names.nut_tree, {x = ORIGIN.x + offset, y = ORIGIN.y})
        lifecycle.harvest_nut_tree(nut_tree, game.tick)
        nut_tree.destroy()
      end

      assert.equal(0, lifecycle.resolve_pending_replacements(game.tick + 1))

      world.create_neutral_entity = create_neutral_entity
      assert.equal(2, lifecycle.resolve_pending_replacements(game.tick + 2))
      assert.equal(2, count_entities(constants.names.nut_tree_harvested))
    end)

    it("does not count a sapling as grown", function()
      lifecycle.register_sapling(new_entity(constants.names.nut_sapling), game.tick)
      assert.equal(0, lifecycle.force_mature_all_saplings(game.tick))
    end)
  end)

  -- The mod supports only one surface so far, so these tests let it support a second one.
  describe("with trees at the same place on two surfaces", function()
    local is_supported_surface = world.is_supported_surface
    local other_surface ---@type LuaSurface

    before_each(function()
      other_surface = scene.create_second_surface(ORIGIN)
      world.is_supported_surface = function()
        return true
      end
    end)

    after_each(function()
      world.is_supported_surface = is_supported_surface
    end)

    -- Puts the entity on both surfaces and registers it there. Then runs check with the surface that gets
    -- the command and the one that must stay as it is. Does this for each of the two surfaces.
    ---@param name string
    ---@param register fun(entity: LuaEntity, tick: integer)
    ---@param check fun(given: LuaSurface, untouched: LuaSurface)
    local function for_each_surface(name, register, check)
      for _, pair in ipairs({{surface(), other_surface}, {other_surface, surface()}}) do
        storage.saplings = {}
        storage.harvested_nut_trees = {}
        storage.pending_entity_replacements = {}
        for _, on_surface in ipairs(pair) do
          for _, old_entity in ipairs(on_surface.find_entities_filtered({position = ORIGIN, radius = 20})) do
            old_entity.destroy()
          end
          local entity = on_surface.create_entity({name = name, position = ORIGIN, force = "neutral"})
          assert.is_not_nil(entity)
          ---@cast entity -?
          register(entity, game.tick)
        end

        check(pair[1], pair[2])
      end
    end

    it("grows only the ready saplings of the given surface", function()
      local due_tick = game.tick + constants.nut_sapling_growth_time

      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, function(given, untouched)
        assert.equal(1, lifecycle.mature_ready_saplings(due_tick, given.index))
        assert.equal(1, count_entities(constants.names.nut_tree, given))
        assert.equal(1, count_entities(constants.names.nut_sapling, untouched))
      end)
    end)

    it("replaces only the picked nut trees of the given surface", function()
      for_each_surface(constants.names.nut_tree, lifecycle.harvest_nut_tree, function(given, untouched)
        assert.equal(1, lifecycle.resolve_pending_replacements(game.tick + 1, given.index))
        assert.equal(1, count_entities(constants.names.nut_tree_harvested, given))
        assert.equal(0, count_entities(constants.names.nut_tree_harvested, untouched))
      end)
    end)

    it("forces only the saplings of the given surface to grow", function()
      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, function(given)
        assert.equal(1, lifecycle.force_mature_all_saplings(game.tick, given.index))
        -- The sapling of the other surface still needs its whole time.
        assert.equal(0, lifecycle.mature_ready_saplings(game.tick))
      end)
    end)

    it("forces only the picked nut trees of the given surface to recover", function()
      for_each_surface(constants.names.nut_tree_harvested, lifecycle.register_harvested_nut_tree, function(given)
        assert.equal(1, lifecycle.force_recover_all_harvested_nut_trees(game.tick, given.index))
        assert.equal(0, lifecycle.recover_ready_harvested_nut_trees(game.tick))
      end)
    end)

    it("forgets only the sapling of the given surface", function()
      -- The sapling that stays has the lower id, so its entry would be the first one to go.
      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, function(untouched, given)
        lifecycle.unregister_sapling(given.index, ORIGIN)
        assert.equal(1, lifecycle.force_mature_all_saplings(game.tick))
        assert.equal(1, count_entities(constants.names.nut_tree, untouched))
      end)
    end)
  end)

  -- Raises the event of a built sapling, so that the mod registers it.
  ---@return LuaEntity
  local function plant_sapling()
    local sapling = surface().create_entity({
      name = constants.names.nut_sapling,
      position = ORIGIN,
      force = "neutral",
      raise_built = true
    })
    assert.is_not_nil(sapling)
    ---@cast sapling -?
    return sapling
  end

  it("matures planted saplings into nut trees and improves local habitat", function()
    local before = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )
    plant_sapling()

    assert.equal(1, remote.call(constants.mod_name, "force_mature_all_saplings", surface().index))

    local after = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    assert.equal(0, before.nut_tree_count)
    assert.equal(1, after.nut_tree_count)
    assert.equal(0, after.sapling_count)
    assert.is_true(after.forest_health > before.forest_health)
    assert.is_true(after.squirrel_trust > before.squirrel_trust)
  end)

  it("clears stale sapling records when the entity disappears before maturation", function()
    local sapling = plant_sapling()

    assert.equal(1, count(storage.saplings))

    sapling.destroy()

    assert.equal(1, count(storage.saplings))
    assert.equal(0, remote.call(constants.mod_name, "force_mature_all_saplings", surface().index))
    assert.equal(0, count(storage.saplings))
  end)

  it("unregisters sapling records when removal bookkeeping runs", function()
    plant_sapling()

    assert.equal(1, count(storage.saplings))

    habitat.unregister_sapling(surface().index, ORIGIN)

    assert.equal(0, count(storage.saplings))
  end)

  describe("when another mod moves trees", function()
    ---@param dx number
    ---@return MapPosition.struct
    local function at(dx)
      return {x = ORIGIN.x + dx, y = ORIGIN.y}
    end

    ---@param tree LuaEntity
    ---@param position MapPosition
    local function move(tree, position)
      assert.is_true(tree.teleport(position, nil, true))
    end

    it("keeps the growth of each sapling when a row of them moves by its own spacing", function()
      local saplings = {}
      storage.saplings = {}
      for index = 1, 3 do
        saplings[index] = new_entity(constants.names.nut_sapling, at(index * 3))
        -- The first sapling has the highest id, so the ids do not follow the order of the moves.
        storage.saplings[4 - index] = {
          surface_index = surface().index, position = at(index * 3), mature_tick = game.tick + index * 1000
        }
      end
      storage.next_sapling_id = 4

      -- For a moment, each one stands on the place of the next one.
      for index, sapling in ipairs(saplings) do
        move(sapling, at(index * 3 + 3))
      end

      local mature_ticks = {}
      for _, entry in pairs(storage.saplings --[[@as table<integer, TrackedTree>]]) do
        mature_ticks[entry.position.x - ORIGIN.x] = entry.mature_tick - game.tick
      end
      assert.same({[6] = 1000, [9] = 2000, [12] = 3000}, mature_ticks)
    end)

    it("forgets the growth of a sapling that is gone when another one moves to its place", function()
      local moved = new_entity(constants.names.nut_sapling, at(0))
      local gone = new_entity(constants.names.nut_sapling, at(6))
      lifecycle.register_sapling(moved, 100)
      lifecycle.register_sapling(gone, 200)
      gone.destroy()

      move(moved, at(6))

      assert.equal(1, count(storage.saplings))
      local _, entry = next(storage.saplings --[[@as table<integer, TrackedTree>]])
      assert.same({
        surface_index = surface().index, position = at(6), mature_tick = 100 + constants.nut_sapling_growth_time
      }, entry)
    end)

    for name, tracking in pairs({
      [constants.names.nut_sapling] = {
        entries = "saplings", register = "register_sapling", growth_time = constants.nut_sapling_growth_time
      },
      [constants.names.nut_tree_harvested] = {
        entries = "harvested_nut_trees",
        register = "register_harvested_nut_tree",
        growth_time = constants.nut_tree_harvest_regrowth_time
      }
    }) do
      it("keeps the growth of a tree that moves onto another one, which then goes away: " .. name, function()
        local moved = new_entity(name, at(0))
        local below = new_entity(name, at(6))
        lifecycle[tracking.register](moved, 200)
        lifecycle[tracking.register](below, 100)

        move(moved, at(6))
        below.destroy({raise_destroy = true})

        assert.equal(1, count(storage[tracking.entries]))
        local _, entry = next(storage[tracking.entries] --[[@as table<integer, TrackedTree>]])
        assert.same({
          surface_index = surface().index, position = at(6), mature_tick = 200 + tracking.growth_time
        }, entry)
      end)
    end
  end)

  describe("when the engineer mines nut trees", function()
    local old_position ---@type MapPosition

    before_each(function()
      old_position = player().physical_position
      player().get_main_inventory().clear()
    end)

    after_each(function()
      player().get_main_inventory().clear()
      player().teleport(old_position, surface())
    end)

    it("harvests nut trees without counting as deforestation", function()
      local position = {x = ORIGIN.x + 12, y = ORIGIN.y}
      local nut_tree = surface().create_entity({
        name = constants.names.nut_tree,
        position = position,
        force = "neutral"
      })
      local before = remote.call(
        constants.mod_name,
        "force_recompute_at_position",
        surface().index,
        position.x,
        position.y
      )

      player().teleport({x = position.x + 1, y = position.y}, surface())

      assert.is_not_nil(nut_tree)
      ---@cast nut_tree -?
      assert.is_true(player().mine_entity(nut_tree, true))
      assert.equal(1, habitat.resolve_pending_replacements(game.tick + 1, surface().index))

      local after = remote.call(
        constants.mod_name,
        "force_recompute_at_position",
        surface().index,
        position.x,
        position.y
      )
      local harvested = surface().find_entities_filtered({
        position = position,
        name = constants.names.nut_tree_harvested,
        limit = 1
      })[1]

      local expected_nuts = 0
      for _, product in ipairs(prototypes.entity[constants.names.nut_tree].mineable_properties.products or {}) do
        if product.name == constants.names.nut then
          expected_nuts = product.amount or product.amount_max
        end
      end

      assert.is_not_nil(harvested)
      assert.is_true(expected_nuts > 0)
      assert.equal(expected_nuts, player().get_main_inventory().get_item_count(constants.names.nut))
      -- two harvests must stock a feeder past the threshold, or the mitigation loop stays tedious
      assert.is_true((expected_nuts * 2) >= constants.stocked_feeder_threshold)
      assert.equal(0, after.recent_tree_loss)
      assert.equal(0, after.recent_tree_loss_penalty)
      assert.equal(before.tree_count, after.tree_count)
      assert.equal(0, after.nut_tree_count)
      assert.equal(1, after.harvested_nut_tree_count)
      -- harvesting is the primary way to stock feeders, so it must not cost standing
      assert.equal(before.nut_tree_bonus, after.nut_tree_bonus)
      assert.equal(before.forest_health, after.forest_health)
      assert.equal(before.squirrel_trust, after.squirrel_trust)
      assert.is_true(storage.force_tutorials[player().force.index].harvest_hint)
    end)

    it("yields vanilla tree wood when a picked nut tree is felled", function()
      ---@param prototype_name string
      ---@return integer
      local function wood_yield(prototype_name)
        local products = prototypes.entity[prototype_name].mineable_properties.products

        for _, product in ipairs(products or {}) do
          if product.name == "wood" then
            return product.amount or product.amount_max
          end
        end

        return 0
      end

      local vanilla_wood = wood_yield("tree-05")
      local picked_wood = wood_yield(constants.names.nut_tree_harvested)

      assert.is_true(vanilla_wood > 0)
      assert.equal(vanilla_wood, picked_wood)

      local position = {x = ORIGIN.x + 28, y = ORIGIN.y + 12}
      local picked = surface().create_entity({
        name = constants.names.nut_tree_harvested,
        position = position,
        force = "neutral"
      })

      assert.is_not_nil(picked)
      ---@cast picked -?

      player().teleport({x = position.x + 1, y = position.y}, surface())

      assert.is_true(player().mine_entity(picked, true))

      local after = remote.call(
        constants.mod_name,
        "force_recompute_at_position",
        surface().index,
        position.x,
        position.y
      )

      assert.equal(vanilla_wood, player().get_main_inventory().get_item_count("wood"))
      -- felling is the permanent choice, so unlike harvesting it does cost standing
      assert.is_true(after.recent_tree_loss > 0)
      assert.equal(0, after.harvested_nut_tree_count)
    end)

    it("lets picked nut trees recover into mature nut trees", function()
      local position = {x = ORIGIN.x + 20, y = ORIGIN.y}
      local nut_tree = surface().create_entity({
        name = constants.names.nut_tree,
        position = position,
        force = "neutral"
      })

      player().teleport({x = position.x + 1, y = position.y}, surface())

      assert.is_not_nil(nut_tree)
      ---@cast nut_tree -?
      assert.is_true(player().mine_entity(nut_tree, true))
      assert.equal(1, habitat.resolve_pending_replacements(game.tick + 1, surface().index))
      assert.equal(1, count(storage.harvested_nut_trees))
      assert.equal(
        1,
        habitat.force_recover_all_harvested_nut_trees(
          game.tick + constants.nut_tree_harvest_regrowth_time,
          surface().index
        )
      )

      local recovered = surface().find_entities_filtered({
        position = position,
        name = constants.names.nut_tree,
        limit = 1
      })[1]

      assert.is_not_nil(recovered)
      assert.equal(0, count(storage.harvested_nut_trees))
    end)
  end)
end)
