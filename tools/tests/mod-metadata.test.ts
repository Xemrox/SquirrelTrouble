import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("mod metadata keeps Robot Tree Farm as an optional dependency", () => {
  const infoPath = path.join(process.cwd(), "squirrel_madness", "info.json");
  const info = JSON.parse<{ dependencies: string[] }>(fs.readFileSync(infoPath, "utf8"));

  assert.ok(Array.isArray(info.dependencies));
  assert.ok(info.dependencies.includes("? robot_tree_farm_update"));
});
