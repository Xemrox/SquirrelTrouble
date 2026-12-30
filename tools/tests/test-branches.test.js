const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main } = require("../../scripts/test-branches.js");

// TypeScriptToLua wrote two of its files. Its plugin records the conditions.
const SOURCE = "src/scripts/squirrels/ported.ts";
const TYPESCRIPT = { [SOURCE]: "export const a = 1;\nif (ported) run();\nexport const b = left ?? right;\n" };
const GENERATED = {
  "scripts/squirrels/ported.lua": `if __condition("${SOURCE}#1+", "${SOURCE}#1-", ported) then run() end\nb = __present("${SOURCE}#2+", "${SOURCE}#2-", left) or right\n`,
  "lualib_bundle.lua": "if helper then run() end\n",
};
const MOD = {
  "control.lua": 'require("scripts.squirrels.flee")\n',
  "scripts/squirrels/flee.lua": "local x = 1\nif near then run() end\nwhile far do walk() end\n",
  "scripts/squirrels/hide.lua": "if seen then hide() end\n",
  "data.lua": "require('scripts.squirrels.ported')\n",
  "scripts/tests.lua": "if DEBUG then require('tests.a') end\n",
  "scripts/notes.txt": "if this were code",
};

const write = (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
};
const readFiles = (folder, files = MOD) => Object.fromEntries(Object.keys(files).map((name) => [name, fs.readFileSync(path.join(folder, name), "utf8")]));

const BOTH = `1\n${SOURCE}#1+`;

// Stands in for the build and for a test run: the build ends with `buildStatus`, and the run with `status`. The run writes the `outcomes`,
// and calls `duringRun` with the root of the repository. An older run left its files behind.
function measure(t, { lua = MOD, buildStatus = 0, built = { ...MOD, ...GENERATED }, status = 0, outcomes, duringRun } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "branches-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const root = path.join(folder, "repo"), data = path.join(folder, "data");
  write(path.join(root, "squirrel_madness"), lua);
  write(root, TYPESCRIPT);
  write(data, { "script-output/branches.txt": BOTH, "script-output/branches.info": "old", "branches-mod/old.lua": "" });
  const builds = [], runs = [];
  const errors = t.mock.method(console, "error", () => {}).mock;
  const logs = t.mock.method(console, "log", () => {}).mock;
  const exitCode = main({
    root, data,
    build: ({ args }) => {
      builds.push(args);
      if (buildStatus === 0) write(path.join(root, args[1]), built);
      return buildStatus;
    },
    runTests: (args) => {
      runs.push({ args, tested: readFiles(path.join(data, "branches-mod"), built) });
      if (outcomes !== undefined) write(data, { "script-output/branches.txt": outcomes });
      duringRun?.(root);
      return status;
    },
  });
  const texts = ({ calls }) => calls.map(({ arguments: [line] }) => line);
  return { root, data, exitCode, builds, runs, report: path.join(data, "script-output/branches.info"), errors: texts(errors), logs: texts(logs) };
}

test("the tests run on a mod of their own that records each condition, and the sources stay as they are", (t) => {
  const { root, data, exitCode, builds, runs, errors } = measure(t, { outcomes: BOTH });
  assert.deepEqual([exitCode, errors, runs.length], [0, [], 1]);
  assert.deepEqual(builds, [["--branches", "../data/branches-mod"]]);
  const [{ args, tested }] = runs;
  assert.deepEqual(args, ["run", "--mod-path=../data/branches-mod"]);
  assert.equal(tested["scripts/squirrels/flee.lua"], "local x = 1\nif __branch(1, near) then run() end\nwhile __branch(2, far) do walk() end\n");
  assert.equal(tested["scripts/squirrels/hide.lua"], "if __branch(3, seen) then hide() end\n");
  assert.match(tested["scripts/tests.lua"], /^if DEBUG then require\('tests\.a'\) end\n\nafter_all\([^]*"branches\.txt"/);
  assert.equal(tested["scripts/notes.txt"], MOD["scripts/notes.txt"]);
  assert.deepEqual(readFiles(path.join(root, "squirrel_madness")), MOD);
  assert.equal(fs.existsSync(path.join(data, "branches-mod/old.lua")), false);
});

test("the recorders exist before the first module loads, in each stage", (t) => {
  const { runs: [{ tested }] } = measure(t, { outcomes: BOTH });
  assert.match(tested["control.lua"], /^__branches = .*function __branch\(.*function __condition\(.* end require\("scripts\.squirrels\.flee"\)\n$/);
  assert.match(tested["data.lua"], /^__branches = .*function __condition\(.* end require\('scripts\.squirrels\.ported'\)\n$/);
});

test("the Lua code that was generated from TypeScript runs as the build wrote it", (t) => {
  const { runs: [{ tested }] } = measure(t, { outcomes: BOTH });
  for (const [name, code] of Object.entries(GENERATED)) assert.equal(tested[name], code);
});

test("when the build fails, no test starts, and no old report stays behind", (t) => {
  const { exitCode, runs, report } = measure(t, { buildStatus: 2 });
  assert.deepEqual([exitCode, runs], [2, []]);
  assert.equal(fs.existsSync(report), false);
});

test("when the built mod does not record a TypeScript condition, no test starts", (t) => {
  const { exitCode, runs, errors } = measure(t, { built: { ...MOD, ...GENERATED, "scripts/squirrels/ported.lua": `__condition("${SOURCE}#1+", 1, 2)` } });
  assert.deepEqual([exitCode, runs], [1, []]);
  assert.match(errors.join(), /^Error: the built mod does not record these conditions\.[^\n]*\nsrc\/scripts\/squirrels\/ported\.ts:3: left$/);
});

test("the report names the outcomes of each condition that happened, in both languages", (t) => {
  const { report } = measure(t, { outcomes: `1\n-1\n${SOURCE}#1+\n-3\n${SOURCE}#2-\n${SOURCE}#2+\n` });
  assert.equal(fs.readFileSync(report, "utf8"), [
    "SF:squirrel_madness/scripts/squirrels/flee.lua", "BRDA:2,1,0,1", "BRDA:2,1,1,1", "BRDA:3,2,0,0", "BRDA:3,2,1,0", "end_of_record",
    "SF:squirrel_madness/scripts/squirrels/hide.lua", "BRDA:1,3,0,0", "BRDA:1,3,1,1", "end_of_record",
    `SF:${SOURCE}`, "BRDA:2,1,0,1", "BRDA:2,1,1,0", "BRDA:3,2,0,1", "BRDA:3,2,1,1", "end_of_record", "",
  ].join("\n"));
});

test("a TypeScript condition that was always true is printed, and is no failure", (t) => {
  const { exitCode, logs } = measure(t, { outcomes: `1\n${SOURCE}#1+\n${SOURCE}#2-\n${SOURCE}#2+` });
  assert.deepEqual([exitCode, logs], [0, [`${SOURCE}:2: never false: ported\nTypeScript conditions: 3 of 4 outcomes happened in the tests.`]]);
});

test("a run that writes no branches is a failure, also when an older run wrote some", (t) => {
  const { data, exitCode, report, errors } = measure(t);
  assert.equal(exitCode, 1);
  assert.deepEqual(errors, [`Error: the test run wrote no branches to ${path.join(data, "script-output/branches.txt")}`]);
  assert.equal(fs.existsSync(report), false);
});

for (const [language, outcomes] of [["Lua", ""], ["Lua", `${SOURCE}#1+`], ["TypeScript", "1\n-2"]]) {
  test(`a run that recorded only ${JSON.stringify(outcomes)} is a failure`, (t) => {
    const { exitCode, report, errors } = measure(t, { outcomes });
    assert.deepEqual([exitCode, errors], [1, [`Error: the test run recorded no condition of the ${language} code`]]);
    assert.equal(fs.existsSync(report), false);
  });
}

test("a mod whose modules are all TypeScript needs no condition of the Lua code", (t) => {
  const lua = { "scripts/tests.lua": MOD["scripts/tests.lua"] };
  const { exitCode, errors } = measure(t, { lua, outcomes: `${SOURCE}#1+` });
  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(measure(t, { lua, outcomes: "" }).errors.at(-1), "Error: the test run recorded no condition of the TypeScript code");
});

test("a change of the TypeScript code during the run is a failure, because the lines could be wrong", (t) => {
  const { exitCode, report, errors } = measure(t, { outcomes: BOTH, duringRun: (root) => fs.appendFileSync(path.join(root, SOURCE), "// new\n") });
  assert.equal(exitCode, 1);
  assert.match(errors.join(), /^Error: src\/scripts\/ changed during the run/);
  assert.equal(fs.existsSync(report), false);
});

test("the branch coverage run keeps the exit code of failed tests, and leaves no old report behind", (t) => {
  const { exitCode, report, errors } = measure(t, { status: 3, outcomes: BOTH });
  assert.deepEqual([exitCode, errors], [3, []]);
  assert.equal(fs.existsSync(report), false);
});
