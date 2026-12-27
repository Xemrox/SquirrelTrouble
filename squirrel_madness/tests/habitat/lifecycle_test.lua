-- Behavioral tests for scripts/habitat/lifecycle.lua: how saplings mature, and how
-- nut trees are picked, recover, and are felled, with the effect on the region.
-- Also the edges: harvest_nut_tree scheduling, resolve_pending_replacements
-- with mixed due/not-due entries and its empty-list fast path, surface-scoped
-- maturation, and the per-surface filtering of force_mature_all_saplings.

local habitat = require("scripts.habitat.module")
local lifecycle = require("scripts.habitat.lifecycle")
local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")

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
