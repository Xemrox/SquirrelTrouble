// The build accepts the modules that Factorio or our Lua code provides, and refuses a misspelled name.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const ROOT = path.join(import.meta.dirname, "../..");
const TSTL = path.join(ROOT, "node_modules/typescript-to-lua/dist/tstl.js");

/** Compiles the code with our settings and declarations. Returns the messages of the compiler, and the Lua code. */
function compile(t: TestContext, code: string): { messages: string; lua: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "imports-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  // Windows creates a junction without special rights.
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  fs.copyFileSync(path.join(ROOT, "tsconfig.base.json"), path.join(root, "tsconfig.base.json"));
  fs.mkdirSync(path.join(root, "src"));
  fs.copyFileSync(path.join(ROOT, "src/tsconfig.json"), path.join(root, "src/tsconfig.json"));
  fs.cpSync(path.join(ROOT, "src/types"), path.join(root, "src/types"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/a.ts"), code);

  const args = [TSTL, "-p", path.join(root, "src/tsconfig.json"), "--outDir", path.join(root, "out")];
  const { stdout } = spawnSync(process.execPath, args, { encoding: "utf8" });
  const output = path.join(root, "out/a.lua");
  return { messages: stdout, lua: fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "" };
}

test("loads the math library of Factorio and the Lua test helpers by their Lua names", (t) => {
  const { messages, lua } = compile(
    t,
    `import { position } from "math2d";
     import * as scene from "tests.scene";
     print(position.distance_squared({ x: 0, y: 0 }, { x: 3, y: 4 }), scene.surface());`,
  );

  assert.equal(messages, "");
  assert.match(lua, /require\("math2d"\)/);
  assert.match(lua, /require\("tests\.scene"\)/);
});

test("refuses a misspelled name of a module", (t) => {
  const names = ["math2", "tests.scne", "scripts.constnts"];

  const { messages, lua } = compile(t, names.map((name) => `import "${name}";\n`).join(""));

  for (const name of names) assert.match(messages, new RegExp(`error TS\\d+: Cannot find module .*'${name}'`));
  assert.equal(lua, "");
});
