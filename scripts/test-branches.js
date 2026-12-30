// Builds the mod, runs all runtime tests, and writes the branch coverage of the Lua and TypeScript code to
// ../.factorio-test/script-output/branches.info. For TypeScript, it also prints the outcomes that never happened.
// This is a run of its own, because recorded conditions change which lines count as covered.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { addRecorder, findUnrecorded, readModules, report: reportTypeScript } = require("../tooling/branches.ts");
const { RECORDER, WRITER, instrument, toLcov } = require("./branch-coverage.js");
const { DATA, buildMod, run } = require("../tooling/test-factorio.ts");
const { runStoppable } = require("../tooling/stoppable.ts");

// Wraps the conditions of the Lua code in the built mod. Returns the {file, line} of each one.
// Only the files in `source` are Lua code of ours. TypeScriptToLua wrote the others, and its plugin already records their conditions.
function instrumentMod(copy, source) {
  const conditions = [];
  for (const name of fs.readdirSync(path.join(source, "scripts"), { recursive: true })) {
    if (!name.endsWith(".lua") || name === "tests.lua") continue;
    const target = path.join(copy, "scripts", name);
    const { code, lines } = instrument(fs.readFileSync(target, "utf8"), conditions.length + 1);
    fs.writeFileSync(target, code);
    const file = `squirrel_madness/scripts/${name.replaceAll("\\", "/")}`;
    conditions.push(...lines.map((line) => ({ file, line })));
  }
  const control = path.join(copy, "control.lua");
  fs.writeFileSync(control, RECORDER + fs.readFileSync(control, "utf8"));
  fs.appendFileSync(path.join(copy, "scripts/tests.lua"), WRITER);
  return conditions;
}

// Returns the exit code. The signal stops the build and the game.
async function main({ build = buildMod, runTests = run, root = path.join(__dirname, ".."), data = DATA, signal } = {}) {
  const outcomesFile = path.join(data, "script-output/branches.txt");
  const report = path.join(data, "script-output/branches.info");
  const copy = path.join(data, "branches-mod");
  // A relative path, because WSL starts the Windows version of Node, which reads absolute paths differently.
  const mod = path.relative(root, copy).replaceAll("\\", "/");
  const fail = (message) => {
    console.error(`Error: ${message}`);
    return 1;
  };

  for (const old of [outcomesFile, report, copy]) fs.rmSync(old, { recursive: true, force: true });
  const modules = readModules(root);
  const buildStatus = await build({ args: ["--branches", mod], signal });
  if (buildStatus !== 0) return buildStatus;
  const unrecorded = findUnrecorded(modules, copy);
  if (unrecorded.length > 0) {
    return fail(`the built mod does not record these conditions. Is the code unreachable? Otherwise, extend tooling/branch-recorder.ts:\n${unrecorded.join("\n")}`);
  }
  addRecorder(copy);
  const conditions = instrumentMod(copy, path.join(root, "squirrel_madness"));

  const status = await runTests(["run", `--mod-path=${mod}`], { signal });
  if (status !== 0) return status;
  if (!fs.existsSync(outcomesFile)) return fail(`the test run wrote no branches to ${outcomesFile}`);
  if (!isDeepStrictEqual(readModules(root), modules)) {
    return fail("src/scripts/ changed during the run, so the branches do not fit the code. Run the command again.");
  }
  // A number stands for an outcome in Lua, and a text for one in TypeScript.
  const outcomes = fs.readFileSync(outcomesFile, "utf8").split("\n").filter((outcome) => outcome.trim() !== "");
  const ids = outcomes.filter((outcome) => /^-?\d+$/.test(outcome)).map(Number);
  // When all modules are TypeScript, the Lua code has no conditions.
  if (conditions.length > 0 && ids.length === 0) return fail("the test run recorded no condition of the Lua code");
  if (ids.length === outcomes.length) return fail("the test run recorded no condition of the TypeScript code");
  const { lcov, summary } = reportTypeScript(modules, new Set(outcomes));
  fs.writeFileSync(report, toLcov(conditions, ids) + lcov);
  console.log(summary);
  return 0;
}

module.exports = { main };

if (require.main === module) runStoppable((signal) => main({ signal }), "Branch coverage: stopped, no result");
