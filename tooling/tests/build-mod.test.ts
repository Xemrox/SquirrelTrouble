import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { build, compile, listGenerated, watch, type Folders } from "../build-mod.ts";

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

/** Stands in for TypeScriptToLua: it copies each TypeScript file to its Lua file. */
function copyTypeScript({ source, output }: Folders): number {
  for (const file of listGenerated(source)) {
    fs.copyFileSync(path.join(source, file.replace(/\.lua$/, ".ts")), path.join(output, file));
  }
  return 0;
}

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

test("a build that fails keeps the mod of the last build", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "new", "dist/mod/data.lua": "old" });

  build(folders, ({ output }) => {
    fs.writeFileSync(path.join(output, "a.lua"), "half");
    return 1;
  });

  assert.equal(read(folders, "data.lua"), "old");
  assert.deepEqual(fs.readdirSync(path.join(folders.output, "..")), ["mod"]);
});

test("changes only the files that differ, so that the watch mode of FactorioTest sees each change", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "same", "mod/locale/en/nut.cfg": "old" });
  build(folders, copyTypeScript);
  const folder = fs.statSync(folders.output).ino;
  const past = new Date(0);
  for (const file of ["a.lua", "data.lua"]) fs.utimesSync(path.join(folders.output, file), past, past);
  fs.writeFileSync(path.join(folders.mod, "locale/en/nut.cfg"), "new");

  build(folders, copyTypeScript);

  assert.equal(read(folders, "locale/en/nut.cfg"), "new");
  assert.equal(fs.statSync(folders.output).ino, folder);
  for (const file of ["a.lua", "data.lua"]) assert.equal(fs.statSync(path.join(folders.output, file)).mtimeMs, 0);
});

test("a folder can take the name of a file, and a file the name of a folder", (t) => {
  const folders = createMod(t, {
    "src/a.ts": "",
    "mod/nut": "file",
    "mod/tree/oak.png": "png",
    "dist/mod/nut/old.lua": "",
    "dist/mod/tree": "",
  });

  assert.equal(
    build(folders, () => 0),
    0,
  );

  assert.equal(read(folders, "nut"), "file");
  assert.equal(read(folders, "tree/oak.png"), "png");
});

async function waitFor(condition: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < end, `still waiting for: ${String(condition)}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("only a build for tests translates stack traces to TypeScript", (t) => {
  const folders = createMod(t, {
    "src/tsconfig.json": '{ "compilerOptions": { "target": "esnext", "types": [] }, "tstl": { "luaTarget": "5.2" } }',
    "src/a.ts": "export const a = 1;",
  });

  assert.equal(compile(folders), 0);
  assert.doesNotMatch(read(folders, "a.lua"), /SourceMapTraceBack/);
  assert.equal(compile(folders, true), 0);
  assert.match(read(folders, "a.lua"), /SourceMapTraceBack/);
});

test("watching builds at the start, and after each change to a file in the sources", async (t) => {
  t.mock.method(console, "log", () => {});
  const folders = createMod(t, {
    "src/a.ts": "a1",
    "src/gone.ts": "",
    "mod/data.lua": "data1",
    "mod/locale/en/nut.cfg": "nut1",
    "mod/graphics/nut.png": "png1",
    "mod/graphics/gone.png": "",
  });
  const has = (file: string, content: string) => {
    const built = path.join(folders.output, file);
    return fs.existsSync(built) && fs.readFileSync(built, "utf8") === content;
  };
  const watcher = watch(folders, copyTypeScript, 5);
  t.after(() => clearInterval(watcher));
  await waitFor(() => has("data.lua", "data1"));

  // One after the other, so that each kind of file must start its own build.
  fs.writeFileSync(path.join(folders.source, "a.ts"), "a, changed");
  await waitFor(() => has("a.lua", "a, changed"));
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "data, changed");
  await waitFor(() => has("data.lua", "data, changed"));
  fs.writeFileSync(path.join(folders.mod, "locale/en/nut.cfg"), "nut, changed");
  await waitFor(() => has("locale/en/nut.cfg", "nut, changed"));
  fs.writeFileSync(path.join(folders.mod, "graphics/nut.png"), "png, changed");
  await waitFor(() => has("graphics/nut.png", "png, changed"));
  fs.writeFileSync(path.join(folders.mod, "graphics/new.png"), "new");
  await waitFor(() => has("graphics/new.png", "new"));
  fs.rmSync(path.join(folders.source, "gone.ts"));
  await waitFor(() => !fs.existsSync(path.join(folders.output, "gone.lua")));
  fs.rmSync(path.join(folders.mod, "graphics/gone.png"));
  await waitFor(() => !fs.existsSync(path.join(folders.output, "graphics/gone.png")));
});

test("watching goes on after a build that failed", async (t) => {
  t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "one" });
  let failures = 0;
  const failTwice = (): number => {
    failures += 1;
    if (failures === 1) return 1;
    if (failures === 2) throw new Error("no compiler");
    return 0;
  };
  const watcher = watch(folders, failTwice, 5);
  t.after(() => clearInterval(watcher));

  await waitFor(() => failures === 1);
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "two, longer");
  await waitFor(() => failures === 2);
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "three, much longer");
  await waitFor(() => fs.existsSync(folders.output) && read(folders, "data.lua") === "three, much longer");

  assert.match(String(errors.mock.calls[0]?.arguments[0]), /^Error: the build failed/);
  assert.equal(errors.mock.callCount(), 2);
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
