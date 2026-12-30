// Prints the results of the mutation tests of all Lua scripts as one line of JSON, for the dashboard:
// `collect-mutation-metrics.js <folder with the results>`. It leaves out the results of the TypeScript modules: their changes are of
// other kinds, so a total of both languages would say nothing.
const { listLuaScripts, listModScripts, readResults } = require("./mutation-baseline.js");
const { readCommit } = require("./read-commit.js");

function summarize(results, scripts) {
  const missing = scripts.filter((file) => !results.has(file));
  if (missing.length > 0) throw new Error(`No results for ${missing.join(", ")}`);
  const entries = [...results.values()].filter(({ file }) => scripts.includes(file));
  const [sha, ...others] = new Set(entries.map((entry) => entry.commit));
  if (others.length > 0) throw new Error(`The results come from different commits: ${[sha, ...others].join(", ")}`);

  const sum = (key) => entries.reduce((total, entry) => total + entry[key], 0);
  const mutants = sum("mutants"), noticed = sum("noticed");
  return {
    sha,
    // Rounded down, like the score of each script.
    score: Math.floor((noticed * 1000) / mutants) / 10,
    mutants,
    noticed,
    timedOut: sum("timedOut"),
    details: entries.map(({ file, score, mutants, noticed, timedOut, survivors }) => ({
      file: file.replace("squirrel_madness/scripts/", ""), score, mutants, noticed, timedOut, survivors,
    })),
  };
}

function collect(folder, luaScripts = listLuaScripts(), modScripts = listModScripts()) {
  return summarize(readResults([folder], modScripts), luaScripts);
}

module.exports = { collect, summarize };

if (require.main === module) {
  const metrics = collect(process.argv[2]);
  console.log(JSON.stringify({ ...metrics, ...readCommit(metrics.sha) }));
}
