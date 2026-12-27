-- Tests of the recipe definitions.

local constants = require("scripts.constants")

describe("recipe prototypes", function()
  it("prices the steel feeder as an upgrade of the wooden feeder", function()
    local recipe = prototypes.recipe[constants.names.steel_feeder]
    local amounts = {}

    assert.is_not_nil(recipe)

    for _, ingredient in ipairs(recipe.ingredients) do
      amounts[ingredient.name] = ingredient.amount
    end

    assert.equal(1, amounts[constants.names.feeder])
    assert.equal(4, amounts["steel-plate"])
    assert.is_nil(amounts["steel-chest"])
    assert.is_nil(amounts["iron-stick"])
  end)

  it("keeps the wooden feeder cheap enough for early wood scarcity", function()
    local recipe = prototypes.recipe[constants.names.feeder]
    local amounts = {}

    assert.is_not_nil(recipe)

    for _, ingredient in ipairs(recipe.ingredients) do
      amounts[ingredient.name] = ingredient.amount
    end

    assert.equal(1, amounts["wood"])
    assert.equal(1, amounts["iron-plate"])
    assert.is_nil(amounts["iron-stick"])
  end)
end)
