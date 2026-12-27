-- Behavioral tests for scripts/squirrels/target.lua. Exercises the real
-- serialization and resolution logic against live entities so the decomposition
-- of the squirrel runtime cannot silently change target handling.

local constants = require("scripts.constants")
local target_ops = require("scripts.squirrels.target")

local function surface()
  return game.surfaces["nauvis"] or game.surfaces[1]
end

describe("squirrels.target submodule", function()
  local entity ---@type LuaEntity?

  before_each(function()
    entity = surface().create_entity({
      name = "transport-belt",
      position = {x = 220, y = 220},
      force = game.forces.player
    })
    assert.is_not_nil(entity)
  end)

  after_each(function()
    if entity and entity.valid then
      entity.destroy()
    end
  end)

  it("returns a valid entity reference and nil for invalid ones", function()
    assert.equal(entity, target_ops.resolve_entity_reference(entity))
    assert.is_nil(target_ops.resolve_entity_reference(nil))

    entity.destroy()
    assert.is_nil(target_ops.resolve_entity_reference(entity))
  end)

  it("keys a target by its unit number, or by its place when it has none", function()
    ---@cast entity -?
    assert.equal(tostring(entity.unit_number), target_ops.target_key(entity))

    local tree = surface().create_entity({name = "tree-01", position = {x = 226.5, y = 220.5}})
    ---@cast tree -?
    assert.is_nil(tree.unit_number)
    local key = target_ops.target_key(tree)
    tree.destroy()
    assert.is_truthy(string.find(key, surface().index .. ":tree-01:", 1, true))
  end)

  it("serializes a target with a cloned position", function()
    local target = target_ops.serialize_target(entity, "chest", "iron-plate", 3)

    assert.equal("chest", target.target_type)
    assert.equal(entity, target.entity)
    assert.equal(entity.unit_number, target.unit_number)
    assert.equal(entity.name, target.name)
    assert.equal("iron-plate", target.item_name)
    assert.equal(3, target.count)
    assert.equal(entity.position.x, target.position.x)
    assert.equal(entity.position.y, target.position.y)
    assert.is_false(rawequal(entity.position, target.position))
    assert.is_nil(target_ops.serialize_target(nil, "chest"))
  end)

  it("defaults count to 1 when omitted", function()
    local target = target_ops.serialize_target(entity, "chest")
    assert.equal(1, target.count)
  end)

  it("resolves a target reference from a live entity", function()
    local target = target_ops.serialize_target(entity, "chest")
    assert.equal(entity, target_ops.resolve_target_reference(entity.surface.index, target))
    assert.is_nil(target_ops.resolve_target_reference(entity.surface.index, nil))
  end)

  it("falls back to position/name lookup when the cached entity is gone", function()
    local target = target_ops.serialize_target(entity, "chest")
    local surface_index = entity.surface.index
    entity.destroy()

    -- Stale reference and unit number can no longer resolve; the position+name
    -- find filter must recover the freshly recreated entity.
    local replacement = surface().create_entity({
      name = "transport-belt",
      position = {x = 220, y = 220},
      force = game.forces.player
    })

    local resolved = target_ops.resolve_target_reference(surface_index, target)
    assert.equal(replacement, resolved)
    replacement.destroy()
  end)

  -- What migrations/2026-12-27-one-feeder-entity.lua calls, because a test cannot run a migration.
  it("finds the feeders of a save from when an empty feeder was its own entity", function()
    local old_squirrels = storage.squirrels
    local wooden = surface().create_entity({name = constants.names.feeder, position = {x = 224.5, y = 220.5}, force = "player"})
    local steel = surface().create_entity({name = constants.names.steel_feeder, position = {x = 228.5, y = 220.5}, force = "player"})

    ---@param feeder LuaEntity?
    ---@param old_name string
    ---@return SquirrelTarget
    local function old_target(feeder, old_name)
      local target = target_ops.serialize_target(feeder, "feeder") --[[@as SquirrelTarget]]
      target.entity = nil
      target.name = old_name
      return target
    end

    local both = {
      target = old_target(wooden, "squirrel-feeder-empty"),
      excursion_target = old_target(steel, "steel-squirrel-feeder-empty")
    }
    local belt = {excursion_target = target_ops.serialize_target(entity, "belt")}
    storage.squirrels = {both, belt, {}}
    target_ops.rename_old_feeders()
    storage.squirrels = old_squirrels

    assert.equal(wooden, target_ops.resolve_target_reference(surface().index, both.target))
    assert.equal(steel, target_ops.resolve_target_reference(surface().index, both.excursion_target))
    assert.equal("transport-belt", belt.excursion_target.name)
    wooden.destroy()
    steel.destroy()
  end)
end)
