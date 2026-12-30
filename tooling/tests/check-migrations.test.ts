import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { findMigrationProblems } from "../check-migrations.ts";

const STORAGE = "local storage_lib = {}\nfunction storage_lib.ensure() end\nreturn storage_lib";

/** Checks a mod of these files. The keys are paths in the mod. */
function check(t: TestContext, files: Record<string, string>): string[] {
  const mod = fs.mkdtempSync(path.join(os.tmpdir(), "check-migrations-"));
  t.after(() => fs.rmSync(mod, { recursive: true }));
  for (const [file, content] of Object.entries({ "scripts/storage.lua": STORAGE, ...files })) {
    fs.mkdirSync(path.dirname(path.join(mod, file)), { recursive: true });
    fs.writeFileSync(path.join(mod, file), content);
  }
  return findMigrationProblems(mod);
}

/** Checks one migration that may use `scripts/a.lua`. */
const checkOne = (t: TestContext, migration: string, module = "") =>
  check(t, { "migrations/one.lua": migration, "scripts/a.lua": module });

/** Checks a migration that calls the function `run` of a module with this code. */
const checkRun = (t: TestContext, module: string) =>
  checkOne(t, 'local a = require("scripts.a")\na.run()', `local function run() end\n${module}`);

test("accepts functions that the module has", (t) => {
  const uses = [
    'local storage_lib = require("scripts.storage")\nstorage_lib.ensure()',
    'local ensure = require("scripts.storage").ensure\nensure()',
    'require("scripts/storage")["ensure"]()',
    'require "scripts.storage".ensure()',
    'local storage_lib = require("scripts.storage")\npcall(storage_lib.ensure)',
    'if storage.old then\n  local ensure = require("scripts.storage").ensure\n  ensure()\nend',
  ];

  for (const use of uses) assert.deepEqual(checkOne(t, use), [], use);
});

test("names the migration, the line, and the function that is missing", (t) => {
  const uses = [
    'local storage_lib = require("scripts.storage")\nstorage_lib.gone()',
    'local storage_lib = require("scripts.storage")\nlocal gone = storage_lib.gone\ngone()',
    'local storage_lib = require("scripts.storage")\nstorage_lib["gone"]()',
    'local storage_lib = require("scripts.storage")\nstorage_lib:gone()',
    'local storage_lib = require("scripts.storage")\nfor _, id in pairs(storage_lib.gone) do print(id) end',
  ];

  for (const use of uses) {
    assert.deepEqual(checkOne(t, use), ["migrations/one.lua:2: scripts/storage.lua has no gone"], use);
  }
});

test("names the migration and the module that is missing", (t) => {
  const expected = ["migrations/one.lua:1: scripts/gone.lua does not exist"];

  assert.deepEqual(checkOne(t, 'local gone = require("scripts.gone")\ngone.run()'), expected);
  assert.deepEqual(checkOne(t, 'require("scripts.gone")'), expected);
});

test("checks each migration, and finds the functions of the other ones", (t) => {
  const problems = check(t, {
    "migrations/one.lua": 'require("scripts.storage").first()',
    "migrations/two.lua": 'require("scripts.storage").ensure()',
    "migrations/three.lua": 'require("scripts.storage").second()\nrequire("scripts.gone")',
    "migrations/three.json": "{}",
  });

  assert.deepEqual(problems, [
    "migrations/one.lua:1: scripts/storage.lua has no first",
    "migrations/three.lua:1: scripts/storage.lua has no second",
    "migrations/three.lua:2: scripts/gone.lua does not exist",
  ]);
});

test("a mod without a migration in Lua is a problem, because the check would look at nothing", (t) => {
  assert.deepEqual(check(t, {}), ["migrations/ contains no Lua file"]);
  assert.deepEqual(check(t, { "migrations/one.json": "{}" }), ["migrations/ contains no Lua file"]);
});

test("knows the ways in which our Lua modules offer a function", (t) => {
  const modules = [
    "return { run = run }",
    'return { ["run"] = run }',
    "local M = { run = run }\nreturn M",
    "local M = {}\nM.run = run\nreturn M",
    'local M = {}\nM["run"] = function() end\nreturn M',
    "local M = {}\nfunction M:run() end\nreturn M",
    "local late\nfunction late() end\nreturn { run = late }",
    'local storage_lib = require("scripts.storage")\nlocal M = {}\nM.run = storage_lib.ensure\nreturn M',
    'local storage_lib = require("scripts.storage")\nreturn { run = storage_lib.ensure }',
    'return { run = require("scripts.storage").ensure }',
    "local M = {}\nfunction M.other() M.count = 1 end\nM.run = run\nreturn M",
  ];

  for (const module of modules) assert.deepEqual(checkRun(t, module), [], module);
});

test("a function that the module takes from another module must exist there", (t) => {
  const missing = ["migrations/one.lua:2: scripts/storage.lua has no gone"];

  assert.deepEqual(checkRun(t, 'local lib = require("scripts.storage")\nreturn { run = lib.gone }'), missing);
  assert.deepEqual(checkRun(t, 'local gone = require("scripts.storage").gone\nreturn { run = gone }'), missing);
  assert.deepEqual(checkRun(t, 'return { run = require("scripts.gone").run }'), [
    "migrations/one.lua:2: scripts/gone.lua does not exist",
  ]);
});

test("a function that the module removes again is missing", (t) => {
  const missing = ["migrations/one.lua:2: scripts/a.lua has no run"];

  assert.deepEqual(checkRun(t, "local M = { run = run }\nM.run = nil\nreturn M"), missing);
  assert.deepEqual(checkRun(t, ""), missing);
});

test("checks tables inside a module", (t) => {
  const module = "local M = { ops = { run = function() end } }\nreturn M";
  const use = (name: string) => checkOne(t, `local a = require("scripts.a")\na.ops.${name}()`, module);

  assert.deepEqual(use("run"), []);
  assert.deepEqual(use("gone"), ["migrations/one.lua:2: scripts/a.lua has no ops.gone"]);
});

test("follows writes into inner tables and through other names of a table", (t) => {
  const use = (module: string) =>
    checkOne(t, 'local a = require("scripts.a")\na.ops.run()', `local M = { ops = {} }\n${module}\nreturn M`);
  const missing = ["migrations/one.lua:2: scripts/a.lua has no ops.run"];
  const unknown = ["migrations/one.lua:2: cannot see whether scripts/a.lua has ops.run"];

  assert.deepEqual(use("function M.ops.run() end"), []);
  assert.deepEqual(use("local ops = M.ops\ndo function ops.run() end end"), []);
  assert.deepEqual(use("local N = M\nfunction N.ops.run() end"), []);
  assert.deepEqual(use("function M.ops.run() end\nM.ops.run = nil"), missing);
  assert.deepEqual(use("function M.ops.run() end\nlocal N = M\nN.ops.run = nil"), missing);
  assert.deepEqual(use("function M.ops.run() end\nM.ops = {}"), missing);
  assert.deepEqual(use("if script.active_mods.other then function M.ops.run() end end"), unknown);
  assert.deepEqual(use("M.ops[create()] = 5"), unknown);
  assert.deepEqual(use("M[create()].run = 5"), ["migrations/one.lua:2: cannot see whether scripts/a.lua has ops"]);
});

test("does not guess what a module offers", (t) => {
  const unknown = ["migrations/one.lua:2: cannot see whether scripts/a.lua has run"];
  const modules = [
    "local M = {}\nif script.active_mods.other then M.run = run end\nreturn M",
    "local M = {}\nfunction M.install(deps) M.run = deps.run end\nreturn M",
    "local M = {}\nfor name, value in pairs({ run = run }) do M[name] = value end\nreturn M",
    'local M = {}\nlocal name = "run"\nM[name] = run\nreturn M',
    "local M = { run = run }\nif script.active_mods.other then M.run = 5 end\nreturn M",
    "return { run = run, [create()] = 5 }",
    "local M = { run = run }\nM[create()] = nil\nreturn M",
    "local late\nif script.active_mods.other then function late() end end\nreturn { run = late }",
    "local late\nlocal function init() late = function() end end\nreturn { run = late, init = init }",
    "local late\nreturn { run = late }",
    "local late = run\nlate = create()\nreturn { run = late }",
    "local M = { run = run }\nlocal N = M\nN = create()\nN.run = nil\nreturn M",
  ];

  for (const module of modules) assert.deepEqual(checkRun(t, module), unknown, module);
  for (const module of ["return setmetatable({}, { __index = { run = run } })", "local M = {}\nM = {}\nreturn M"]) {
    assert.deepEqual(checkRun(t, module), ["migrations/one.lua:1: cannot see what scripts/a.lua returns"], module);
  }
  assert.deepEqual(checkRun(t, "local M = {}\nM.run = M.run\nreturn M"), [
    "migrations/one.lua: cannot follow a value that depends on itself",
  ]);
});

test("a migration can call only what is surely a function", (t) => {
  const expected = ["migrations/one.lua:2: cannot see that run of scripts/a.lua is a function"];

  for (const value of ["5", "{}", "create()", "math.floor"]) {
    assert.deepEqual(checkRun(t, `return { run = ${value} }`), expected, value);
  }
  for (const call of ['a.run "x"', "a.run { 1 }"]) {
    assert.deepEqual(checkOne(t, `local a = require("scripts.a")\n${call}`, "return { run = 5 }"), expected, call);
  }
  assert.deepEqual(checkOne(t, 'local a = require("scripts.a")\na.made.run()', "return { made = create() }"), [
    "migrations/one.lua:2: cannot see that made.run of scripts/a.lua is a function",
  ]);
  assert.deepEqual(
    checkOne(t, 'local limit = require("scripts.a").limit\nprint(limit)', "return { limit = 2 * 3 }"),
    [],
  );
  assert.deepEqual(checkOne(t, 'local a = require("scripts.a")\na()', "return {}"), [
    "migrations/one.lua:2: cannot see that scripts/a.lua is a function",
  ]);
});

test("does not guess which module a migration loads", (t) => {
  const uses = ["require(name)", 'pcall(require, "scripts.gone")', 'require("scripts." .. "gone")', "require()"];

  for (const use of uses) {
    assert.deepEqual(checkOne(t, use), ["migrations/one.lua:1: cannot see which module require loads here"], use);
  }
  for (const name of ["load", "package", "_G", "_ENV"]) {
    assert.deepEqual(checkOne(t, `${name}["x"]()`), [
      `migrations/one.lua:1: cannot see which code ${name} reaches here`,
    ]);
  }
});

test("does not guess what happens to a module that a migration passes on", (t) => {
  const uses = [
    "print(lib)",
    "lib[name]()",
    "local all = { lib }",
    "local other = lib or game",
    "local other\nother = lib",
    "for _, run in pairs(lib) do run() end",
  ];

  for (const use of uses) {
    const problems = checkOne(t, `local lib = require("scripts.storage")\n${use}`);
    assert.equal(problems.length, 1, use);
    assert.match(problems[0]!, /^migrations\/one\.lua:\d: cannot follow how this uses scripts\/storage\.lua$/, use);
  }
});

test("does not guess what happens to an inner table with functions, but accepts plain data", (t) => {
  const module = `local function run() end
    local M = { ops = { run = run }, list = { run }, names = { "nut", { 2 * 3, id = "acorn" } }, deep = { ops = { run } } }
    M.types = {}
    for _, name in pairs(M.names) do M.types[name] = true end
    return M`;
  const use = (code: string) => checkOne(t, `local a = require("scripts.a")\n${code}`, module);

  const unsafe = ["a.ops[name]()", "print(a.ops)", "local ops\nops = a.ops", "print(a.list)", "print(a.deep)"];
  for (const code of unsafe) {
    const problems = use(code);
    assert.equal(problems.length, 1, code);
    assert.match(problems[0]!, /^migrations\/one\.lua:\d: cannot follow how this uses \w+ of scripts\/a\.lua$/, code);
  }
  const safe = ["for _, name in pairs(a.names) do print(name) end", "print(a.names[1], a.types)", "print(a.ops.run)"];
  for (const code of safe) assert.deepEqual(use(code), [], code);
  assert.deepEqual(checkOne(t, 'print(require("scripts.a"))', "return { limit = 5 }"), [
    "migrations/one.lua:1: cannot follow how this uses scripts/a.lua",
  ]);
});

test("does not guess which module a variable with several values contains", (t) => {
  const migration = 'local lib = require("scripts.storage")\nif storage.old then lib = game end\nlib.gone()';

  assert.deepEqual(checkOne(t, migration), ["migrations/one.lua:1: cannot follow how this uses scripts/storage.lua"]);
});

test("a name belongs to its block, and to the last declaration", (t) => {
  const problems = checkOne(
    t,
    `local lib = require("scripts.storage")
     for _, lib in pairs(storage.old) do lib.first() end
     for lib = 1, 2 do print(lib) end
     print(game.lib, { lib = 5 })
     local function use(lib) lib.second() end
     do local lib = { third = use } lib.third() end
     lib.fourth()
     local lib = game
     lib.fifth()`,
  );

  assert.deepEqual(problems, ["migrations/one.lua:7: scripts/storage.lua has no fourth"]);
});

test("does not check functions of the game and of the migration itself", (t) => {
  const migration = `
    local counts = {}
    counts.run = game.print
    counts.run(#counts.none)
    local function rename(record) record.entity.destroy() end
    for _, record in pairs(storage.squirrels) do rename(record) end
    local last
    last = rename
    last(("x"):rep(3))`;

  assert.deepEqual(checkOne(t, migration), []);
});

test("a file with a syntax error is a problem", (t) => {
  assert.match(checkOne(t, "local = 1")[0]!, /^migrations\/one\.lua: cannot read migrations\/one\.lua: \[1:\d+\] /);
  assert.match(checkRun(t, "return {")[0]!, /^migrations\/one\.lua: cannot read scripts\/a\.lua: \[\d+:\d+\] /);
});

/** Compiles TypeScript with our settings, without a check of the types, and checks the Lua code that it becomes. */
function checkTypeScript(t: TestContext, files: Record<string, string>): string[] {
  const root = path.join(import.meta.dirname, "../..");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "check-migrations-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, "src", file)), { recursive: true });
    fs.writeFileSync(path.join(folder, "src", file), content);
  }
  fs.symlinkSync(path.join(root, "node_modules"), path.join(folder, "node_modules"), "junction");
  fs.copyFileSync(path.join(root, "tsconfig.base.json"), path.join(folder, "tsconfig.base.json"));
  fs.copyFileSync(path.join(root, "src/tsconfig.json"), path.join(folder, "src/tsconfig.json"));

  const tstl = path.join(root, "node_modules/typescript-to-lua/dist/tstl.js");
  const args = [tstl, "-p", path.join(folder, "src/tsconfig.json"), "--outDir", path.join(folder, "mod")];
  const { status, stdout } = spawnSync(process.execPath, [...args, "--sourceMapTraceback"], { encoding: "utf8" });
  assert.equal(status, 0, stdout);
  return findMigrationProblems(path.join(folder, "mod"));
}

const PORTED = {
  "scripts/first/module.ts": `
    export const nut = () => 1;
    export function late() { return helper(); }
    function helper() { return 2; }
    export { helper };`,
  "scripts/second/module.ts": `
    import { late } from "../first/module";
    export { nut as renamed } from "../first/module";
    export { late };
    let inner: (() => number) | undefined;
    export function init() { inner = () => 4; for (const n of [1, 2]) { if (n > 1) continue; late(); } }
    export { inner };
    export namespace Ns { export function run() { return 5; } }
    export default function () { return 3; }`,
};

test("reads the Lua code of ported modules and migrations", (t) => {
  // Both modules have the same local name in the Lua code.
  const migration = `
    import { helper, nut } from "../scripts/first/module";
    import create, { late, Ns, renamed } from "../scripts/second/module";
    import * as all from "../scripts/first/module";
    import "../scripts/second/module";
    print(helper(), nut(), create(), Ns.run(), late(), renamed(), all.late(), [1].filter((n) => n > nut()));`;

  assert.deepEqual(checkTypeScript(t, { ...PORTED, "migrations/one.ts": migration }), []);
});

test("finds missing functions in the Lua code of a ported module", (t) => {
  const migration = `
    // @ts-ignore
    import { gone, inner, Ns } from "../scripts/second/module";
    gone();
    inner?.();
    // @ts-ignore
    Ns.gone();`;

  const problems = checkTypeScript(t, { ...PORTED, "migrations/one.ts": migration });

  const texts = problems.map((problem) => problem.replace(/^migrations\/one\.lua:\d+: /, ""));
  assert.deepEqual(texts, [
    "scripts/second/module.lua has no gone",
    "cannot see whether scripts/second/module.lua has inner",
    "scripts/second/module.lua has no Ns.gone",
  ]);
});
