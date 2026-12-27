-- Behavioral tests for scripts/feeders/module.lua: the records of feeders (register, unregister, rebuild, and a
-- record whose feeder is gone or replaced), and that a feeder keeps everything while it is filled and emptied.

local feeders = require("scripts.feeders.module")
local regions = require("scripts.regions.module")
local constants = require("scripts.constants")

local ORIGIN = {x = 1200, y = 1200}
local spawned ---@type LuaEntity[]

---@return LuaSurface
local function surface()
  return game.surfaces["nauvis"] or game.surfaces[1]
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

describe("feeders.module tracking", function()
  before_each(function()
    storage.feeders = {}
    storage.regions = {}
    spawned = {}
    surface().request_to_generate_chunks(ORIGIN, 2)
    surface().force_generate_chunk_requests()
  end)

  after_each(function()
    for _, entity in ipairs(spawned or {}) do
      if entity and entity.valid then
        entity.destroy()
      end
    end
    for _, entity in ipairs(surface().find_entities_filtered({
      area = {{ORIGIN.x - 64, ORIGIN.y - 64}, {ORIGIN.x + 64, ORIGIN.y + 64}},
      name = constants.feeder_entity_names
    })) do
      if entity.valid then
        entity.destroy()
      end
    end
    storage.feeders = {}
    storage.regions = {}
    spawned = {}
  end)

  ---@param name string?
  ---@param position MapPosition?
  ---@return LuaEntity
  local function new_feeder(name, position)
    local entity = surface().create_entity({
      name = name or constants.names.feeder,
      position = position or ORIGIN,
      force = "player"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    spawned[#spawned + 1] = entity
    return entity
  end

  it("identifies feeder entities and rejects non-feeders", function()
    local feeder = new_feeder()
    assert.is_true(feeders.is_feeder_entity(feeder))
    assert.is_falsy(feeders.is_feeder_entity(nil))
  end)

  it("registers a feeder record keyed by unit_number", function()
    local feeder = new_feeder()
    local record = feeders.register(feeder)

    assert.is_not_nil(record)
    assert.equal(surface().index, record.surface_index)
    assert.is_false(record.stocked)
    assert.is_not_nil(storage.feeders[feeder.unit_number])
  end)

  it("marks the record stocked when registered above the threshold", function()
    local feeder = new_feeder()
    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })
    local record = feeders.register(feeder)
    assert.is_true(record.stocked)
  end)

  it("unregisters by entity and by raw unit_number", function()
    local first = new_feeder()
    local first_unit = first.unit_number
    feeders.register(first)
    feeders.unregister(first)
    assert.is_nil(storage.feeders[first_unit])

    local second = new_feeder(constants.names.feeder, {x = ORIGIN.x + 4, y = ORIGIN.y})
    local second_unit = second.unit_number
    feeders.register(second)
    feeders.unregister(second_unit)
    assert.is_nil(storage.feeders[second_unit])
  end)

  it("rebuild_tracking drops stale records and re-registers live feeders", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    -- a stale record for an entity that no longer exists
    storage.feeders[999999] = {surface_index = surface().index, position = {x = 0, y = 0}}

    feeders.rebuild_tracking(surface().index)

    assert.is_nil(storage.feeders[999999])
    assert.is_not_nil(storage.feeders[feeder.unit_number])
    assert.equal(1, count(storage.feeders))
  end)

  it("rebuild_tracking only touches the requested surface's records", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    -- a record on a different (non-matching) surface index must survive
    storage.feeders[888888] = {surface_index = surface().index + 50, position = {x = 0, y = 0}}

    feeders.rebuild_tracking(surface().index)

    assert.is_not_nil(storage.feeders[888888])
    assert.is_not_nil(storage.feeders[feeder.unit_number])
  end)

  it("sync_registered removes records whose entity has disappeared", function()
    local feeder = new_feeder()
    local unit = feeder.unit_number
    feeders.register(feeder)
    feeder.destroy()

    local changed = feeders.sync_registered(surface().index)

    assert.equal(0, changed)
    assert.is_nil(storage.feeders[unit])
  end)

  it("sync_registered moves the record to another feeder that replaced a stocked one without an event", function()
    local old = new_feeder()
    old.insert({name = constants.names.nut, count = constants.stocked_feeder_threshold})
    feeders.register(old)
    local old_unit = old.unit_number
    local region = regions.mark_dirty(surface().index, ORIGIN)
    region.dirty = false
    old.destroy()
    local new = new_feeder()

    feeders.sync_registered(surface().index)

    assert.is_nil(storage.feeders[old_unit])
    assert.equal(1, count(storage.feeders))
    assert.equal(0, storage.feeders[new.unit_number].nut_count)
    -- The region lost a stocked feeder, so its score must be computed again.
    assert.is_true(region.dirty)
  end)

  it("sync_entity marks the region dirty when an empty feeder is refilled", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    local region = regions.mark_dirty(surface().index, ORIGIN)
    region.dirty = false
    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })

    local _, _, stocked_changed = feeders.sync_entity(feeder)

    assert.is_true(stocked_changed)
    assert.is_true(region.dirty)
  end)
end)

-- The steel feeder has two slots, so it has room for a slot limit and for another item.
describe("feeders.module filling and emptying", function()
  local NUT = constants.names.nut
  local old_position ---@type MapPosition

  ---@return LuaPlayer
  local function player()
    return game.players[1]
  end

  local function clean()
    player().opened = nil
    for _, entity in ipairs(surface().find_entities_filtered({position = ORIGIN, radius = 12})) do
      if entity.type ~= "character" then
        entity.destroy()
      end
    end
    storage.feeders = {}
    storage.regions = {}
  end

  before_each(function()
    surface().request_to_generate_chunks(ORIGIN, 2)
    surface().force_generate_chunk_requests()
    old_position = player().physical_position
    -- A player can only open a feeder within reach.
    player().teleport({x = ORIGIN.x + 4, y = ORIGIN.y}, surface())
    clean()
  end)

  after_each(function()
    clean()
    player().teleport(old_position, surface())
  end)

  ---@param name string
  ---@param position MapPosition
  ---@param quality string?
  ---@return LuaEntity
  local function create(name, position, quality)
    local entity = surface().create_entity({name = name, position = position, force = "player", quality = quality})
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  ---@param feeder LuaEntity
  ---@return LuaInventory
  local function slots(feeder)
    return feeder.get_inventory(defines.inventory.chest) --[[@as LuaInventory]]
  end

  -- Gives the feeder one of everything that a player can set on it.
  ---@param feeder LuaEntity
  local function set_up(feeder)
    feeder.health = 77
    slots(feeder)[2].set_stack({name = "firearm-magazine", count = 2, ammo = 3, health = 0.5})
    slots(feeder).set_bar(2)

    local chest = create("wooden-chest", {x = ORIGIN.x + 2, y = ORIGIN.y})
    for _, id in ipairs({defines.wire_connector_id.circuit_red, defines.wire_connector_id.circuit_green}) do
      local connector = feeder.get_wire_connector(id, true) --[[@as LuaWireConnector]]
      assert.is_true(connector.connect_to(chest.get_wire_connector(id, true) --[[@as LuaWireConnector]]))
    end
    local settings = feeder.get_or_create_control_behavior() --[[@as LuaContainerControlBehavior]]
    settings.read_contents = false
    settings.read_empty_slots = true
    settings.empty_slots_signal = {type = "virtual", name = "signal-A"}

    local request = surface().create_entity({
      name = "item-request-proxy",
      position = feeder.position,
      force = "player",
      target = feeder,
      modules = {{
        id = {name = NUT},
        items = {in_inventory = {{inventory = defines.inventory.chest, stack = 0, count = 7}}}
      }}
    })
    assert.is_not_nil(request)
    player().opened = feeder
  end

  -- Everything of a feeder except its nuts.
  ---@param feeder LuaEntity
  ---@return table<string, any>
  local function state(feeder)
    local other_item = slots(feeder)[2]
    local settings = feeder.get_or_create_control_behavior() --[[@as LuaContainerControlBehavior]]
    local request = feeder.item_request_proxy
    local upgrade, upgrade_quality = feeder.get_upgrade_target()
    local wires = {}
    for id, connector in pairs(feeder.get_wire_connectors(false)) do
      for _, connection in ipairs(connector.connections) do
        wires[#wires + 1] = {id, connection.target.owner.unit_number}
      end
    end
    return {
      unit_number = feeder.unit_number,
      name = feeder.name,
      quality = feeder.quality.name,
      health = feeder.health,
      last_user = feeder.last_user and feeder.last_user.index,
      slot_limit = slots(feeder).get_bar(),
      other_item = {other_item.name, other_item.count, other_item.ammo, other_item.health},
      wires = wires,
      settings = {settings.read_contents, settings.read_empty_slots, settings.empty_slots_signal},
      request = request and request.insert_plan,
      upgrade = upgrade and {upgrade.name, upgrade_quality.name},
      deconstruction = feeder.to_be_deconstructed(),
      window = player().opened == feeder
    }
  end

  ---@type table<string, fun(feeder: LuaEntity)>
  local ORDERS = {
    -- Without the quality mod, robots can bring only normal quality.
    ["an upgrade order"] = function(feeder)
      assert.is_true(feeder.order_upgrade({
        target = {name = feeder.name, quality = "normal"}, force = "player", player = player()
      }))
    end,
    ["a deconstruction order"] = function(feeder)
      assert.is_true(feeder.order_deconstruction("player", player()))
    end
  }

  for title, order in pairs(ORDERS) do
    it("changes nothing else on a feeder with " .. title, function()
      -- The base game has this quality besides "normal", so the test needs no other mod.
      local feeder = create(constants.names.steel_feeder, ORIGIN, "quality-unknown")
      set_up(feeder)
      order(feeder)
      feeders.register(feeder)
      local before = state(feeder)
      assert.equal(2, #before.wires)

      for _, nuts in ipairs({1, 0, 5}) do
        slots(feeder)[1].set_stack(nuts > 0 and {name = NUT, count = nuts} or nil)
        feeders.sync_registered(surface().index)

        assert.is_true(feeder.valid)
        assert.same(before, state(feeder))
        assert.equal(nuts, slots(feeder).get_item_count(NUT))
        assert.equal(1, count(storage.feeders))
        assert.equal(nuts, storage.feeders[feeder.unit_number].nut_count)
      end
    end)
  end
end)
