const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main } = require("../../scripts/test-coverage.js");

// Stands in for a test run: it returns `status`, and writes the coverage `written`. `old` is the coverage of an older run.
function measure(t, status, written, old = "old", options = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const report = path.join(folder, "lcov.info");
  if (old) fs.writeFileSync(report, old);
  const mod = path.join(folder, "squirrel_madness/scripts");
  fs.mkdirSync(mod, { recursive: true });
  for (const name of ["a.lua", "b.lua"]) fs.writeFileSync(path.join(mod, name), "");
  const runs = [];
  const { mock } = t.mock.method(console, "error", () => {});
  const exitCode = main({
    report, root: folder, ...options,
    runTests: (args) => {
      runs.push(args);
      if (written) fs.writeFileSync(report, written);
      return status;
    },
  });
  return { exitCode, runs, report, errors: mock.calls.map(({ arguments: [line] }) => line) };
}

const LUA = "SF:squirrel_madness/scripts/a.lua\nDA:1,2\nend_of_record\n";
const PORTED = "SF:squirrel_madness/scripts/ported.lua\nDA:1,2\nend_of_record\n";

test("the coverage run records the lines, and still checks for unused prototype fields", (t) => {
  const { exitCode, runs, report, errors } = measure(t, 0, LUA);
  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(runs, [["run", "--factorio-args=--check-unused-prototype-data", "--factorio-args=--enable-unsafe-lua-debug-api"]]);
  assert.equal(fs.readFileSync(report, "utf8"), LUA);
});

test("the coverage leaves out code that was generated from TypeScript", (t) => {
  const other = LUA.replace("a.lua", "b.lua");
  const { report } = measure(t, 0, PORTED + LUA + PORTED + other);
  assert.equal(fs.readFileSync(report, "utf8"), LUA + other);
});

test("the coverage of the mod in this repository keeps its Lua files", (t) => {
  const control = LUA.replace("scripts/a.lua", "control.lua");
  const { report } = measure(t, 0, control + LUA, "old", { root: undefined });
  assert.equal(fs.readFileSync(report, "utf8"), control);
});

test("the first coverage run needs no older one", (t) => {
  assert.equal(measure(t, 0, LUA, null).exitCode, 0);
});

test("a run that writes no coverage is a failure, also when an older run wrote some", (t) => {
  const { exitCode, report, errors } = measure(t, 0);
  assert.equal(exitCode, 1);
  assert.deepEqual(errors, [`Error: the test run wrote no coverage to ${report}`]);
});

test("the coverage run keeps the exit code of failed tests, and leaves no old coverage behind", (t) => {
  const { exitCode, report, errors } = measure(t, 3);
  assert.deepEqual([exitCode, errors], [3, []]);
  assert.equal(fs.existsSync(report), false);
});
