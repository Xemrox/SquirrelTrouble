import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { build, listGenerated, type Folders } from "../build-mod.ts";

/** Creates the folders of a small mod. The keys are paths such as `mod/data.lua`. */
function createMod(t: TestContext, files: Record<string, string>): Folders {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "build-mod-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const [file, content] of Object.entries({ "mod/scripts/tests.lua": 'require("tests.old_test")\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return { source: path.join(root, "src"), mod: path.join(root, "mod"), output: path.join(root, "dist/mod") };
}

const read = ({ output }: Folders, file: string) => fs.readFileSync(path.join(output, file), "utf8");

test("copies the mod, and removes files of an earlier build", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/graphics/nut.png": "png", "dist/mod/old.lua": "" });

  assert.equal(
    build(folders, () => 0),
    0,
  );

  assert.equal(read(folders, "graphics/nut.png"), "png");
  assert.equal(fs.existsSync(path.join(folders.output, "old.lua")), false);
});

test("registers the TypeScript tests after the Lua tests", (t) => {
  const folders = createMod(t, { "src/tests/util/new_test.ts": "", "src/tests/scene.ts": "" });

  build(folders, () => 0);

  assert.equal(read(folders, "scripts/tests.lua"), 'require("tests.old_test")\nrequire("tests.util.new_test")\n');
  assert.equal(fs.readFileSync(path.join(folders.mod, "scripts/tests.lua"), "utf8"), 'require("tests.old_test")\n');
});

test("refuses a file that exists in Lua and in TypeScript, and starts no compiler", (t) => {
  const messages = t.mock.method(console, "error", () => {});
  const folders = createMod(t, { "src/scripts/a.ts": "", "mod/scripts/a.lua": "", "dist/mod/old.lua": "" });

  assert.equal(
    build(folders, () => assert.fail("the compiler started")),
    1,
  );

  assert.match(String(messages.mock.calls[0]?.arguments[0]), /Delete the Lua file:\nscripts\/a\.lua$/);
  assert.equal(fs.existsSync(path.join(folders.output, "old.lua")), true);
});

test("returns the exit code of the compiler", (t) => {
  const folders = createMod(t, { "src/a.ts": "" });

  assert.equal(
    build(folders, () => 3),
    3,
  );
});

test("lists the Lua files of the TypeScript code, without declarations", (t) => {
  const { source } = createMod(t, {
    "src/b/c.ts": "",
    "src/types/d.d.ts": "",
    "src/tsconfig.json": "",
    "src/a.ts": "",
  });

  assert.deepEqual(listGenerated(source), ["a.lua", "b/c.lua"]);
});
