// Translates the coverage of the generated Lua code to the lines of the TypeScript code in src/scripts/.
//
// The game counts Lua lines. A TypeScript line counts for a function when Lua code of this function comes from it, and it is
// covered only when all this Lua code ran. So an arrow function that no test calls stays visible, also when the code around it
// in the same line ran. docs/quality-gates.md explains the rule.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listCode } from "./build-mod.ts";
import { describeFunction, findFunctions, parse, type MeasuredFunction } from "./functions.ts";
import { findLuaFunctions, type LuaFunction } from "./lua-functions.ts";
import { readSegments } from "./source-map.ts";

/** What the tests ran in one Lua file. squirrel_madness/tests/coverage.lua records it. */
export interface LuaCoverage {
  /** For all lines with code of the functions that ran. */
  hits: Map<number, number>;
  /** The functions that ran, as `<first line>-<last line>`. */
  called: Set<string>;
}

export interface FunctionCoverage extends MeasuredFunction {
  /** How many lines count, and how many of them are covered. */
  lines: number;
  hit: number;
  /** The function ran, or another one in the same line of the generated Lua code. The game cannot tell them apart. */
  shared: boolean;
}

/** A TypeScript module with the Lua code that TypeScriptToLua generated from it. */
export interface Module {
  /** Relative to the root of the repository. */
  file: string;
  code: string;
  lua: string;
  map: string;
}

export interface ModuleCoverage {
  functions: FunctionCoverage[];
  /** A record in the lcov format, only with lines inside of functions. Empty without such lines. */
  lcov: string;
}

/** What the CRAP check needs of all modules. */
export interface TypeScriptCoverage {
  /** The hash of each file, to notice when the code is newer than the coverage. */
  hashes: Record<string, string>;
  /** The files with functions of which no test ran one. */
  unused: string[];
  functions: FunctionCoverage[];
}

export function parseLuaCoverage(lcov: string): Map<string, LuaCoverage> {
  const files = new Map<string, LuaCoverage>();
  let current: LuaCoverage = { hits: new Map(), called: new Set() };
  for (const row of lcov.split("\n")) {
    const [, kind, value = ""] = /^(SF|DA|FNDA):(.*)$/.exec(row) ?? [];
    const [first = "", second = ""] = value.split(",");
    if (kind === "SF") {
      current = { hits: new Map(), called: new Set() };
      files.set(value, current);
    } else if (kind === "DA") {
      current.hits.set(Number(first), Number(second));
    } else if (kind === "FNDA") {
      current.called.add(second);
    }
  }
  return files;
}

interface Range {
  start: number;
  end: number;
}

function findInnermost<T>(items: T[], rangeOf: (item: T) => Range, position: number): T | undefined {
  const size = (item: T) => rangeOf(item).end - rangeOf(item).start;
  return items
    .filter((item) => rangeOf(item).start <= position && position < rangeOf(item).end)
    .reduce<T | undefined>((best, item) => (best && size(best) <= size(item) ? best : item), undefined);
}

/** `runs` says how often the Lua code at this offset ran. It is undefined when Lua has no instruction there. */
function countRuns(
  functions: LuaFunction[],
  offset: number,
  line: number,
  { hits, called }: LuaCoverage,
): { runs: number | undefined; shared: boolean } {
  const around = findInnermost(functions, ({ body }) => body, offset);
  if (!around) return { runs: hits.get(line) ?? 0, shared: false };
  if (!called.has(around.key)) return { runs: 0, shared: false };
  // The game cannot tell apart functions with the same lines, so they count as not called.
  const shared = functions.filter(({ key }) => key === around.key).length > 1;
  return { runs: shared ? 0 : hits.get(line), shared };
}

/** The parts of a function that run when it is called: its body, and parameters with a default value or a pattern. */
function listCodeRanges({ body, parameters }: ts.FunctionLikeDeclaration): Range[] {
  const withCode = parameters.filter(({ name, initializer }) => initializer ?? !ts.isIdentifier(name));
  return [...(body ? [body] : []), ...withCode].map((node) => ({ start: node.getStart(), end: node.end }));
}

/** Measures one module. `coverage` is undefined when no test loads it. */
export function measureModule(
  { file, code, lua, map }: Module,
  coverage: LuaCoverage = { hits: new Map(), called: new Set() },
): ModuleCoverage {
  const source = parse(file, code);
  const functions = findFunctions(source).map((found) => ({
    found,
    lines: new Map<number, number>(),
    shared: false,
  }));
  const ranges = functions.flatMap((fn) => listCodeRanges(fn.found.node).map((range) => ({ fn, range })));
  const luaFunctions = findLuaFunctions(lua);
  const luaStarts = [0];
  for (const text of lua.split("\n")) luaStarts.push(luaStarts.at(-1)! + text.length + 1);
  const all = new Map<number, number>();

  for (const { luaLine, luaColumn, line, column } of readSegments(lua, map)) {
    const offset = luaStarts[luaLine - 1]! + luaColumn;
    // The names of a function and of its parameters are no code.
    if (luaFunctions.some(({ start, body }) => start < offset && offset < body.start)) continue;
    const position = source.getPositionOfLineAndCharacter(line - 1, column);
    const owner = findInnermost(ranges, ({ range }) => range, position)?.fn;
    if (!owner) continue;
    const { runs, shared } = countRuns(luaFunctions, offset, luaLine, coverage);
    if (shared) owner.shared = true;
    if (runs === undefined) continue;
    for (const lines of [owner.lines, all]) lines.set(line, Math.min(runs, lines.get(line) ?? Infinity));
  }

  const rows = [...all].toSorted(([a], [b]) => a - b).map(([line, hits]) => `DA:${line},${hits}\n`);
  return {
    functions: functions.map(({ found, lines, shared }) => ({
      ...describeFunction(file, found),
      lines: lines.size,
      hit: [...lines.values()].filter((hits) => hits > 0).length,
      shared,
    })),
    lcov: rows.length > 0 ? `SF:${file}\n${rows.join("")}end_of_record\n` : "",
  };
}

const listModules = (root: string): string[] => listCode(path.join(root, "src/scripts"));

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** Reads all modules in src/scripts/, and their Lua code from the built mod in the folder `built`. */
export const readModules = (root: string, built: string): Module[] =>
  listModules(root).map((name) => {
    const file = `src/scripts/${name}`;
    const lua = path.join(built, "scripts", name.replace(/\.ts$/, ".lua"));
    return { file, code: read(root, file), lua: read(root, lua), map: read(root, `${lua}.map`) };
  });

const hash = (code: string): string => createHash("sha256").update(code).digest("hex");

/** Returns the hash of each file in src/scripts/. */
export const hashCode = (root: string): Record<string, string> =>
  Object.fromEntries(listModules(root).map((name) => [`src/scripts/${name}`, hash(read(root, `src/scripts/${name}`))]));

/** `lcov` is the coverage of the generated Lua code. Returns that of the modules, also as records in the same format. */
export function measureModules(modules: Module[], lcov: string): { coverage: TypeScriptCoverage; lcov: string } {
  const files = parseLuaCoverage(lcov);
  const measured = modules.map((module) => {
    const lua = module.file.replace(/^src\/(.*)\.ts$/, "squirrel_madness/$1.lua");
    return { file: module.file, ran: files.has(lua), ...measureModule(module, files.get(lua)) };
  });
  return {
    coverage: {
      hashes: Object.fromEntries(modules.map(({ file, code }) => [file, hash(code)])),
      unused: measured.filter(({ ran, functions }) => !ran && functions.length > 0).map(({ file }) => file),
      functions: measured.flatMap(({ functions }) => functions),
    },
    lcov: measured.map((module) => module.lcov).join(""),
  };
}
