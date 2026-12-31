import test from "node:test";
import assert from "node:assert/strict";
import { findNames, readBuilt } from "./built-mod.ts";

// The game shows "Unknown key" for a missing text, and a runtime test cannot read tips.
test("every tip has a name and a description", () => {
  const locale = readBuilt("locale/en/squirrel_madness.cfg");
  const tips = findNames("prototypes/tips-and-tricks.lua", "tips-and-tricks-item");

  for (const section of ["name", "description"]) {
    const texts = locale.split(`[tips-and-tricks-item-${section}]`)[1]?.split(/^\[/m)[0] ?? "";
    for (const tip of tips) {
      assert.match(texts, new RegExp(`^${tip}=.+`, "m"), `${tip} has no ${section}`);
    }
  }
});
