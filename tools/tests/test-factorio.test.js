const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { commandFor, readEnv } = require("../../scripts/test-factorio.js");

const CLI = "node_modules/factorio-test-cli/cli.js";
const ARGS = ["run", "--factorio-args", "--verbose", "--", "a filter"];
const REST = ARGS.slice(1);
const toWindowsPath = (file) => file.replace("/mnt/c/", "C:\\").replaceAll("/", "\\");

// [system, FACTORIO_PATH, wslpath, command]
const SYSTEMS = [
  ["Windows", "C:/Factorio/factorio.exe", undefined, [process.execPath, [CLI, "run", "--factorio-path", "C:/Factorio/factorio.exe", ...REST]]],
  ["WSL with the Factorio of Windows", "/mnt/c/Program Files/factorio.exe", toWindowsPath, ["node.exe", [CLI, "run", "--factorio-path", "C:\\Program Files\\factorio.exe", ...REST]]],
  ["WSL with the Factorio of Linux", "/home/me/factorio", toWindowsPath, [process.execPath, [CLI, "run", "--factorio-path", "/home/me/factorio", ...REST]]],
  ["Linux", "/home/me/factorio", undefined, [process.execPath, [CLI, "run", "--factorio-path", "/home/me/factorio", ...REST]]],
  ["a system without FACTORIO_PATH", undefined, toWindowsPath, [process.execPath, [CLI, ...ARGS]]],
];

for (const [system, factorio, convert, command] of SYSTEMS) {
  test(`starts FactorioTest on ${system}`, () => {
    assert.deepEqual(commandFor(ARGS, factorio, convert), command);
  });
}

test(".env.local wins over a system variable", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  const file = path.join(folder, ".env.local");
  process.env.SQUIRREL_TEST = "from the system";
  try {
    fs.writeFileSync(file, '# my Factorio\nSQUIRREL_TEST="from the file"\n');
    assert.equal(readEnv(file).SQUIRREL_TEST, "from the file");
    assert.equal(readEnv(path.join(folder, "missing")).SQUIRREL_TEST, "from the system");
  } finally {
    delete process.env.SQUIRREL_TEST;
    fs.rmSync(folder, { recursive: true });
  }
});
