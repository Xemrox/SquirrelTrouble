const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "../..");
const FILE = "squirrel_madness/scripts/a.lua";
// The script runs only on Linux.
const LINUX_ONLY = { skip: process.platform !== "linux" };

// Git sets variables such as GIT_DIR for its hooks. With them, the commit below would go into the real repository.
// ONLY_REPORT would skip the tests of a change.
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && name !== "ONLY_REPORT"));

// Stands in for FactorioTest: each start takes the next run from RUNS, and the last one again when there are no more.
const CLI = `
const fs = require("node:fs"), path = require("node:path");
fs.appendFileSync(process.env.STARTED, "x");
const runs = JSON.parse(process.env.RUNS);
const { log, output, status } = runs[Math.min(fs.statSync(process.env.STARTED).size, runs.length) - 1];
const data = process.argv[process.argv.indexOf("--data-directory") + 1];
if (log !== undefined) fs.writeFileSync(path.join(data, "factorio-current.log"), log);
console.log(output);
process.exitCode = status;
`;
const BUILD = 'import fs from "node:fs";\nfs.cpSync("squirrel_madness", "dist/squirrel_madness", { recursive: true });';

// A small repository with the real scripts, in which one test is slow. So the suite has two parts.
function setUp(t, runs) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-sh-"));
  t.after(() => fs.rmSync(repo, { recursive: true }));
  const write = (file, text, mode) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text, { mode });
  };
  const tools = ["package.json", "test-factorio.ts", "check-test-names.ts", "stoppable.ts"].map((name) => `tooling/${name}`);
  for (const file of ["scripts/test-mutation.sh", "scripts/check-lua-rules.js", "factorio-test.json", ...tools]) {
    write(file, fs.readFileSync(path.join(ROOT, file)));
  }
  write(FILE, "return 1\n");
  write("squirrel_madness/tests/slow_test.lua", 'tags("slow_nut")\n');
  write("src/a.ts", "");
  write("tooling/build-mod.ts", BUILD);
  write("tools/factorio-test/factorio-test.zip", "");
  write("tsconfig.base.json", "{}");
  write("node_modules/factorio-test-cli/cli.js", CLI);
  fs.symlinkSync(path.dirname(require.resolve("luaparse/package.json")), path.join(repo, "node_modules/luaparse"));
  // Mutation tests that run at the same time can lock all CPUs, and this test would wait for them.
  write("bin/flock", "#!/bin/sh\n", 0o755);

  const started = path.join(repo, "started");
  const env = {
    ...CLEAN_ENV, PATH: `${path.join(repo, "bin")}:${process.env.PATH}`, FACTORIO_PATH: process.execPath, FACTORIO_LINUX_PATH: "",
    RUNS: JSON.stringify(runs), STARTED: started,
  };
  const start = (args, more) => spawnSync("bash", ["scripts/test-mutation.sh", ...args], { cwd: repo, env: { ...env, ...more }, encoding: "utf8" });
  return { repo, start, countStarts: () => fs.statSync(started).size };
}

const NO_WINDOW = '   0.009 Program arguments: "factorio" "--test-save" "save.zip" "-c"\n';
const PASSED = `${NO_WINDOW}  34.794 Info RunTest.cpp:105: Test passed at tick 78686\n`;
const STOPPED = `${NO_WINDOW}  43.534 Error RunTest.cpp:101: Error at tick 7592: The mod caused a non-recoverable error.
a.lua:3: broken after the tests
stack traceback:
	a.lua:3: in function 'crack'
`;
const good = { log: PASSED, output: "Tests: 1 passed (1 total)", status: 0 };
const noStart = { output: "Factorio unresponsive: no test run started within 10 seconds", status: 1 };

// [name, runs, exit code, number of starts]
for (const [name, runs, status, starts] of [
  ["whose games end well is not noticed", [good], 0, 2],
  ["that stops the game after the tests is noticed", [{ ...good, log: STOPPED }], 1, 1],
  ["that stops the game after the slow tests is noticed", [good, { ...good, log: STOPPED }], 1, 2],
  ["that crashes the game after the tests is noticed", [{ ...good, log: `${NO_WINDOW}   3.058 Error CrashHandler.cpp:614: Received SIGSEGV\n` }], 1, 1],
  ["after which the game was killed is noticed", [{ ...good, log: NO_WINDOW }], 1, 1],
  ["without a log of the game is noticed", [{ ...good, log: undefined }], 1, 1],
  ["with an empty log of the game is noticed", [{ ...good, log: "" }], 1, 1],
  ["with a failed test is noticed, also when the game ends well", [{ ...good, output: "Tests: 1 failed, 1 passed (2 total)", status: 1 }], 1, 1],
  ["is tested again when the game did not start in time", [noStart, good], 0, 3],
]) {
  test(`a change ${name}`, LINUX_ONLY, (t) => {
    const { repo, start, countStarts } = setUp(t, runs);
    const result = start(["--run-tests", FILE], { REPO: repo, BUILT_MOD: path.join(repo, "squirrel_madness") });
    assert.deepEqual([result.status, countStarts()], [status, starts]);
  });
}

test("when the game stops after the tests of the unchanged mod, no change is tested, and the output shows the error", LINUX_ONLY, (t) => {
  const { repo, start } = setUp(t, [{ ...good, log: STOPPED }]);
  // Otherwise the script downloads lua-mutation-test. It must not get that far.
  const { version } = /^LMUT_VERSION=(?<version>.*)$/m.exec(fs.readFileSync(path.join(repo, "scripts/test-mutation.sh"), "utf8")).groups;
  fs.mkdirSync(path.join(repo, `node_modules/.cache/lua-mutation-test-${version}`), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: repo, env: CLEAN_ENV });
  git("init", "--quiet");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "--message", "first");

  const { status, stdout, stderr } = start([FILE]);
  assert.equal(status, 1);
  assert.match(stdout, /^Tests: 1 passed[^]*broken after the tests[^]*\nError: the error above stopped the game/);
  assert.equal(stderr, "");
});
