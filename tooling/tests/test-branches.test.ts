import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { main } from "../test-branches.ts";
import { startCopy } from "./start-copy.ts";

const SOURCE = "src/scripts/squirrels/a.ts";
const TYPESCRIPT = { [SOURCE]: "export const a = 1;\nif (near) run();\nexport const b = left ?? right;\n" };
// The built mod. The plugin of TypeScriptToLua records the conditions.
const MOD = {
  "control.lua": 'require("scripts.squirrels.a")\n',
  "data.lua": "require('scripts.squirrels.a')\n",
  "scripts/squirrels/a.lua": `if __condition("${SOURCE}#1+", "${SOURCE}#1-", near) then run() end\nb = __present("${SOURCE}#2+", "${SOURCE}#2-", left) or right\n`,
  "scripts/tests.lua": "require('tests.a')\n",
  "lualib_bundle.lua": "if helper then run() end\n",
};

const write = (folder: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
};
const readFiles = (folder: string, files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.keys(files).map((name) => [name, fs.readFileSync(path.join(folder, name), "utf8")]));

const OUTCOME = `${SOURCE}#1+`;

interface StandIn {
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
  { buildStatus = 0, built = MOD, status = 0, outcomes, duringRun, signal }: StandIn = {},
) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "branches-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const root = path.join(folder, "repo"),
    data = path.join(folder, "data");
  write(root, TYPESCRIPT);
  write(data, {
    "script-output/branches.txt": OUTCOME,
    "script-output/branches.info": "old",
    "branches-mod/old.lua": "",
  });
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

test("the tests run on a mod of their own that writes the outcomes after the tests", async (t) => {
  const { data, exitCode, builds, runs, errors } = await measure(t, { outcomes: OUTCOME });
  assert.deepEqual([exitCode, errors, runs.length], [0, [], 1]);
  assert.deepEqual(builds, [["--branches", "../data/branches-mod"]]);
  const { args, tested } = runs[0]!;
  assert.deepEqual(args, ["run", "--mod-path=../data/branches-mod"]);
  assert.match(tested["scripts/tests.lua"]!, /^require\('tests\.a'\)\n\nafter_all\([^]*"branches\.txt"/);
  for (const name of ["scripts/squirrels/a.lua", "lualib_bundle.lua"] as const) assert.equal(tested[name], MOD[name]);
  assert.equal(fs.existsSync(path.join(data, "branches-mod/old.lua")), false);
});

test("the recorder exists before the first module loads, in each stage", async (t) => {
  const { runs } = await measure(t, { outcomes: OUTCOME });
  const { tested } = runs[0]!;
  assert.match(
    tested["control.lua"]!,
    /^__branches = .*function __condition\(.* end require\("scripts\.squirrels\.a"\)\n$/,
  );
  assert.match(
    tested["data.lua"]!,
    /^__branches = .*function __condition\(.* end require\('scripts\.squirrels\.a'\)\n$/,
  );
});

test("when the build fails, no test starts, and no old report stays behind", async (t) => {
  const { exitCode, runs, report } = await measure(t, { buildStatus: 2 });
  assert.deepEqual([exitCode, runs], [2, []]);
  assert.equal(fs.existsSync(report), false);
});

test("when the built mod does not record a condition, no test starts", async (t) => {
  const { exitCode, runs, errors } = await measure(t, {
    built: { ...MOD, "scripts/squirrels/a.lua": `__condition("${SOURCE}#1+", 1, 2)` },
  });
  assert.deepEqual([exitCode, runs], [1, []]);
  assert.match(
    errors.join(),
    /^Error: the built mod does not record these conditions\.[^\n]*\nsrc\/scripts\/squirrels\/a\.ts:3: left$/,
  );
});

test("the report names the outcomes of each condition that happened", async (t) => {
  const { report } = await measure(t, { outcomes: `${SOURCE}#1+\n${SOURCE}#2-\n${SOURCE}#2+\n` });
  assert.equal(
    fs.readFileSync(report, "utf8"),
    [`SF:${SOURCE}`, "BRDA:2,1,0,1", "BRDA:2,1,1,0", "BRDA:3,2,0,1", "BRDA:3,2,1,1", "end_of_record", ""].join("\n"),
  );
});

test("a condition that was always true is printed, and is no failure", async (t) => {
  const { exitCode, logs } = await measure(t, { outcomes: `${SOURCE}#1+\n${SOURCE}#2-\n${SOURCE}#2+` });
  assert.deepEqual(
    [exitCode, logs],
    [0, [`${SOURCE}:2: never false: near\nConditions: 3 of 4 outcomes happened in the tests.`]],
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

test("a run that recorded nothing is a failure", async (t) => {
  const { exitCode, report, errors } = await measure(t, { outcomes: "\n" });
  assert.deepEqual([exitCode, errors], [1, ["Error: the test run recorded no condition"]]);
  assert.equal(fs.existsSync(report), false);
});

test("a change of the TypeScript code during the run is a failure, because the lines could be wrong", async (t) => {
  const { exitCode, report, errors } = await measure(t, {
    outcomes: OUTCOME,
    duringRun: (root) => fs.appendFileSync(path.join(root, SOURCE), "// new\n"),
  });
  assert.equal(exitCode, 1);
  assert.match(errors.join(), /^Error: src\/scripts\/ changed during the run/);
  assert.equal(fs.existsSync(report), false);
});

test("the branch coverage run keeps the exit code of failed tests, and leaves no old report behind", async (t) => {
  const { exitCode, report, errors } = await measure(t, { status: 3, outcomes: OUTCOME });
  assert.deepEqual([exitCode, errors], [3, []]);
  assert.equal(fs.existsSync(report), false);
});

test("the signal reaches the build and the game", async (t) => {
  const { signal } = new AbortController();
  assert.deepEqual((await measure(t, { outcomes: OUTCOME, signal })).signals, [signal, signal]);
});

test("the started tool fails in a checkout without the code of the mod", (t) => {
  const { status, stderr } = startCopy(t, "tooling/test-branches.ts");
  assert.equal(status, 1);
  assert.match(stderr, /ENOENT.*scripts/);
});
