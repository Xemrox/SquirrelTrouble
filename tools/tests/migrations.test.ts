// A save remembers each migration by the name of its file. After a new name, the game runs the migration a second time in saves
// that already had it, and that can delete data.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILT_MOD } from "./built-mod.ts";

// Add the name of a new migration here. Never change or remove a name of a version that players have.
const MIGRATIONS = [
  "2026-12-26-rebuild-squirrel-indexes.lua",
  "2026-12-26-remove-data-of-deleted-surfaces.lua",
  "2026-12-27-one-feeder-entity.json",
  "2026-12-27-one-feeder-entity.lua",
  "2026-12-28-belt-rides-follow-lines.lua",
  "2026-12-28-rename-flee-goals.lua",
  "2026-12-28-squirrels-block-their-place-on-a-belt.lua",
  "2026-12-31-grow-trees-with-delayed-tasks.lua",
  "2026-12-31-launch-waves-with-delayed-tasks.lua",
  "2026-12-31-remove-pins-with-delayed-tasks.lua",
];

test("the built mod has exactly the migrations that saves remember by name", () => {
  // The source maps are only for us. The game does not read them.
  const files = fs
    .readdirSync(path.join(BUILT_MOD, "migrations"), { recursive: true, encoding: "utf8" })
    .filter((file) => !file.endsWith(".lua.map"));

  const advice =
    "A missing name: give the file its old name back. A new migration: add its name to the list in this test.";
  assert.deepEqual(files.toSorted(), MIGRATIONS, advice);
});
