import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import luaparse from "luaparse";
import ts from "typescript";
import * as tstl from "typescript-to-lua";
import recorder from "../branch-recorder.ts";
import { findUnrecorded, readModules } from "../branches.ts";
import { compile } from "../build-mod.ts";

const FILE = "src/scripts/known.ts";
// Each form that TypeScriptToLua translates in its own way. Conditions that are constants have no outcome to record.
const CODE = `declare function run(this: void, value?: unknown): boolean;
declare function several(this: void): LuaMultiReturn<[number | undefined, number]>;
interface Item { ok?: boolean; name?: string; next?: Item; call?: (this: void) => Item; list: Item[] }
export function statements(a: number, item: Item) {
  if (a > 1) run();
  else if (a > 2) run();
  while (a > 3) run();
  do run(); while (a > 4);
  for (let i = 0; i < a; i++) {
    if (i === 5) continue;
    run();
  }
  for (;;) if (run()) break;
  while (true) if ((run())) break;
  return a > 6 ? 1 : 2;
}
export function types(value: string | number, item: Item) {
  if (typeof value === "string") return value + value;
  const text = typeof value === "number" && value + 1;
  const name = item.name || value + "";
  return [text, name, item.name && item.name + item.name];
}
export function operators(a: boolean, b: boolean | undefined, item: Item) {
  const value = a && b || run();
  const flag = b ?? run();
  const name = item.name ?? "none";
  const [first] = several();
  run(several()[0] ?? 7);
  a && run();
  return [value, flag, name, first !== undefined && first];
}
export function chains(item: Item) {
  item.next?.list[0]?.next;
  return [item.next?.ok, item.call?.(), item.next?.name ?? "none"];
}
export function assignments(a: boolean | undefined, item: Item, list: Item[]) {
  a ??= true;
  a ||= run();
  a &&= run();
  item.ok ??= run();
  item.ok ||= run();
  item.ok &&= run();
  list[0].next!.ok ??= run();
  const used = (a ??= run()), other = (item.ok ||= run()), third = (list[1].next!.ok &&= run());
  if (a ||= run()) run();
  for (; run(); a ??= run());
  a ??= list[0]?.ok;
  return [used, other, third, a];
}
export function chained_names(item: Item | undefined, call?: (this: void) => Item) {
  call?.();
  return item?.ok;
}
export let changed: boolean | undefined;
export const loaded = run() ? 1 : 2;
export function assign_export() {
  changed ??= run();
}
export function uncalled(item: Item) {
  return !(item.ok && item.next as Item)
    ? 1
    : 2;
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "branch-recorder-"));
after(() => fs.rmSync(root, { recursive: true }));
const ROOT = path.join(import.meta.dirname, "../..");
const FILES = {
  "src/tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "esnext",
      strict: true,
      rootDir: ".",
      skipLibCheck: true,
      types: [path.join(ROOT, "node_modules/@typescript-to-lua/language-extensions")],
    },
    tstl: { luaTarget: "5.2", luaLibImport: "require-minimal", noImplicitSelf: true, noHeader: true },
  }),
  "src/prototypes/data.ts": "export const run = (a: boolean) => (a ? 1 : 2);\n",
  [FILE]: CODE,
};
for (const [file, content] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}
const RECORDED = path.join(root, "recorded");
const folders = { source: path.join(root, "src"), mod: "" };
assert.equal(compile({ ...folders, output: RECORDED }, false, true), 0);
assert.equal(compile({ ...folders, output: path.join(root, "plain") }), 0);
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const [recorded, plain] = [read("recorded/scripts/known.lua"), read("plain/scripts/known.lua")];

const modules = readModules(root);
const known = modules.find(({ file }) => file === FILE)!.conditions;

type LuaNode = { [key: string]: unknown };
const isNode = (value: unknown): value is LuaNode => typeof value === "object" && value !== null;

/** Replaces each call of the recorder by the value that it gets, and counts them. */
function unwrap(node: unknown, count: { calls: number }): unknown {
  if (Array.isArray(node)) return node.map((child) => unwrap(child, count));
  if (!isNode(node)) return node;
  const { base } = node;
  if (node["type"] === "CallExpression" && isNode(base) && /^__(condition|present)$/.test(String(base["name"]))) {
    count.calls += 1;
    assert.ok(Array.isArray(node["arguments"]) && node["arguments"].length === 3);
    return unwrap(node["arguments"][2], count);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, unwrap(value, count)]));
}

const parse = (code: string) => luaparse.parse(code, { luaVersion: "5.2", comments: false });

/** TypeScriptToLua names a variable of its own after the code of its value, so remove this name. */
const parseWithoutNames = (code: string) => parse(code.replaceAll(/____\w+?_(\d+)\b/g, "____$1"));

const bodyOf = (lua: string, name: string) =>
  new RegExp(`^function ____exports\\.${name}\\(.*?^end\n`, "ms").exec(lua)?.[0] ?? assert.fail(name);

const withoutChainedNames = (lua: string) => lua.replace(bodyOf(lua, "chained_names"), "");
const byKey = (rows: (string | undefined)[][]) => rows.map((row) => row.join(" ")).toSorted();

test("without the calls of the recorder, the Lua code is the same as that of a normal build", () => {
  const count = { calls: 0 };
  const unwrapped = unwrap(parseWithoutNames(withoutChainedNames(recorded)), count);
  assert.deepEqual(unwrapped, unwrap(parseWithoutNames(withoutChainedNames(plain)), { calls: 0 }));
  // `chained_names` has the other two.
  assert.equal(count.calls, known.length - 2);
});

test("an optional chain on a variable reads the recorded value from a variable of its own", () => {
  assert.equal(
    bodyOf(recorded, "chained_names")
      .replaceAll(/____opt_\d+/g, "opt")
      .replaceAll(/#\d+/g, ""),
    `function ____exports.chained_names(item, call)
    local opt = __present("${FILE}+", "${FILE}-", call)
    if opt ~= nil then
        opt()
    end
    local opt = __present("${FILE}+", "${FILE}-", item)
    return (opt and
        opt.ok
    )
end
`,
  );
});

test("a checked type still decides about the Lua code", () => {
  assert.match(recorded, /return value \.\. value/);
  assert.match(recorded, /and item\.name \.\. item\.name/);
});

test("each condition is recorded once, with its own keys", () => {
  assert.deepEqual(findUnrecorded(modules, RECORDED), []);
  const calls = [...recorded.matchAll(/__(condition|present)\(\s*"([^"]*)",\s*"([^"]*)"/g)];
  assert.deepEqual(
    byKey(calls.map(([, name, yes, no]) => [name, yes, no])),
    byKey(known.map(({ second, outcomes }) => [second === "nil" ? "present" : "condition", ...outcomes])),
  );
});

test("a condition outside of src/scripts/ is not recorded, because the data stage runs before the tests", () => {
  assert.doesNotMatch(read("recorded/prototypes/data.lua"), /__condition/);
  assert.deepEqual(
    modules.map(({ file }) => file),
    [FILE],
  );
});

test("a condition for which the compiler writes no code is found", () => {
  const code = CODE.replace("if (a > 1) run();", "if (a > 1) run(); else if (a > 9) run();");
  const file = path.join(root, FILE);
  fs.writeFileSync(file, code);
  const changed = readModules(root);
  fs.writeFileSync(file, CODE);
  assert.deepEqual(findUnrecorded(changed, RECORDED), [`${FILE}:60: item.ok`]);
});

test("an assignment that cannot be recorded, or a missing option, stops the build", () => {
  const source = ts.createSourceFile(path.join(root, FILE), "\na ||= b;", ts.ScriptTarget.ESNext, true);
  // A new version of the compiler could translate the assignment to something that the recorder does not know.
  const visit = (options: tstl.CompilerOptions) => {
    const context = { sourceFile: source, options, superTransformStatements: () => [] };
    const visitor = recorder.visitors?.[ts.SyntaxKind.ExpressionStatement];
    assert.ok(typeof visitor === "function");
    Reflect.apply(visitor, undefined, [source.statements[0], context]);
  };
  assert.throws(() => visit({}), /needs the option rootDir/);
  assert.throws(() => visit({ rootDir: path.join(root, "src") }), {
    message: `${FILE}:2: the branch coverage cannot record this assignment`,
  });
});

/** Records an assignment that the compiler translated to these statements, and returns them as Lua code. */
function recordAs(code: string, ...statements: tstl.Statement[]): string {
  const source = ts.createSourceFile(path.join(root, FILE), code, ts.ScriptTarget.ESNext, true);
  const options = { rootDir: path.join(root, "src") };
  const visitor = recorder.visitors?.[ts.SyntaxKind.ExpressionStatement];
  assert.ok(typeof visitor === "function");
  const context = { sourceFile: source, options, superTransformStatements: () => statements };
  Reflect.apply(visitor, undefined, [source.statements[0], context]);
  const printer = new tstl.LuaPrinter(ts.sys, ts.createProgram([], options), "");
  const lua = statements.map((statement) => printer.printStatement(statement).toString()).join("; ");
  return lua.replaceAll(/\s+/g, " ").replaceAll(/"[^"]*[+-]", /g, "");
}

const a = tstl.createIdentifier("a");
const b = tstl.createIdentifier("b");
const { SyntaxKind } = tstl;
const assign = (value: tstl.Expression) => tstl.createAssignmentStatement(a, value);
const either = () => tstl.createBinaryExpression(a, b, SyntaxKind.OrOperator);
const createIf = (condition: tstl.Expression) => tstl.createIfStatement(condition, tstl.createBlock([]));

test("records the test of an assignment in each form that the compiler writes", () => {
  assert.equal(recordAs("a ||= b;", assign(either())), "a = __condition(a) or b");
  assert.equal(recordAs("a &&= b;", createIf(a)), "if __condition(a) then end");
  const negated = tstl.createUnaryExpression(a, SyntaxKind.NotOperator);
  assert.equal(recordAs("a ||= b;", createIf(negated)), "if not __condition(a) then end");
  const missing = tstl.createBinaryExpression(a, tstl.createNilLiteral(), SyntaxKind.EqualityOperator);
  assert.equal(recordAs("a ??= b;", createIf(missing)), "if __present(a) == nil then end");
});

test("another operator in the test of an assignment is a part of the value", () => {
  const length = tstl.createUnaryExpression(a, SyntaxKind.LengthOperator);
  assert.equal(recordAs("a &&= b;", createIf(length)), "if __condition(#a) then end");
  const equal = tstl.createBinaryExpression(a, b, SyntaxKind.EqualityOperator);
  assert.equal(recordAs("a &&= b;", createIf(equal)), "if __condition(a == b) then end");
});

test("records only the last test, because the code before it belongs to the parts of the assignment", () => {
  assert.equal(
    recordAs("a ||= b;", createIf(b), assign(either()), assign(b)),
    "if b then end; a = __condition(a) or b; a = b",
  );
  assert.equal(recordAs("a &&= b;", assign(either()), createIf(b)), "a = a or b; if __condition(b) then end");
});

test("an assignment without a test in its Lua code stops the build", () => {
  const message = `${FILE}:1: the branch coverage cannot record this assignment`;
  const local = tstl.createVariableDeclarationStatement(a, either());
  for (const statement of [assign(b), local]) assert.throws(() => recordAs("a ||= b;", statement), { message });
});

test("an assignment without a condition stays as it is", () => {
  assert.equal(recordAs("a = b;", assign(either())), "a = a or b");
  assert.equal(recordAs("a += b;", assign(either())), "a = a or b");
});
