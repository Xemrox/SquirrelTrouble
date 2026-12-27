const test = require("node:test");
const assert = require("node:assert/strict");
const { checkRules, findLateRequires } = require("../../scripts/check-lua-rules.js");

const STORAGE = `
local TABLES = {
  squirrels = keep
}
local NUMBERS = {
  next_squirrel_id = 1
}
local REMOVED = {
  "old_panels"
}
function storage_lib.ensure()
end`;

const linesOf = (file, source) =>
  checkRules({ "scripts/storage.lua": STORAGE, [file]: source }).map(({ line, message }) => `${line} ${message}`);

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
  ["event registered outside runtime.lua", "scripts/a.lua",
    "script.on_nth_tick(60, f)", /^1 Register the event in scripts\/runtime\.lua/,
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
  const findings = findLateRequires({ "scripts/storage.lua": STORAGE, "control.lua": control });
  assert.deepEqual(findings.map(({ file, line }) => `${file}:${line}`), ["control.lua:3"]);
});

test("names the file that it cannot check", () => {
  assert.throws(() => checkRules({ "scripts/storage.lua": STORAGE, "scripts/a.lua": Symbol("no text") }), /Cannot check scripts\/a\.lua/);
});

test("fails without the file that lists the storage keys", () => {
  assert.throws(() => checkRules({ "scripts/a.lua": "" }), /Cannot find scripts\/storage\.lua/);
});

test("reports only the syntax error when storage.lua has one", () => {
  const findings = checkRules({ "scripts/storage.lua": "x = 1 // 2", "scripts/a.lua": "function f() return storage.squirrels end" });
  assert.deepEqual(findings.map(({ file }) => file), ["scripts/storage.lua"]);
});

test("allows game and storage at the top of a migration", () => {
  assert.deepEqual(linesOf("migrations/a.lua", "storage.squirrels = {game.tick}"), []);
});

test("allows require in a function of a prototype file, because all of its code runs while it loads", () => {
  assert.deepEqual(linesOf("prototypes/a.lua", 'local function f()\n  return require("scripts.b")\nend'), []);
});

test("allows events in runtime.lua", () => {
  assert.deepEqual(linesOf("scripts/runtime.lua", "script.on_event(defines.events.on_tick, f)"), []);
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
