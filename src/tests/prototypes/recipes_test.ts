// Tests of the recipe definitions.

import { names } from "../../scripts/constants";

/** The amount of each ingredient. */
function getAmounts(recipeName: string): LuaTable<string, number> {
  const recipe = prototypes.recipe[recipeName];
  assert.is_not_nil(recipe);
  const amounts = new LuaTable<string, number>();
  for (const { name, amount } of recipe!.ingredients) amounts.set(name, amount);
  return amounts;
}

describe("recipe prototypes", () => {
  it("prices the steel feeder as an upgrade of the wooden feeder", () => {
    const amounts = getAmounts(names.steel_feeder);

    assert.equal(1, amounts.get(names.feeder));
    assert.equal(4, amounts.get("steel-plate"));
    assert.is_nil(amounts.get("steel-chest"));
    assert.is_nil(amounts.get("iron-stick"));
  });

  it("keeps the wooden feeder cheap enough for early wood scarcity", () => {
    const amounts = getAmounts(names.feeder);

    assert.equal(1, amounts.get("wood"));
    assert.equal(1, amounts.get("iron-plate"));
    assert.is_nil(amounts.get("iron-stick"));
  });
});
