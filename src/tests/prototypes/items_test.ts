// Tests of the item definitions.

import { names } from "../../scripts/constants";

describe("item prototypes", () => {
  it("keeps nuts lightweight enough to read sensibly in rocket logistics", () => {
    const nut = prototypes.item[names.nut];
    const wood = prototypes.item["wood"];

    assert.is_not_nil(nut);
    assert.is_not_nil(wood);
    assert.is_true(nut!.weight > 0);
    assert.is_true(nut!.weight < wood!.weight);
  });

  it("lets the player choose squirrels on belts as a signal and a filter, but does not explain them as an item", () => {
    const placeholder = prototypes.item[names.belt_placeholder]!;
    assert.is_false(placeholder.hidden);
    assert.is_true(placeholder.hidden_in_factoriopedia);
  });
});
