-- Behavioral tests for scripts/squirrels/stash.lua. Exercises the
-- real stash bookkeeping
-- against live stash entities, inventories and storage so the ongoing
-- decomposition of the squirrel runtime cannot silently change stash behavior.

local constants = require("scripts.constants")
local scene = require("tests.scene")
local stash = require("scripts.squirrels.stash")

local REGION_X, REGION_Y = 5, 5
local ORIGIN = {x = 300, y = 300}
local surface = scene.surface

describe("squirrels.stash submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)
  after_each(scene.tear_down)

  ---@param position MapPosition?
  ---@return LuaEntity
  local function new_stash_entity(position)
    local entity = surface().create_entity({
      name = constants.names.stash,
      position = position or ORIGIN,
      force = "neutral"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  -- Registers a stash some tiles to the east of the origin.
  ---@param offset number
  ---@return LuaEntity
  ---@return integer
  local function register_stash_at(offset)
    local entity = new_stash_entity({x = ORIGIN.x + offset, y = ORIGIN.y})
    return entity, stash.register_stash(entity, REGION_X, REGION_Y) --[[@as integer]]
  end

  ---@param entity LuaEntity
  local function block_stash(entity)
    entity.get_inventory(defines.inventory.chest).set_bar(1)
  end

  ---@return SquirrelRecord
  local function squirrel_of_region()
    return ({
      surface_index = surface().index,
      region_x = REGION_X,
      region_y = REGION_Y,
      home_position = ORIGIN
    }) --[[@as SquirrelRecord]]
  end

  ---@return integer[]
  local function listed_ids()
    local ids = {}
    for _, match in ipairs(stash.available_region_stashes(surface().index, REGION_X, REGION_Y)) do
      ids[#ids + 1] = match.stash_id
    end
    return ids
  end

  it("registers a stash and lists it for its region", function()
    local entity = new_stash_entity()
    local stash_id = stash.register_stash(entity, REGION_X, REGION_Y)

    assert.is_number(stash_id)
    local matches = stash.available_region_stashes(surface().index, REGION_X, REGION_Y)
    assert.equal(1, #matches)
    assert.equal(stash_id, matches[1].stash_id)
  end)

  it("tracks stash target counts as records claim and release stashes", function()
    local record = ({}) --[[@as SquirrelRecord]]
    stash.set_record_stash(record, 7)
    assert.equal(7, record.stash_id)
    assert.equal(1, storage.squirrel_stash_target_counts[7])

    stash.set_record_stash(record, 9)
    assert.equal(9, record.stash_id)
    assert.is_nil(storage.squirrel_stash_target_counts[7])
    assert.equal(1, storage.squirrel_stash_target_counts[9])

    stash.set_record_stash(record, nil)
    assert.is_nil(record.stash_id)
    assert.is_nil(storage.squirrel_stash_target_counts[9])
  end)

  it("keeps an empty stash until the last squirrel gives it up", function()
    local entity, stash_id = register_stash_at(0)
    local first, second = squirrel_of_region(), squirrel_of_region()
    stash.set_record_stash(first, stash_id)
    stash.set_record_stash(second, stash_id)

    stash.set_record_stash(first, nil)
    stash.cleanup_empty_stashes()
    assert.is_true(entity.valid)

    stash.set_record_stash(second, nil)
    stash.cleanup_empty_stashes()
    assert.is_false(entity.valid)
  end)

  it("leaves no count behind when a squirrel gives up a stash that is gone", function()
    local _, stash_id = register_stash_at(0)
    local record = squirrel_of_region()
    stash.set_record_stash(record, stash_id)
    stash.unregister_stash(surface().index, stash_id)

    stash.set_record_stash(record, nil)

    assert.is_nil(record.stash_id)
    assert.is_nil(storage.squirrel_stash_target_counts[stash_id])
  end)

  it("counts nothing when there is no squirrel", function()
    stash.set_record_stash(nil, 7)

    assert.is_nil(storage.squirrel_stash_target_counts[7])
  end)

  it("lists the stashes of a region by age, not by the order in the index", function()
    -- Puts the stashes into the index with the highest id first.
    local expected = {}
    for index = 5, 1, -1 do
      storage.next_squirrel_stash_id = 5000 + index
      local _, stash_id = register_stash_at(index * 2)
      table.insert(expected, 1, stash_id)
    end

    assert.same(expected, listed_ids())
  end)

  it("drops a stash that is gone from the list of its region", function()
    local gone, gone_id = register_stash_at(0)
    local _, kept_id = register_stash_at(4)
    gone.destroy()

    assert.same({kept_id}, listed_ids())
    assert.is_nil(storage.squirrel_stashes[surface().index][gone_id])
  end)

  it("removes only the given stash from its region", function()
    local _, removed_id = register_stash_at(0)
    local _, kept_id = register_stash_at(4)

    stash.unregister_stash(surface().index, removed_id)
    assert.same({kept_id}, listed_ids())

    -- a second removal finds nothing and changes nothing
    stash.unregister_stash(surface().index, removed_id)
    assert.same({kept_id}, listed_ids())
  end)

  it("does not register a stash that is gone", function()
    local entity = new_stash_entity()
    entity.destroy()

    assert.is_nil(stash.register_stash(entity, REGION_X, REGION_Y))
    assert.is_nil(stash.register_stash(nil, REGION_X, REGION_Y))
    assert.same({}, listed_ids())
  end)

  it("creates a new stash when a squirrel has none in range", function()
    local record = ({
      surface_index = surface().index,
      region_x = REGION_X,
      region_y = REGION_Y,
      home_position = ORIGIN
    }) --[[@as SquirrelRecord]]

    local entity = stash.ensure_stash(record, {name = constants.names.nut, count = 1}, ORIGIN)

    assert.is_not_nil(entity)
    assert.equal(constants.names.stash, entity.name)
    assert.is_number(record.stash_id)
    assert.equal(1, #stash.available_region_stashes(surface().index, REGION_X, REGION_Y))
  end)

  it("reuses an existing acceptable stash in the region", function()
    local existing = new_stash_entity()
    local existing_id = stash.register_stash(existing, REGION_X, REGION_Y)
    local record = ({
      surface_index = surface().index,
      region_x = REGION_X,
      region_y = REGION_Y,
      home_position = ORIGIN
    }) --[[@as SquirrelRecord]]

    local entity = stash.ensure_stash(record, {name = constants.names.nut, count = 1}, ORIGIN)

    assert.equal(existing.unit_number, entity.unit_number)
    assert.equal(existing_id, record.stash_id)
  end)

  it("lets a squirrel keep its stash when the region has an older one", function()
    register_stash_at(0)
    local own, own_id = register_stash_at(4)
    local record = squirrel_of_region()
    stash.set_record_stash(record, own_id)

    local entity = stash.ensure_stash(record, {name = constants.names.nut, count = 1}, ORIGIN)

    assert.equal(own, entity)
    assert.equal(own_id, record.stash_id)
  end)

  it("creates a stash at the given origin, or else at the home of the squirrel", function()
    -- The game moves a stash to the middle of its tile, so both places are there already.
    local home = {x = ORIGIN.x + 0.5, y = ORIGIN.y + 0.5}
    local origin = {x = home.x + 6, y = home.y}
    local loot = {name = constants.names.nut, count = 1}
    local record = squirrel_of_region()
    record.home_position = home

    local at_origin = stash.ensure_stash(record, loot, origin)
    assert.is_not_nil(at_origin)
    ---@cast at_origin -?
    assert.same(origin, at_origin.position)

    block_stash(at_origin)
    local at_home = stash.ensure_stash(record, loot)
    assert.is_not_nil(at_home)
    ---@cast at_home -?
    assert.same(home, at_home.position)
  end)

  -- Without loot, a squirrel gets a new stash only while the region has room for one.
  ---@param count integer
  ---@return LuaEntity[] full_stashes
  ---@return LuaEntity? chosen
  ---@return SquirrelRecord
  local function ensure_without_loot(count)
    local full_stashes = {}
    for index = 1, count do
      full_stashes[index] = register_stash_at(index * 2)
      block_stash(full_stashes[index])
    end
    local record = squirrel_of_region()
    return full_stashes, stash.ensure_stash(record, nil, ORIGIN), record
  end

  it("creates another stash while the region is below its limit", function()
    local full_stashes, chosen, record = ensure_without_loot(constants.max_stashes_per_region - 1)

    assert.is_not_nil(chosen)
    assert.equal(#full_stashes + 1, #listed_ids())
    assert.equal(record.stash_id, listed_ids()[#full_stashes + 1])
  end)

  for name, extra in pairs({["at its limit"] = 0, ["above its limit"] = 1}) do
    it("uses the oldest stash when the region is " .. name, function()
      local full_stashes, chosen, record = ensure_without_loot(constants.max_stashes_per_region + extra)

      assert.equal(full_stashes[1], chosen)
      assert.equal(#full_stashes, #listed_ids())
      assert.equal(listed_ids()[1], record.stash_id)
    end)
  end

  it("reports whether a stash can accept an item stack", function()
    local entity = new_stash_entity()
    local stack = {name = constants.names.nut, count = 1}

    assert.is_true(stash.stash_can_accept(entity, stack))

    local inventory = entity.get_inventory(defines.inventory.chest)
    inventory.set_bar(1)
    assert.is_falsy(stash.stash_can_accept(entity, stack))
  end)

  it("totals the items held in an inventory", function()
    local entity = new_stash_entity()
    local inventory = entity.get_inventory(defines.inventory.chest)
    inventory.insert({name = constants.names.nut, count = 12})

    assert.equal(12, stash.inventory_total_count(inventory))
  end)

  it("counts no items without an inventory", function()
    assert.equal(0, stash.inventory_total_count(nil))
  end)

  ---@param position MapPosition
  ---@return integer
  local function trees_south_of(position)
    return surface().count_entities_filtered({
      type = "tree",
      area = {
        left_top = {
          x = position.x - constants.squirrel_stash_occlusion_width,
          y = position.y --[[@as number]]
        },
        right_bottom = {
          x = position.x + constants.squirrel_stash_occlusion_width,
          y = position.y + constants.squirrel_stash_occlusion_reach
        }
      }
    })
  end

  it("moves a stash out from behind a tree canopy", function()
    -- a trunk just south of the origin: nothing collides, but its canopy draws over the origin
    local tree = surface().create_entity({
      name = "tree-01",
      position = {x = ORIGIN.x, y = ORIGIN.y + 2},
      force = "neutral"
    })

    assert.is_not_nil(tree)
    assert.is_true(trees_south_of(ORIGIN) > 0)

    local chosen = stash.find_stash_position(surface(), ORIGIN)

    assert.is_not_nil(chosen)
    ---@cast chosen -?
    -- the chosen spot must not itself be in a canopy shadow
    assert.equal(0, trees_south_of(chosen))
    -- and it must still be a legal placement near the origin
    assert.is_true(surface().can_place_entity({
      name = constants.names.stash,
      position = chosen --[[@as MapPosition]],
      force = "neutral"
    }))
  end)

  it("still returns a position when every nearby spot is under canopy", function()
    -- Grid the area with trunks spaced widely enough that gaps remain placeable, but close enough
    -- that every gap sits in some trunk's canopy shadow. Packing them tighter would instead test the
    -- unrelated "no room at all" case, where there is genuinely nowhere to put a stash.
    local planted = 0
    for offset_x = -12, 12, 3 do
      for offset_y = -12, 12, 3 do
        local tree = surface().create_entity({
          name = "tree-01",
          position = {x = ORIGIN.x + offset_x, y = ORIGIN.y + offset_y},
          force = "neutral"
        })

        if tree then
          planted = planted + 1
        end
      end
    end

    assert.is_true(planted > 0)

    -- a hidden stash still beats losing the squirrel's hoard
    local chosen = stash.find_stash_position(surface(), ORIGIN)

    assert.is_not_nil(chosen)
    assert.is_true(surface().can_place_entity({
      name = constants.names.stash,
      position = chosen --[[@as MapPosition]],
      force = "neutral"
    }))
  end)

  it("uses the origin when the trees around it do not cover it", function()
    local beside = constants.squirrel_stash_occlusion_width + 1
    local too_far_south = constants.squirrel_stash_occlusion_reach + 1
    for _, offset in ipairs({{beside, 2}, {-beside, 2}, {0, too_far_south}, {0, -2}}) do
      assert.is_not_nil(surface().create_entity({
        name = "tree-01",
        position = {x = ORIGIN.x + offset[1], y = ORIGIN.y + offset[2]},
        force = "neutral"
      }))
    end

    assert.same(ORIGIN, stash.find_stash_position(surface(), ORIGIN))
  end)

  -- Plants a forest that covers every place in reach. With visible, it leaves out the trees that cover
  -- this place or stand on it. The origin is free, but covered.
  ---@param visible {x: number, y: number}? seen from the origin
  local function grow_forest(visible)
    local width, reach = constants.squirrel_stash_occlusion_width, constants.squirrel_stash_occlusion_reach
    -- With this spacing, each place has a tree at most width to its side and at most reach to its south.
    local column_spacing, row_spacing = 2 * width, reach
    local columns = math.ceil(constants.squirrel_stash_search_radius / column_spacing) + 1
    local rows = math.ceil(constants.squirrel_stash_search_radius / row_spacing) + 1
    -- More than half of a tree, so that the search does not have to find the exact place.
    local margin = 1

    for column = -columns, columns do
      for row = -rows, rows do
        local x, y = column * column_spacing, (row + 0.5) * row_spacing
        local covers_visible = visible
          and math.abs(x - visible.x) <= width + margin
          and y >= visible.y - margin
          and y <= visible.y + reach + margin
        if not covers_visible then
          assert.is_not_nil(surface().create_entity({
            name = "tree-01",
            position = {x = ORIGIN.x + x, y = ORIGIN.y + y},
            force = "neutral"
          }))
        end
      end
    end
  end

  it("uses the covered origin when no place nearby is visible", function()
    grow_forest()

    assert.is_true(trees_south_of(ORIGIN) > 0)
    assert.same(ORIGIN, stash.find_stash_position(surface(), ORIGIN))
  end)

  local far = constants.squirrel_stash_search_radius - 1
  for direction, visible in pairs({
    north = {x = 0, y = -far},
    ["east-northeast"] = {x = far * math.cos(math.pi / 8), y = -far * math.sin(math.pi / 8)},
    east = {x = far, y = 0},
    south = {x = 0, y = far},
    west = {x = -far, y = 0}
  }) do
    it("finds the only visible place of a forest in the " .. direction, function()
      grow_forest(visible)

      local chosen = stash.find_stash_position(surface(), ORIGIN)

      assert.is_not_nil(chosen)
      ---@cast chosen MapPosition.struct
      assert.equal(0, trees_south_of(chosen))
      local distance = math.sqrt((chosen.x - ORIGIN.x) ^ 2 + (chosen.y - ORIGIN.y) ^ 2)
      assert.is_true(distance <= constants.squirrel_stash_search_radius + 0.01)
    end)
  end

  it("destroys empty untargeted stashes and prunes stale references", function()
    local empty = new_stash_entity({x = ORIGIN.x, y = ORIGIN.y})
    local empty_id = stash.register_stash(empty, REGION_X, REGION_Y)

    local stocked = new_stash_entity({x = ORIGIN.x + 4, y = ORIGIN.y})
    local stocked_id = stash.register_stash(stocked, REGION_X, REGION_Y)
    stocked.get_inventory(defines.inventory.chest).insert({name = constants.names.nut, count = 3})

    local destroyed = stash.cleanup_empty_stashes(surface().index)

    assert.equal(1, destroyed)
    assert.is_nil(storage.squirrel_stashes[surface().index][empty_id])
    assert.is_not_nil(storage.squirrel_stashes[surface().index][stocked_id])
  end)

  it("forgets a stash that is gone without counting it as destroyed", function()
    local entity, stash_id = register_stash_at(0)
    entity.destroy()

    assert.equal(0, stash.cleanup_empty_stashes(surface().index))
    assert.is_nil(storage.squirrel_stashes[surface().index][stash_id])
  end)

  describe("with a second surface", function()
    local other_surface ---@type LuaSurface

    before_each(function()
      other_surface = scene.create_second_surface({x = 0, y = 0})
    end)

    ---@return LuaEntity
    local function register_stash_there()
      local entity = other_surface.create_entity({name = constants.names.stash, position = {0, 0}, force = "neutral"})
      assert.is_not_nil(entity)
      ---@cast entity -?
      stash.register_stash(entity, REGION_X, REGION_Y)
      return entity
    end

    it("cleans up only the given surface", function()
      local here = register_stash_at(0)
      local there = register_stash_there()

      assert.equal(1, stash.cleanup_empty_stashes(other_surface.index))
      assert.is_true(here.valid)
      assert.is_false(there.valid)

      there = register_stash_there()
      assert.equal(1, stash.cleanup_empty_stashes(surface().index))
      assert.is_false(here.valid)
      assert.is_true(there.valid)
    end)
  end)

  it("keeps forest stashes intact after heavy direct damage", function()
    local entity = new_stash_entity()

    entity.damage(10000, game.forces.player)
    assert.is_true(entity.valid)
  end)
end)
