// Tests of the recipe definitions.

import { names } from "scripts.constants";

describe("recipe prototypes", () => {
  it("prices the steel feeder as an upgrade of the wooden feeder", () => {
    const recipe = prototypes.recipe[names.steel_feeder];
    const amounts = new LuaTable<string, number>();

    assert.is_not_nil(recipe);

    for (const ingredient of recipe!.ingredients) amounts.set(ingredient.name, ingredient.amount);

    assert.equal(1, amounts.get(names.feeder));
    assert.equal(4, amounts.get("steel-plate"));
    assert.is_nil(amounts.get("steel-chest"));
    assert.is_nil(amounts.get("iron-stick"));
  });

  it("keeps the wooden feeder cheap enough for early wood scarcity", () => {
    const recipe = prototypes.recipe[names.feeder];
    const amounts = new LuaTable<string, number>();

    assert.is_not_nil(recipe);

    for (const ingredient of recipe!.ingredients) amounts.set(ingredient.name, ingredient.amount);

    assert.equal(1, amounts.get("wood"));
    assert.equal(1, amounts.get("iron-plate"));
    assert.is_nil(amounts.get("iron-stick"));
  });
});
