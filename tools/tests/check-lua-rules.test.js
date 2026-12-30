const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { checkRules, findLateRequires, main, printFindings, readMod } = require("../../scripts/check-lua-rules.js");

const STORAGE = `
const TABLES: { [Name in keyof StoredTables]: DropEntries<Name> } = {
  squirrels: keep,
};
const NUMBERS: StoredNumbers = {
  next_squirrel_id: 1,
};
const REMOVED = ["old_panels"];
export function ensure(): void {}`;

const linesOf = (file, source) =>
  checkRules({ "src/scripts/storage.ts": STORAGE, [file]: source }).map(({ line, message }) => `${line} ${message}`);

// [rule, file, bad code, line and start of the message, good code]
const RULES = [
  ["require inside a function", "scripts/a.lua",
    'local function f()\n  return require("scripts.b")\nend', /^2 Move this require/,
    'local b = require("scripts.b")\nlocal function f()\n  return b\nend'],
  ["local copy of a module field", "scripts/a.lua",
    'local b = require("scripts.b")\nlocal run = b.run', /^2 Use the field through its module/,
    'local b = require("scripts.b")\nlocal result, half = b.run(), b.size / 2'],
  ["local copy of a deps field", "scripts/a.lua",
    "function M.install(deps)\n  local run = deps.run\nend", /^2 Use the field through its module/,
    "function M.install(deps)\n  deps.run()\nend"],
  ["local copy of an installed function", "scripts/a.lua",
    'local ops = require("scripts.b").install({})\nlocal run = ops.run', /^2 Use the field through its module/,
    'local ops = require("scripts.b").install({})\nops.run()'],
  ["local copy of a nested module field", "scripts/a.lua",
    'local b = require("scripts.b")\nlocal nut = b.names.nut', /^2 Use the field through its module/,
    'local b = require("scripts.b")\nlocal place = b.resolve(e).position\nlocal speed = b.tiers[name].speed'],
  ["local that gets a module field as its only value", "scripts/a.lua",
    "local run\nfunction M.install(deps)\n  run = deps.run\nend", /^3 Use the field through its module/,
    "local run\nfunction M.install(deps)\n  if x then run = deps.run end\nend"],
  ["runtime global in the data stage", "prototypes/a.lua",
    "local x = 1\ngame.print(x)", /^2 game is nil here: this file runs in the data stage, and game exists only in the runtime stage\. Move/,
    "local x = settings.startup.a.value\ndata:extend({{name = mods.base, x = helpers}})"],
  ["storage in the data stage", "prototypes/a.lua",
    "storage.unknown = 1", /^1 storage is nil here: this file runs in the data stage/,
    "local storage = {}\nstorage.unknown = 1"],
  ["active_mods in the data stage", "data-updates.lua",
    'if script.active_mods["space-age"] then end', /^1 script is nil here.*Read mods\["<name>"\] instead/,
    'if mods["space-age"] then end'],
  ["active_mods in the settings stage", "settings.lua",
    'if script.active_mods["space-age"] then end', /^1 script is nil here.*Read mods\["<name>"\] instead/,
    'if mods["space-age"] then end'],
  ["prototypes in the data stage", "prototypes/a.lua",
    "local x = prototypes.item.wood", /^1 prototypes is nil here.*Read data\.raw instead/,
    "local x = data.raw.item.wood"],
  ["prototypes in the settings stage", "settings-updates.lua",
    "local x = prototypes.item.wood", /^1 prototypes is nil here.*Move this code to the data stage/,
    "local x = data.raw"],
  ["runtime settings in the data stage", "prototypes/a.lua",
    "local x = settings.global.a", /^1 settings\.global is nil here: the data stage has only settings\.startup/,
    "local x = settings.startup.a"],
  ["game while a script loads", "scripts/a.lua",
    "local tick = game.tick", /^1 Move this into a function that runs in an event/,
    "local function f()\n  return game.tick\nend"],
  ["storage while control.lua loads", "control.lua",
    "storage.squirrels = {}", /^1 Move this into a function that runs in an event.*storage is not ready/,
    "script.on_init(function()\n  storage.squirrels = {}\nend)"],
  ["rendering while a script loads", "scripts/a.lua",
    "if x then rendering.clear() end", /^1 Move this into a function that runs in an event/,
    "local entity = prototypes.entity, settings.startup"],
  ["event in the data stage", "data-updates.lua",
    "script.on_event(1, f)", /^1 script is nil here: this file runs in the data stage/,
    "local x = {script = 1, game = 2}"],
  ["settings in the settings stage", "settings.lua",
    "local x = settings.startup", /^1 settings is nil here: this file runs in the settings stage/,
    "data:extend({})"],
  ["data at runtime", "migrations/a.lua",
    "local x = data.raw", /^1 data is nil here: this file runs in the runtime stage.*Read a prototype through prototypes/,
    "local x = prototypes.entity, settings.global"],
  ["mods at runtime", "control.lua",
    'if mods["space-age"] then end', /^1 mods is nil here.*script\.active_mods/,
    'if script.active_mods["space-age"] then end'],
  ["event registered in Lua", "scripts/a.lua",
    "script.on_nth_tick(60, f)", /^1 Register the event in src\/scripts\/runtime\.ts/,
    "script.on_init(f)"],
  ["storage key without a default", "scripts/a.lua",
    "local function f()\n  return storage.squirels\nend", /^2 Add squirels to TABLES or NUMBERS/,
    "local function f()\n  return storage.squirrels, storage.next_squirrel_id\nend"],
  ["storage key as a text", "scripts/a.lua",
    'local function f()\n  return storage["squirels"]\nend', /^2 Add squirels to TABLES or NUMBERS/,
    'local function f(key)\n  return storage["squirrels"], storage[key]\nend'],
  ["removed storage key", "scripts/a.lua",
    "local function f()\n  return storage.old_panels\nend", /^2 Do not use storage\.old_panels/,
    "local function f()\n  return storage.squirrels\nend"],
  ["pairs over get_contents()", "scripts/a.lua",
    "for name, count in pairs(inventory.get_contents()) do end", /^1 Use ipairs/,
    "for _, item in ipairs(inventory.get_contents()) do end"],
  ["pairs over a local with get_contents()", "scripts/a.lua",
    "local items = inventory.get_contents()\nfor name in pairs(items) do end", /^2 Use ipairs/,
    "local items = inventory.get_contents()\nitems = {}\nfor _, item in ipairs(items) do end"],
  ["write to active", "scripts/a.lua",
    "entity.active = false", /^1 For a LuaEntity, write disabled_by_script/,
    "entity.disabled_by_script = true\nlocal is_active = entity.active"],
  ["spill_item_stack without allow_belts", "scripts/a.lua",
    "surface.spill_item_stack({position = p, stack = s})", /^1 Pass one table with position, stack and allow_belts/,
    "surface.spill_item_stack({position = p, stack = s, allow_belts = false})\nsurface.spill_item_stack(options)"],
  ["spill_item_stack with braces", "scripts/a.lua",
    "surface.spill_item_stack{position = p, stack = s}", /^1 Pass one table with position, stack and allow_belts/,
    "surface.spill_item_stack{position = p, stack = s, allow_belts = false}"],
  ["game while a test file loads", "tests/a_test.lua",
    'describe("a", function()\n  local tick = game.tick\nend)', /^2 Move this into it\(\)/,
    'describe("a", function()\n  it("b", function()\n    return game.tick\n  end)\nend)'],
  ["storage in a nested describe", "tests/a_test.lua",
    'describe("a", function()\n  describe.skip("b", function()\n    storage.squirrels = {}\n  end)\nend)', /^3 Move this into it\(\)/,
    'describe("a", function()\n  before_each(function()\n    storage.squirrels = {}\n  end)\nend)'],
  ["syntax of Lua 5.3", "scripts/a.lua",
    "local x = 1\nlocal half = x // 2", /^2 .*Factorio runs Lua 5\.2/,
    "local x = 1\nlocal half = math.floor(x / 2)"],
  ["lookup by unit number", "scripts/a.lua",
    "local function f()\n  return game.get_entity_by_unit_number(1)\nend", /^2 Store the LuaEntity itself/,
    "local function f(record)\n  return record.entity\nend"],
];

for (const [rule, file, bad, finding, good] of RULES) {
  test(`reports: ${rule}`, () => {
    const lines = linesOf(file, bad);
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.match(lines[0], finding);
    assert.deepEqual(linesOf(file, good), []);
  });
}

test("checks calls with braces or a text instead of parentheses", () => {
  assert.deepEqual(linesOf("prototypes/a.lua", 'data:extend{{type = "item"}}\nlog"text"'), []);
  assert.match(linesOf("scripts/a.lua", 'local function f()\n  return require"scripts.b"\nend')[0], /^2 Move this require/);
});

test("stops a test run for a require in an event, but not for other findings", () => {
  const control = 'script.on_nth_tick(60, function()\n  pcall(function()\n    require("scripts.b")\n  end)\nend)';
  const findings = findLateRequires({ "src/scripts/storage.ts": STORAGE, "control.lua": control });
  assert.deepEqual(findings.map(({ file, line }) => `${file}:${line}`), ["control.lua:3"]);
});

test("names the file that it cannot check", () => {
  assert.throws(() => checkRules({ "src/scripts/storage.ts": STORAGE, "scripts/a.lua": Symbol("no text") }), /Cannot check scripts\/a\.lua/);
});

test("fails without the file that lists the storage keys", () => {
  assert.throws(() => checkRules({ "scripts/a.lua": "" }), /Cannot find src\/scripts\/storage\.ts/);
});

test("allows game and storage at the top of a migration", () => {
  assert.deepEqual(linesOf("migrations/a.lua", "storage.squirrels = {game.tick}"), []);
});

test("allows require in a function of a prototype file, because all of its code runs while it loads", () => {
  assert.deepEqual(linesOf("prototypes/a.lua", 'local function f()\n  return require("scripts.b")\nend'), []);
});

test("allows events in no Lua file, because the runtime module is TypeScript", () => {
  for (const file of ["scripts/runtime.lua", "scripts/a/b.lua", "tests/a_test.lua", "migrations/a.lua", "control.lua"])
    assert.match(linesOf(file, "script.on_event(defines.events.on_tick, f)").join(), /^1 Register the event in src\/scripts\/runtime\.ts/, file);
});

test("allows a local that starts with a module field and changes later", () => {
  assert.deepEqual(linesOf("scripts/a.lua", 'local b = require("scripts.b")\nlocal base = b.base\nif x then base = b.other end'), []);
});

test("does not take a local for the module of the same name", () => {
  assert.deepEqual(linesOf("scripts/a.lua", 'local b = require("scripts.b")\nlocal function f(b)\n  local x = b.x\nend'), []);
});

test("allows local copies in tests", () => {
  assert.deepEqual(linesOf("tests/a_test.lua", 'local b = require("scripts.b")\nlocal run = b.run'), []);
});

test("allows a removed storage key only where old saves are handled", () => {
  const use = "local function f()\n  return storage.old_panels\nend";
  assert.deepEqual(linesOf("tests/storage_test.lua", use), []);
  assert.deepEqual(linesOf("migrations/a.lua", use), []);
  assert.equal(linesOf("scripts/a.lua", use).length, 1);
});

const output = () => {
  const rows = [];
  return { rows, log: (row) => rows.push(row) };
};
const FINDING = { file: "scripts/a.lua", line: 2, column: 3, message: "Bad." };

test("prints a finding with its place", () => {
  const out = output();
  printFindings([FINDING], { out, env: {} });
  assert.deepEqual(out.rows, ["squirrel_madness/scripts/a.lua:2:3: Bad."]);
});

test("prints a finding in GitHub Actions as an error at its line", () => {
  const out = output();
  printFindings([FINDING], { out, env: { GITHUB_ACTIONS: "true" } });
  assert.deepEqual(out.rows, ["::error file=squirrel_madness/scripts/a.lua,line=2,col=3::Bad."]);
});

test("passes and counts the files without a finding", () => {
  const out = output();
  assert.equal(main({ sources: { "src/scripts/storage.ts": STORAGE }, out }), 0);
  assert.deepEqual(out.rows, ["lua rules: 0 finding(s) in 0 files"]);
});

test("fails and prints the findings", () => {
  const out = output();
  assert.equal(main({ sources: { "src/scripts/storage.ts": STORAGE, "scripts/a.lua": "a.active = 1" }, out }), 1);
  assert.match(out.rows[0], /scripts\/a\.lua(:|,line=)1\b/);
  assert.equal(out.rows[1], "lua rules: 1 finding(s) in 1 files");
});

test("does not pass when it read no file, for example after a wrong path", () => {
  assert.throws(() => main({ sources: {}, out: output() }), /Cannot find src\/scripts\/storage\.ts/);
});

test("reads the Lua files of the mod and the storage file, sorted and with forward slashes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lua-rules-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const folder of ["squirrel_madness/a", "src/scripts"]) fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const file of ["squirrel_madness/b.lua", "squirrel_madness/a/z.lua", "squirrel_madness/c.lua.txt", "src/scripts/storage.ts", "src/scripts/a.ts"])
    fs.writeFileSync(path.join(root, file), `-- ${file}`);
  assert.deepEqual(Object.entries(readMod(root)), [
    ["a/z.lua", "-- squirrel_madness/a/z.lua"], ["b.lua", "-- squirrel_madness/b.lua"], ["src/scripts/storage.ts", "-- src/scripts/storage.ts"],
  ]);
});

test("reads the mod of this repository without an argument", () => {
  assert.ok("scripts/tests.lua" in readMod());
  assert.ok(checkRules(readMod()).every(({ message }) => !message.startsWith("Add ")));
});

const messagesOf = (file, source) => linesOf(file, source).map((line) => line.replace(/^\d+ /, ""));

test("says which stages have a global and what to do in this one", () => {
  assert.deepEqual(messagesOf("control.lua", "local x = data.raw"), [
    "data is nil here: this file runs in the runtime stage, and data exists only in the settings and data stage. Read a prototype through prototypes, and change one in src/prototypes/.",
  ]);
  assert.deepEqual(messagesOf("settings.lua", "local y = settings.startup"), [
    "settings is nil here: this file runs in the settings stage, and settings exists only in the data and runtime stage. The game reads the settings only after this stage.",
  ]);
  assert.deepEqual(messagesOf("data.lua", "script.on_init(f)"), [
    "script is nil here: this file runs in the data stage, and script exists only in the runtime stage. Move this code to scripts/ and call it from an event.",
  ]);
});

test("knows every global of the runtime stage", () => {
  const source = ["commands", "game", "prototypes", "rcon", "remote", "rendering", "script", "storage"].map((name) => `f(${name})`).join("\n");
  assert.equal(linesOf("data.lua", source).length, 8);
});

test("takes the stage from the whole path", () => {
  assert.equal(linesOf("scripts/data_settings.lua", "local x = data.raw")[0].includes("runtime stage"), true);
});

test("reports the line and the column, sorted by both", () => {
  const source = 'local b = require("scripts.b")\nlocal run = b.run; a.active = 1\n  a.active = 1\nlocal half = 1';
  const findings = checkRules({ "src/scripts/storage.ts": STORAGE, "scripts/a.lua": source });
  assert.deepEqual(findings.map(({ line, column }) => `${line}:${column}`), ["2:1", "2:20", "3:3"]);
});

test("reports a syntax error at its place, without the place in the message", () => {
  const [{ line, column, message }] = checkRules({ "src/scripts/storage.ts": STORAGE, "scripts/a.lua": "local x = 1\nlocal y = )" });
  assert.deepEqual([line, column], [2, 11]);
  assert.match(message, /^(?!\[).* near '\)'\. Factorio runs Lua 5\.2/);
});

test("keeps the reason why it cannot check a file", () => {
  assert.throws(() => checkRules({ "src/scripts/storage.ts": STORAGE, "scripts/a.lua": Symbol("no text") }), (error) => error.cause instanceof TypeError);
  // So many terms parse, but are too deep to walk.
  const deep = `local x = 1${" + 1".repeat(30000)}`;
  assert.throws(() => checkRules({ "src/scripts/storage.ts": STORAGE, "scripts/a.lua": deep }),
    (error) => error.message.startsWith("Cannot check scripts/a.lua: ") && error.cause instanceof RangeError);
});

test("fails when it cannot read a list of the storage file", () => {
  const uses = "function f() return storage.squirrels end";
  const others = "const NUMBERS = {};\nconst REMOVED = [];";
  for (const [list, code] of [
    ["TABLES", others],
    ["TABLES", `const TABLES = makeTables();\n${others}`],
    ["TABLES", `const TABLES = { ...more };\n${others}`],
    ["TABLES", `const TABLES = { [name]: keep };\n${others}`],
    ["NUMBERS", "const TABLES = {};\nconst REMOVED = [];"],
    ["REMOVED", "const TABLES = {}, NUMBERS = {};\nconst REMOVED = [...more];"],
    // The name of a constant is not the key.
    ["REMOVED", "const TABLES = {}, NUMBERS = {};\nconst REMOVED = [OLD_PANELS];"],
  ]) {
    assert.throws(() => checkRules({ "src/scripts/storage.ts": code, "scripts/a.lua": uses }),
      { message: `Cannot read the list ${list} in src/scripts/storage.ts. Write each name directly into it.` });
  }
});

test("names the storage file and the key", () => {
  assert.deepEqual(messagesOf("scripts/a.lua", "local function f()\n  return storage.squirels, storage.old_panels\nend"), [
    "Add squirels to TABLES or NUMBERS in src/scripts/storage.ts. Otherwise storage.squirels is nil in a new game and in old saves.",
    "Do not use storage.old_panels: ensure() in src/scripts/storage.ts removes this old key, so it is always nil here.",
  ]);
});

// Each of these lines is allowed.
const ALLOWED = [
  ["a field of the result of another call", "scripts/a.lua", "local a = f()\nlocal x = a.b"],
  ["a method of another table with the name of an event", "scripts/a.lua", "other.script.on_event(1, f)\nscript.on_event_filter(1)"],
  ["pairs over anything else", "scripts/a.lua", "for k in pairs(t) do end\npairs()\nfor k in pairs(f()) do end"],
  ["a spill without a table, or with a value without a name", "scripts/a.lua", "s.spill_item_stack()\ns.spill_item_stack({p, allow_belts = false})"],
  ["a local function with the name of a global", "prototypes/a.lua", "local function game() end\ngame()"],
  ["a loop variable with the name of a global", "prototypes/a.lua", "for game = 1, 2 do game() end\nfor _, storage in ipairs(t) do storage() end"],
  ["a local of a repeat in its condition", "prototypes/a.lua", "repeat local game = f() until game"],
  ["an assignment to a global of our own", "scripts/a.lua", "x = 1\nif x then x = 2 else x = 3 end"],
];

for (const [rule, file, source] of ALLOWED) {
  test(`allows ${rule}`, () => assert.deepEqual(linesOf(file, source), []));
}

test("checks the arguments and the base of describe()", () => {
  assert.equal(linesOf("tests/a_test.lua", 'describe.each(game.tick)("a", function() end)\ndescribe(game.tick, f)').length, 2);
});

test("checks every part of loops, branches and tables", () => {
  const parts = [
    "for i = game.a, 2 do end", "for i = 1, game.b do end", "for i = 1, 2, game.c do end", "for i = 1, 2 do game.d() end",
    "for k in game.e() do game.f() end", "if game.g then game.h() elseif game.i then else game.j() end",
    "repeat game.k() until game.l", "while game.m do game.n() end", "do game.o() end", "local t = {x = game.p}",
  ];
  assert.equal(linesOf("data.lua", parts.join("\n")).length, 16);
});

const BLOCKS = [["if x then", "end"], ["while x do", "end"], ["for i = 1, 2 do", "end"], ["for k in f() do", "end"], ["do", "end"], ["repeat", "until x"]];

test("ends the scope of a local with its block", () => {
  for (const [open, close] of BLOCKS) {
    assert.equal(linesOf("data.lua", `${open} local game = 1 ${close}\ngame.print()`).length, 1, open);
  }
});

test("takes a value from a branch or a loop as one of several, but not from do or repeat", () => {
  for (const [open, close] of BLOCKS) {
    const source = `local run\nfunction M.install(deps)\n  ${open} run = deps.run ${close}\nend`;
    assert.equal(linesOf("scripts/a.lua", source).length, open === "do" || open === "repeat" ? 1 : 0, open);
  }
});

test("reports a copy that is the only value of a local of the same block", () => {
  assert.equal(linesOf("scripts/a.lua", "function M.install(deps)\n  if x then\n    local run\n    run = deps.run\n  end\nend").length, 1);
});
