import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { type TestRun } from "../check-test-names.ts";
import { createRecord, format, main, type Metrics } from "../lua-record.ts";
import { type Checkout } from "../lua-version.ts";
import { startCopy } from "./start-copy.ts";

const RUN: TestRun = {
  factorio: "2.1.28",
  startedAt: 0,
  tests: [
    { name: "nuts > roll", result: "skipped" },
    { name: "nuts > fall", result: "passed" },
    { name: "Bark", result: "passed" },
  ],
};
const FUNCTION = { complexity: 2, crap: 2.1, lines: 10, hit: 9, branches: 4, taken: 1 };
const METRICS: Metrics = {
  sha: "abc",
  tests: 2,
  limit: 15,
  details: [
    { ...FUNCTION, file: "trees/oak.lua" },
    { ...FUNCTION, file: "trees/oak.lua", lines: 90, hit: 1, crap: 16.1 },
    { ...FUNCTION, file: "trees/elm.lua" },
    { ...FUNCTION, file: "runtime.lua" },
  ],
};
const MODULES = ["trees/oak.lua", "trees/elm.lua", "runtime.lua", "constants.lua"];

test("sums up the lines and branches of each module and package", () => {
  const { total, packages, modules } = createRecord(RUN, METRICS, MODULES);

  assert.deepEqual(Object.keys(modules), ["constants.lua", "runtime.lua", "trees/elm.lua", "trees/oak.lua"]);
  assert.equal(modules["constants.lua"]?.functions, 0);
  assert.equal(modules["constants.lua"].highestCrap, 0);
  assert.deepEqual([modules["trees/oak.lua"]?.lines, modules["trees/elm.lua"]?.lines], [100, 10]);
  assert.deepEqual(Object.keys(packages), ["trees"]);
  assert.deepEqual(packages["trees"], {
    functions: 3,
    lines: 110,
    coveredLines: 19,
    branches: 12,
    coveredBranches: 3,
    complexity: 6,
    crap: 20.3,
    highestCrap: 16.1,
    aboveCrapLimit: 1,
  });
  assert.equal(total.lines, 120);
});

const above = (limit: number) => createRecord(RUN, { ...METRICS, limit }, MODULES).total.aboveCrapLimit;

test("a function is above the limit only when its score is higher", () => {
  assert.deepEqual([above(16), above(16.1)], [1, 0]);
});

test("writes a sorted record with one line for each test and module", () => {
  const record = createRecord(RUN, METRICS, MODULES);
  const text = format(record);

  assert.deepEqual(JSON.parse(text), record);
  assert.deepEqual(Object.keys(record.tests), ["Bark", "nuts > fall", "nuts > roll"]);
  assert.match(text, /\n {4}"nuts > fall": "passed",\n/);
  assert.match(text, /^\{\n {2}"commit": "abc",\n {2}"factorio": "2\.1\.28",\n/);
  const other = { ...RUN, tests: RUN.tests.toReversed() };
  assert.equal(format(createRecord(other, METRICS, MODULES.toReversed())), text);
});

const withTests = (...tests: TestRun["tests"]) => ({ ...RUN, tests: [...RUN.tests, ...tests] });

test("refuses tests and metrics that do not fit together", () => {
  const twice = withTests({ name: "Bark", result: "passed" });
  assert.throws(() => createRecord(twice, METRICS, MODULES), /two tests have the name: Bark/);
  assert.throws(() => createRecord(withTests({ name: "x", result: "failed" }), METRICS, MODULES), /failed: x/);
  assert.throws(() => createRecord(RUN, { ...METRICS, tests: 3 }, MODULES), /2 tests passed, but the metrics say 3/);
  assert.throws(() => createRecord(RUN, METRICS, ["runtime.lua"]), /unknown module: trees\/oak\.lua/);
  const empty = METRICS.details.map((fn) => ({ ...fn, taken: 0 }));
  assert.throws(() => createRecord(RUN, { ...METRICS, details: empty }, MODULES), /report is empty/);
});

/** Stands in for the checkouts and for the game. `files` changes what the run with the given name writes. */
function createLuaVersion(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lua-record-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const template = path.join(root, "template");
  fs.mkdirSync(path.join(template, "squirrel_madness/scripts/trees"), { recursive: true });
  for (const file of [...MODULES, "tests.lua"]) {
    fs.writeFileSync(path.join(template, "squirrel_madness/scripts", file), "");
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: template,
      encoding: "utf8",
    }).trim();
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Lua version");

  const commands: string[] = [];
  const prepare = async (name: string): Promise<Checkout> => {
    const parent = path.join(root, name);
    const checkout = { parent, repo: path.join(parent, "repo"), data: path.join(parent, "data") };
    fs.cpSync(template, checkout.repo, { recursive: true });
    fs.mkdirSync(path.join(checkout.data, "script-output"), { recursive: true });
    return checkout;
  };
  const run = async ({ data }: Checkout, command: string, ...args: string[]) => {
    commands.push([command, ...args].join(" "));
    if (args.includes("scripts/check-crap.js")) return;
    fs.writeFileSync(
      path.join(data, "factorio-current.log"),
      '   0.000 2026-12-30 13:00:00; Factorio 2.1.28 (build 1)\n   0.001 "--test-arg" "FACTORIO_TEST:{}"\n',
    );
    const tests = RUN.tests.map(({ name, result }) => ({ path: `scripts.tests > ${name}`, result }));
    const results = { timestamp: new Date(Date.now() + 1000).toISOString(), tests };
    fs.writeFileSync(path.join(data, "test-results.json"), JSON.stringify(results));
    if (args.includes("test:branches")) fs.writeFileSync(path.join(data, "script-output/branches.info"), "branches");
  };
  const commit = git("rev-parse", "HEAD");
  const collect = ({ data }: Checkout): Metrics => {
    assert.equal(fs.readFileSync(path.join(data, "script-output/branches.info"), "utf8"), "branches");
    return { ...METRICS, sha: commit };
  };
  const output = path.join(root, "record.json");
  fs.writeFileSync(output, "old record");
  return { root, commands, options: { prepare, run, collect, commit, output } };
}

test("measures both kinds of coverage in two checkouts, writes the record, and deletes the checkouts", async (t) => {
  const { root, commands, options } = createLuaVersion(t);

  const record = await main(options);

  assert.deepEqual(commands.toSorted(), [
    "node scripts/check-crap.js",
    "pnpm run test:branches",
    "pnpm run test:coverage",
  ]);
  assert.equal(fs.readFileSync(options.output, "utf8"), format(record));
  assert.equal(record.commit, options.commit);
  assert.deepEqual(fs.readdirSync(root).toSorted(), ["record.json", "template"]);
});

test("collects the metrics with the script of the checkout", async (t) => {
  const { options } = createLuaVersion(t);
  const { collect: _, ...others } = options;
  const prepare = async (name: string) => {
    const checkout = await options.prepare(name);
    fs.mkdirSync(path.join(checkout.repo, "scripts"));
    // The tool refuses a checkout with changed files.
    fs.appendFileSync(path.join(checkout.repo, ".git/info/exclude"), "/scripts/\n");
    const metrics = JSON.stringify({ ...METRICS, sha: options.commit });
    fs.writeFileSync(
      path.join(checkout.repo, "scripts/collect-metrics.js"),
      `console.log(${JSON.stringify(metrics)});`,
    );
    return checkout;
  };

  const record = await main({ ...others, prepare });

  assert.equal(record.commit, options.commit);
  assert.equal(record.total.functions, METRICS.details.length);
});

test("keeps the old record when something is wrong", async (t) => {
  type Options = ReturnType<typeof createLuaVersion>["options"];
  // Each of these spoils one thing.
  const mistakes: [RegExp, (options: Options) => Partial<Options>][] = [
    [
      /the game crashed/,
      ({ run }) => ({
        run: async (checkout, command, ...args) => {
          if (args.includes("test:branches")) throw new Error("the game crashed");
          await run(checkout, command, ...args);
        },
      }),
    ],
    [
      /changed files/,
      ({ run }) => ({
        run: async (checkout, command, ...args) => {
          await run(checkout, command, ...args);
          fs.writeFileSync(path.join(checkout.repo, "squirrel_madness/scripts/runtime.lua"), "changed");
        },
      }),
    ],
    [
      /branches\.info/,
      ({ run }) => ({
        run: async (checkout, command, ...args) => {
          await run(checkout, command, ...args);
          fs.rmSync(path.join(checkout.data, "script-output/branches.info"), { force: true });
        },
      }),
    ],
    [
      /two runs have different tests/,
      ({ run }) => ({
        run: async (checkout, command, ...args) => {
          await run(checkout, command, ...args);
          const file = path.join(checkout.data, "test-results.json");
          const text = fs.readFileSync(file, "utf8");
          if (args.includes("test:branches")) fs.writeFileSync(file, text.replace("skipped", "passed"));
        },
      }),
    ],
    [/the metrics belong to abc/, () => ({ collect: () => METRICS })],
  ];
  for (const [message, spoil] of mistakes) {
    const { options } = createLuaVersion(t);
    await assert.rejects(main({ ...options, ...spoil(options) }), message);
    assert.equal(fs.readFileSync(options.output, "utf8"), "old record");
  }
});

test("the started tool says that it did not change the record", (t) => {
  // The file has the name of the folder that the tool needs for its checkouts.
  const { status, stderr } = startCopy(t, "tooling/lua-record.ts", (parent) =>
    fs.writeFileSync(path.join(parent, ".lua-version"), ""),
  );
  assert.equal(status, 1);
  assert.match(stderr, /^Error: the record was not changed\. .*\.lua-version/m);
});
