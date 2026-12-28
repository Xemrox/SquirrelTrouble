const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MOD = path.join(__dirname, "../../squirrel_madness");

// The game shows "Unknown key" for a missing text, and a runtime test cannot read tips.
test("every tip has a name and a description", () => {
  const prototypes = fs.readFileSync(path.join(MOD, "prototypes/tips-and-tricks.lua"), "utf8");
  const locale = fs.readFileSync(path.join(MOD, "locale/en/squirrel_madness.cfg"), "utf8");
  const tips = [...prototypes.matchAll(/type = "tips-and-tricks-item",\s*name = "([^"]+)"/g)].map((match) => match[1]);
  assert.ok(tips.length > 0);

  for (const section of ["name", "description"]) {
    const texts = locale.split(`[tips-and-tricks-item-${section}]`)[1]?.split(/^\[/m)[0] ?? "";
    for (const tip of tips) {
      assert.match(texts, new RegExp(`^${tip}=.+`, "m"), `${tip} has no ${section}`);
    }
  }
});
