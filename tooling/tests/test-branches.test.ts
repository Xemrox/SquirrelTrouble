import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { main } from "../test-branches.ts";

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

const write = (folder: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
};
const readFiles = (folder: string, files: Record<string, string> = MOD): Record<string, string> =>
  Object.fromEntries(Object.keys(files).map((name) => [name, fs.readFileSync(path.join(folder, name), "utf8")]));

const BOTH = `1\n${SOURCE}#1+`;

interface StandIn {
  lua?: Record<string, string>;
  buildStatus?: number;
  built?: Record<string, string>;
  status?: number;
  outcomes?: string;
  duringRun?: (root: string) => void;
  signal?: AbortSignal;
}

interface Run {
  args: readonly string[];
  tested: Record<string, string>;
}

// Stands in for the build and for a test run: the build ends with `buildStatus`, and the run with `status`. The run writes the `outcomes`,
// and calls `duringRun` with the root of the repository. An older run left its files behind.
async function measure(
  t: TestContext,
  {
    lua = MOD,
    buildStatus = 0,
    built = { ...MOD, ...GENERATED },
    status = 0,
    outcomes,
    duringRun,
    signal,
  }: StandIn = {},
) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "branches-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const root = path.join(folder, "repo"),
    data = path.join(folder, "data");
  write(path.join(root, "squirrel_madness"), lua);
  write(root, TYPESCRIPT);
  write(data, { "script-output/branches.txt": BOTH, "script-output/branches.info": "old", "branches-mod/old.lua": "" });
  const builds: string[][] = [],
    runs: Run[] = [],
    signals: unknown[] = [];
  const errors = t.mock.method(console, "error", () => {}).mock;
  const logs = t.mock.method(console, "log", () => {}).mock;
  const exitCode = await main({
    root,
    data,
    signal,
    build: async ({ args, signal: given }) => {
      builds.push(args);
      signals.push(given);
      if (buildStatus === 0) write(path.join(root, args[1]!), built);
      return buildStatus;
    },
    runTests: async (args, { signal: given }) => {
      signals.push(given);
      runs.push({ args, tested: readFiles(path.join(data, "branches-mod"), built) });
      if (outcomes !== undefined) write(data, { "script-output/branches.txt": outcomes });
      duringRun?.(root);
      return status;
    },
  });
  const texts = ({ calls }: typeof logs) => calls.map(({ arguments: [line] }) => String(line));
  return {
    root,
    data,
    exitCode,
    builds,
    runs,
    signals,
    report: path.join(data, "script-output/branches.info"),
    errors: texts(errors),
    logs: texts(logs),
  };
}

test("the tests run on a mod of their own that records each condition, and the sources stay as they are", async (t) => {
  const { root, data, exitCode, builds, runs, errors } = await measure(t, { outcomes: BOTH });
  assert.deepEqual([exitCode, errors, runs.length], [0, [], 1]);
  assert.deepEqual(builds, [["--branches", "../data/branches-mod"]]);
  const { args, tested } = runs[0]!;
  assert.deepEqual(args, ["run", "--mod-path=../data/branches-mod"]);
  assert.equal(
    tested["scripts/squirrels/flee.lua"],
    "local x = 1\nif __branch(1, near) then run() end\nwhile __branch(2, far) do walk() end\n",
  );
  assert.equal(tested["scripts/squirrels/hide.lua"], "if __branch(3, seen) then hide() end\n");
  assert.match(
    tested["scripts/tests.lua"]!,
    /^if DEBUG then require\('tests\.a'\) end\n\nafter_all\([^]*"branches\.txt"/,
  );
  assert.equal(tested["scripts/notes.txt"], MOD["scripts/notes.txt"]);
  assert.deepEqual(readFiles(path.join(root, "squirrel_madness")), MOD);
  assert.equal(fs.existsSync(path.join(data, "branches-mod/old.lua")), false);
});

test("the recorders exist before the first module loads, in each stage", async (t) => {
  const { runs } = await measure(t, { outcomes: BOTH });
  const { tested } = runs[0]!;
  assert.match(
    tested["control.lua"]!,
    /^__branches = .*function __branch\(.*function __condition\(.* end require\("scripts\.squirrels\.flee"\)\n$/,
  );
  assert.match(
    tested["data.lua"]!,
    /^__branches = .*function __condition\(.* end require\('scripts\.squirrels\.ported'\)\n$/,
  );
});

test("the Lua code that was generated from TypeScript runs as the build wrote it", async (t) => {
  const { runs } = await measure(t, { outcomes: BOTH });
  const { tested } = runs[0]!;
  for (const [name, code] of Object.entries(GENERATED)) assert.equal(tested[name], code);
});

test("when the build fails, no test starts, and no old report stays behind", async (t) => {
  const { exitCode, runs, report } = await measure(t, { buildStatus: 2 });
  assert.deepEqual([exitCode, runs], [2, []]);
  assert.equal(fs.existsSync(report), false);
});

test("when the built mod does not record a TypeScript condition, no test starts", async (t) => {
  const { exitCode, runs, errors } = await measure(t, {
    built: { ...MOD, ...GENERATED, "scripts/squirrels/ported.lua": `__condition("${SOURCE}#1+", 1, 2)` },
  });
  assert.deepEqual([exitCode, runs], [1, []]);
  assert.match(
    errors.join(),
    /^Error: the built mod does not record these conditions\.[^\n]*\nsrc\/scripts\/squirrels\/ported\.ts:3: left$/,
  );
});

test("the report names the outcomes of each condition that happened, in both languages", async (t) => {
  const { report } = await measure(t, { outcomes: `1\n-1\n${SOURCE}#1+\n-3\n${SOURCE}#2-\n${SOURCE}#2+\n` });
  assert.equal(
    fs.readFileSync(report, "utf8"),
    [
      "SF:squirrel_madness/scripts/squirrels/flee.lua",
      "BRDA:2,1,0,1",
      "BRDA:2,1,1,1",
      "BRDA:3,2,0,0",
      "BRDA:3,2,1,0",
      "end_of_record",
      "SF:squirrel_madness/scripts/squirrels/hide.lua",
      "BRDA:1,3,0,0",
      "BRDA:1,3,1,1",
      "end_of_record",
      `SF:${SOURCE}`,
      "BRDA:2,1,0,1",
      "BRDA:2,1,1,0",
      "BRDA:3,2,0,1",
      "BRDA:3,2,1,1",
      "end_of_record",
      "",
    ].join("\n"),
  );
});

test("a TypeScript condition that was always true is printed, and is no failure", async (t) => {
  const { exitCode, logs } = await measure(t, { outcomes: `1\n${SOURCE}#1+\n${SOURCE}#2-\n${SOURCE}#2+` });
  assert.deepEqual(
    [exitCode, logs],
    [0, [`${SOURCE}:2: never false: ported\nTypeScript conditions: 3 of 4 outcomes happened in the tests.`]],
  );
});

test("a run that writes no branches is a failure, also when an older run wrote some", async (t) => {
  const { data, exitCode, report, errors } = await measure(t);
  assert.equal(exitCode, 1);
  assert.deepEqual(errors, [
    `Error: the test run wrote no branches to ${path.join(data, "script-output/branches.txt")}`,
  ]);
  assert.equal(fs.existsSync(report), false);
});

for (const [language, outcomes] of [
  ["Lua", ""],
  ["Lua", `${SOURCE}#1+`],
  ["TypeScript", "1\n-2"],
] as const) {
  test(`a run that recorded only ${JSON.stringify(outcomes)} is a failure`, async (t) => {
    const { exitCode, report, errors } = await measure(t, { outcomes });
    assert.deepEqual([exitCode, errors], [1, [`Error: the test run recorded no condition of the ${language} code`]]);
    assert.equal(fs.existsSync(report), false);
  });
}

test("a mod whose modules are all TypeScript needs no condition of the Lua code", async (t) => {
  const lua = { "scripts/tests.lua": MOD["scripts/tests.lua"] };
  const { exitCode, errors } = await measure(t, { lua, outcomes: `${SOURCE}#1+` });
  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(
    (await measure(t, { lua, outcomes: "" })).errors.at(-1),
    "Error: the test run recorded no condition of the TypeScript code",
  );
});

test("a change of the TypeScript code during the run is a failure, because the lines could be wrong", async (t) => {
  const { exitCode, report, errors } = await measure(t, {
    outcomes: BOTH,
    duringRun: (root) => fs.appendFileSync(path.join(root, SOURCE), "// new\n"),
  });
  assert.equal(exitCode, 1);
  assert.match(errors.join(), /^Error: src\/scripts\/ changed during the run/);
  assert.equal(fs.existsSync(report), false);
});

test("the branch coverage run keeps the exit code of failed tests, and leaves no old report behind", async (t) => {
  const { exitCode, report, errors } = await measure(t, { status: 3, outcomes: BOTH });
  assert.deepEqual([exitCode, errors], [3, []]);
  assert.equal(fs.existsSync(report), false);
});

test("the signal reaches the build and the game", async (t) => {
  const { signal } = new AbortController();
  assert.deepEqual((await measure(t, { outcomes: BOTH, signal })).signals, [signal, signal]);
});
