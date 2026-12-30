// Translates the coverage of the generated Lua code to the lines of the TypeScript code in src/scripts/.
//
// The game counts Lua lines. A TypeScript line counts for a function when Lua code of this function comes from it, and it is
// covered only when all this Lua code ran. So an arrow function that no test calls stays visible, also when the code around it
// in the same line ran. docs/quality-gates.md explains the rule.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listCode } from "./build-mod.ts";
import { describeFunction, findFunctions, measureFunctions, parse, type MeasuredFunction } from "./functions.ts";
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
}

export interface TypeScriptCoverage {
  functions: FunctionCoverage[];
  /** Records in the lcov format, only with lines inside of functions. */
  lcov: string;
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

/** Returns how often the Lua code at this offset ran, or undefined when Lua has no instruction there. */
function countRuns(
  functions: LuaFunction[],
  offset: number,
  line: number,
  { hits, called }: LuaCoverage,
): number | undefined {
  const around = findInnermost(functions, ({ body }) => body, offset);
  if (!around) return hits.get(line) ?? 0;
  // The game cannot tell apart functions with the same lines, so they count as not called.
  const isClear = functions.filter(({ key }) => key === around.key).length === 1;
  return isClear && called.has(around.key) ? hits.get(line) : 0;
}

/** The parts of a function that run when it is called: its body, and parameters with a default value or a pattern. */
function listCodeRanges({ body, parameters }: ts.FunctionLikeDeclaration): Range[] {
  const withCode = parameters.filter(({ name, initializer }) => initializer ?? !ts.isIdentifier(name));
  return [...(body ? [body] : []), ...withCode].map((node) => ({ start: node.getStart(), end: node.end }));
}

/** Measures one module. `coverage` is undefined when no test loads it. */
export function measureModule(
  file: string,
  code: string,
  generated: { lua: string; map: string },
  coverage: LuaCoverage = { hits: new Map(), called: new Set() },
): TypeScriptCoverage {
  const source = parse(file, code);
  const functions = findFunctions(source).map((found) => ({ found, lines: new Map<number, number>() }));
  const ranges = functions.flatMap((fn) => listCodeRanges(fn.found.node).map((range) => ({ fn, range })));
  const luaFunctions = findLuaFunctions(generated.lua);
  const luaLines = generated.lua.split("\n");
  const luaStarts = [0];
  for (const text of luaLines) luaStarts.push(luaStarts.at(-1)! + text.length + 1);
  const all = new Map<number, number>();

  for (const { luaLine, luaColumn, line, column } of readSegments(generated.lua, generated.map)) {
    const offset = luaStarts[luaLine - 1]! + luaColumn;
    // The names of a function and of its parameters are no code.
    if (luaFunctions.some(({ start, body }) => start < offset && offset < body.start)) continue;
    const position = source.getPositionOfLineAndCharacter(line - 1, column);
    const owner = findInnermost(ranges, ({ range }) => range, position)?.fn;
    const runs = owner && countRuns(luaFunctions, offset, luaLine, coverage);
    if (runs === undefined) continue;
    for (const lines of [owner!.lines, all]) lines.set(line, Math.min(runs, lines.get(line) ?? Infinity));
  }

  const rows = [...all].toSorted(([a], [b]) => a - b).map(([line, hits]) => `DA:${line},${hits}\n`);
  return {
    functions: functions.map(({ found, lines }) => ({
      ...describeFunction(file, found),
      lines: lines.size,
      hit: [...lines.values()].filter((hits) => hits > 0).length,
    })),
    lcov: rows.length > 0 ? `SF:${file}\n${rows.join("")}end_of_record\n` : "",
  };
}

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), "utf8");

const listModules = (root: string): string[] => listCode(path.join(root, "src/scripts"));

/** Returns all functions in src/scripts/ without their coverage. */
export const measureCode = (root: string): MeasuredFunction[] =>
  listModules(root).flatMap((name) => measureFunctions(`src/scripts/${name}`, read(root, `src/scripts/${name}`)));

/** Measures all modules in src/scripts/. `lcov` is the coverage of the built mod in the folder `built`. */
export function measureTypeScript(root: string, built: string, lcov: string): TypeScriptCoverage {
  const coverage = parseLuaCoverage(lcov);
  const modules = listModules(root).map((name) => {
    const lua = `scripts/${name.replace(/\.ts$/, ".lua")}`;
    return measureModule(
      `src/scripts/${name}`,
      read(root, `src/scripts/${name}`),
      { lua: read(root, path.join(built, lua)), map: read(root, path.join(built, `${lua}.map`)) },
      coverage.get(`squirrel_madness/${lua}`),
    );
  });
  return {
    functions: modules.flatMap(({ functions }) => functions),
    lcov: modules.map((module) => module.lcov).join(""),
  };
}
