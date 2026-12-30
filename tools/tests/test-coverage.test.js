const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main } = require("../../scripts/test-coverage.js");

// Stands in for a test run: it returns `status`, and writes the coverage `written`. `old` is the coverage of an older run.
async function measure(t, status, written, old = "old", options = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const report = path.join(folder, "lcov.info");
  const typescript = path.join(folder, "typescript.json");
  if (old) for (const file of [report, typescript]) fs.writeFileSync(file, old);
  const mod = path.join(folder, "squirrel_madness/scripts");
  fs.mkdirSync(mod, { recursive: true });
  for (const name of ["a.lua", "b.lua"]) fs.writeFileSync(path.join(mod, name), "");
  const runs = [];
  const { mock } = t.mock.method(console, "error", () => {});
  const exitCode = await main({
    report, typescript, root: folder, build: async () => 0, readCode: () => [], measure: () => ({ coverage: {}, lcov: "" }), ...options,
    runTests: async (args) => {
      runs.push(args);
      if (written) fs.writeFileSync(report, written);
      return status;
    },
  });
  return { exitCode, runs, folder, report, typescript, errors: mock.calls.map(({ arguments: [line] }) => line) };
}

const LUA = "SF:squirrel_madness/scripts/a.lua\nDA:1,2\nend_of_record\n";
const PORTED = "SF:squirrel_madness/scripts/ported.lua\nDA:1,2\nend_of_record\n";

test("the coverage run records the lines, and still checks for unused prototype fields", async (t) => {
  const { exitCode, runs, report, errors } = await measure(t, 0, LUA);
  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(runs, [["run", "--mod-path", "./dist/squirrel_madness", "--factorio-args=--check-unused-prototype-data", "--factorio-args=--enable-unsafe-lua-debug-api"]]);
  assert.equal(fs.readFileSync(report, "utf8"), LUA);
});

test("the coverage leaves out code that was generated from TypeScript", async (t) => {
  const other = LUA.replace("a.lua", "b.lua");
  const { report } = await measure(t, 0, PORTED + LUA + PORTED + other);
  assert.equal(fs.readFileSync(report, "utf8"), LUA + other);
});

test("the coverage gets the TypeScript lines after the Lua lines, and the TypeScript functions a file of their own", async (t) => {
  const inputs = [];
  const folders = [];
  const measured = { coverage: { functions: [{ name: "find" }] }, lcov: "SF:src/scripts/ported.ts\nDA:3,2\nend_of_record\n" };
  const { folder, report, typescript } = await measure(t, 0, PORTED + LUA, "old", {
    readCode: (...args) => {
      folders.push(args);
      return [{ file: "src/scripts/ported.ts" }];
    },
    measure: (...args) => {
      inputs.push(args);
      return measured;
    },
  });
  assert.deepEqual(inputs, [[[{ file: "src/scripts/ported.ts" }], PORTED + LUA]]);
  assert.deepEqual(folders, [[folder, "./dist/squirrel_madness"], [folder, "./dist/squirrel_madness"]]);
  assert.equal(fs.readFileSync(report, "utf8"), LUA + measured.lcov);
  assert.deepEqual(JSON.parse(fs.readFileSync(typescript, "utf8")), measured.coverage);
});

test("code or a built mod that changes during the run is an error, and leaves no coverage", async (t) => {
  const gone = () => {
    throw new Error("ENOENT");
  };
  for (const after of [() => [{ lua: "new" }], gone]) {
    const reads = [() => [{ lua: "old" }], after];
    const { exitCode, report, typescript, errors } = await measure(t, 0, LUA, "old", { readCode: () => reads.shift()() });
    assert.equal(exitCode, 1);
    assert.match(errors[0], /^Error: src\/scripts\/ or the built mod changed during the run.* Run the command again\.$/);
    assert.deepEqual([report, typescript].map((file) => fs.existsSync(file)), [false, false]);
    t.mock.restoreAll();
  }
});

test("a build that fails starts no test", async (t) => {
  const { exitCode, runs } = await measure(t, 0, LUA, "old", { build: async () => 2 });
  assert.deepEqual([exitCode, runs], [2, []]);
});

test("the coverage of the mod in this repository keeps its Lua files", async (t) => {
  const lua = LUA.replace("scripts/a.lua", "scripts/tests.lua");
  const { report } = await measure(t, 0, lua + LUA, "old", { root: undefined });
  assert.equal(fs.readFileSync(report, "utf8"), lua);
});

test("the first coverage run needs no older one", async (t) => {
  assert.equal((await measure(t, 0, LUA, null)).exitCode, 0);
});

test("a run that writes no coverage is a failure, also when an older run wrote some", async (t) => {
  const { exitCode, report, errors } = await measure(t, 0);
  assert.equal(exitCode, 1);
  assert.deepEqual(errors, [`Error: the test run wrote no coverage to ${report}`]);
});

test("the coverage run keeps the exit code of failed tests, and leaves no old coverage behind", async (t) => {
  const { exitCode, report, typescript, errors } = await measure(t, 3);
  assert.deepEqual([exitCode, errors], [3, []]);
  assert.deepEqual([report, typescript].map((file) => fs.existsSync(file)), [false, false]);
});

test("the signal reaches the build and the game", async (t) => {
  const { signal } = new AbortController();
  const signals = [];
  const pass = async (...args) => {
    signals.push(args.at(-1).signal);
    return 0;
  };
  t.mock.method(console, "error", () => {});
  await main({ build: pass, runTests: pass, readCode: () => [], report: "/missing/a", typescript: "/missing/b", signal });
  assert.deepEqual(signals, [signal, signal]);
});
