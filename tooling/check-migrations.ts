// Finds migrations that load a module which does not exist, or use a function which the module does not have.
// No runtime test can run a migration, so an error there would only appear when a player loads an old save.
// It reads the Lua code of the built mod.
// A function that the migration calls through a module must surely exist. When the check cannot see that, it is a problem too.
//
// It does not notice these mistakes:
// - A call of something that is not directly in a module: the result of a call, a value from a loop or a parameter,
//   and a field of a table without functions that the migration passes on or stores.
// - A module that uses a local or a field before it gets its value, or that returns earlier than in its last line.
// - A module whose table changes through something else than a variable of its file, for example through a parameter,
//   or through a variable that still holds the table while the field already has a new one. Metatables count as this too.
// - Wrong arguments, and errors inside the functions.
import fs from "node:fs";
import path from "node:path";
import luaparse, { type Expression, type Identifier, type Node } from "luaparse";

/** A Lua file, with the declaration that each name in it means. */
interface Code {
  mod: Mod;
  /** Relative to the mod. */
  file: string;
  body: Node[];
  declarations: Map<Node, Declaration>;
}

interface Mod {
  folder: string;
  codes: Map<string, Code>;
}

/** A field whose name the code does not show has a node as its key. */
type Key = string | number | Node;

type Fields = Map<Key, () => Value>;

/** A local variable or a parameter. */
interface Declaration {
  value?: Node | undefined;
  /** It gets another value later. */
  changes: boolean;
  /** What the file writes into the table after its creation, in the order of the code. */
  writes: { path: Key[]; value: () => Value }[];
}

/** What the check knows about an expression. */
type Value =
  /** `data` is a number, a text, or another value without functions. */
  | { kind: "function" | "nil" | "data" }
  /** The check cannot see whether it exists. */
  | { kind: "unknown" }
  /** `name` is empty for the table of a whole module. */
  | { kind: "table"; file: string; name: string; fields: Fields }
  /** A migration must not use this. */
  | { kind: "problem"; file: string; text: string }
  /** It exists in a module, but the check does not know what it is. */
  | { kind: "unclear"; file: string; name: string }
  /** Nothing of a module, for example a function of the game. */
  | { kind: "other" };

type Table = Extract<Value, { kind: "table" }>;

const UNKNOWN: Value = { kind: "unknown" };
const OTHER: Value = { kind: "other" };

/** With these globals, a migration could reach any code. */
const DYNAMIC = new Set(["load", "package", "_G", "_ENV"]);

/** The parts of a node that contain names of something new or of a field, not the use of a variable. */
const NAMES: Partial<Record<Node["type"], string>> = {
  ForGenericStatement: "variables",
  ForNumericStatement: "variable",
  FunctionDeclaration: "parameters",
  MemberExpression: "identifier",
  TableKeyString: "key",
};

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value;

const children = (node: Node): Node[] =>
  Object.entries(node)
    .filter(([key]) => key !== NAMES[node.type])
    .flatMap(([, value]: [string, unknown]) => value)
    .filter(isNode);

/** Finds the declaration of each name. The parser reports scopes and declarations in the order of the code. */
function parse(source: string): Pick<Code, "body" | "declarations"> {
  const scopes: Map<string, Declaration>[] = [];
  const declarations: Code["declarations"] = new Map();
  const link = (identifier: Identifier): Declaration | undefined => {
    const found = scopes.findLast((scope) => scope.has(identifier.name))?.get(identifier.name);
    if (found) declarations.set(identifier, found);
    return found;
  };
  // The type says that this gets a node, but it gets the name.
  const declare = (name: unknown) => {
    scopes.at(-1)?.set(String(name), { changes: false, writes: [] });
  };
  const { body } = luaparse.parse(source, {
    luaVersion: "5.2",
    locations: true,
    scope: true,
    encodingMode: "pseudo-latin1",
    onCreateScope: () => scopes.push(new Map()),
    onDestroyScope: () => scopes.pop(),
    onLocalDeclaration: declare,
    onCreateNode: (node) => {
      if (node.type === "Identifier") link(node);
      if (node.type === "LocalStatement") {
        for (const [index, variable] of node.variables.entries()) {
          const declaration = link(variable);
          if (declaration) declaration.value = node.init[index];
        }
      }
      if (node.type === "FunctionDeclaration" && node.isLocal && node.identifier?.type === "Identifier") {
        const declaration = link(node.identifier);
        if (declaration) declaration.value = node;
      }
    },
  });
  return { body, declarations };
}

/** The name in `a.name` and `a["name"]`. */
function fieldName(node: Node): string | undefined {
  if (node.type === "MemberExpression") return node.identifier.name;
  return node.type === "IndexExpression" && node.index.type === "StringLiteral" ? node.index.value : undefined;
}

/** Finds the variable that contains the table of `a.b.c`, also when `a` is only another name for it, and the path in this table. */
function findPlace(code: Code, node: Node): { declaration: Declaration; path: Key[]; changes: boolean } | undefined {
  if (node.type === "MemberExpression" || node.type === "IndexExpression") {
    const base = findPlace(code, node.base);
    return base && { ...base, path: [...base.path, fieldName(node) ?? node] };
  }
  const declaration = code.declarations.get(node);
  if (!declaration) return undefined;
  const original = declaration.value && findPlace(code, declaration.value);
  if (original) return { ...original, changes: original.changes || declaration.changes };
  return { declaration, path: [], changes: declaration.changes };
}

/**
 * Stores what the code writes into local variables and into the fields of their tables.
 * `always` is false for code in a function, a condition, or a loop, which possibly does not run.
 */
function collectWrites(code: Code, node: Node, always: boolean): void {
  const write = (target: Node, value: Node | undefined): void => {
    if (target.type === "Identifier") {
      const declaration = code.declarations.get(target);
      if (!declaration) return;
      // For example `local late`, and `function late() end` below it.
      const isFirst = !declaration.value && !declaration.changes;
      if (always && isFirst && value?.type === "FunctionDeclaration") declaration.value = value;
      else declaration.changes = true;
      return;
    }
    const place = findPlace(code, target);
    const isSure = always && !place?.changes;
    // Data under an unknown name stays data, also in a loop.
    const isData = () => evaluate(code, value).kind === "data" && fieldName(target) === undefined;
    place?.declaration.writes.push({
      path: place.path,
      value: () => (isSure || isData() ? evaluate(code, value) : UNKNOWN),
    });
  };

  if (node.type === "AssignmentStatement") {
    for (const [index, target] of node.variables.entries()) write(target, node.init[index]);
  }
  if (node.type === "FunctionDeclaration" && node.identifier && !node.isLocal) write(node.identifier, node);
  for (const child of children(node)) collectWrites(code, child, always && node.type === "DoStatement");
}

function readCode(mod: Mod, file: string): Code {
  const known = mod.codes.get(file);
  if (known) return known;
  // The parser needs one character for each byte.
  const source = fs.readFileSync(path.join(mod.folder, file), "latin1");
  try {
    const code: Code = { mod, file, ...parse(source) };
    for (const statement of code.body) collectWrites(code, statement, true);
    mod.codes.set(file, code);
    return code;
  } catch (error) {
    throw new Error(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/** What `require` returns. */
function loadModule(mod: Mod, name: string): Value {
  const file = `${name.replaceAll(".", "/")}.lua`;
  if (!fs.existsSync(path.join(mod.folder, file))) return { kind: "problem", file, text: `${file} does not exist` };
  const code = readCode(mod, file);
  const last = code.body.at(-1);
  const result = last?.type === "ReturnStatement" ? last.arguments[0] : undefined;
  if (!result) return { kind: "table", file, name: "", fields: new Map() };
  const value = evaluate(code, result);
  return value.kind === "other" || value.kind === "unknown"
    ? { kind: "problem", file, text: `cannot see what ${file} returns` }
    : value;
}

const isGlobal = (code: Code, node: Node, name: string): boolean =>
  node.type === "Identifier" && node.name === name && !code.declarations.has(node);

/** The name of the module, when this is a call of `require` that shows it. */
function requiredModule(code: Code, node: Node): string | undefined {
  if (node.type !== "CallExpression" && node.type !== "StringCallExpression") return undefined;
  const argument = node.type === "CallExpression" ? node.arguments[0] : node.argument;
  return isGlobal(code, node.base, "require") && argument?.type === "StringLiteral" ? argument.value : undefined;
}

const joinNames = (table: string, field: string): string => (table === "" ? field : `${table}.${field}`);

function readField(base: Value, field: string): Value {
  if (base.kind === "problem" || base.kind === "unknown") return base;
  if (base.kind === "unclear") return { ...base, name: joinNames(base.name, field) };
  if (base.kind !== "table") return OTHER;
  const { file, fields } = base;
  const name = joinNames(base.name, field);
  const value = fields.get(field)?.() ?? { kind: "nil" };
  // A write to an unknown name can also replace or remove this field.
  if (value.kind === "unknown" || [...fields.keys()].some((key) => typeof key === "object")) {
    return { kind: "problem", file, text: `cannot see whether ${file} has ${name}` };
  }
  if (value.kind === "nil") return { kind: "problem", file, text: `${file} has no ${name}` };
  if (value.kind === "other" || value.kind === "data") return { kind: "unclear", file, name };
  // A table that the module creates in this field. The table of another module keeps its own name.
  return value.kind === "table" && value.file === file && value.name === "" ? { ...value, name } : value;
}

function readTable(code: Code, node: Extract<Expression, { type: "TableConstructorExpression" }>): Value {
  const fields: Fields = new Map();
  for (const [index, field] of node.fields.entries()) {
    let key: Key = index;
    if (field.type === "TableKeyString") key = field.key.name;
    if (field.type === "TableKey") key = field.key.type === "StringLiteral" ? field.key.value : field.key;
    fields.set(key, () => evaluate(code, field.value));
  }
  return { kind: "table", file: code.file, name: "", fields };
}

/** Returns the table after a write to a field in it, or in one of its inner tables. */
function applyWrite(table: Table, [key, ...rest]: Key[], value: () => Value): Table {
  if (key === undefined) return table;
  const old = table.fields.get(key);
  const readInner = (): Value => {
    // For example `a[name].run = value`.
    if (typeof key === "object") return OTHER;
    const inner = old?.() ?? { kind: "nil" };
    return inner.kind === "table" ? applyWrite(inner, rest, value) : inner;
  };
  return { ...table, fields: new Map([...table.fields, [key, rest.length === 0 ? value : readInner]]) };
}

/** Whether a function can be in this value. */
const canContainFunction = (value: Value): boolean =>
  value.kind === "table"
    ? [...value.fields.values()].some((field) => canContainFunction(field()))
    : value.kind !== "data" && value.kind !== "nil";

/** Whether the check has to follow this value, which comes from another file. */
const mustFollow = (code: Code, value: Value): value is Table =>
  value.kind === "table" && value.file !== code.file && (value.name === "" || canContainFunction(value));

const cannotFollow = ({ file, name }: Table): string =>
  `cannot follow how this uses ${name === "" ? file : `${name} of ${file}`}`;

function readVariable(code: Code, { value: node, changes, writes }: Declaration): Value {
  const value = evaluate(code, node);
  if (changes) {
    return mustFollow(code, value) ? { kind: "problem", file: value.file, text: cannotFollow(value) } : UNKNOWN;
  }
  if (value.kind !== "table") return value;
  return writes.reduce((table, write) => applyWrite(table, write.path, write.value), value);
}

function evaluate(code: Code, node: Node | undefined): Value {
  if (!node) return UNKNOWN;
  const module = requiredModule(code, node);
  if (module !== undefined) return loadModule(code.mod, module);
  const declaration = code.declarations.get(node);
  if (declaration) return readVariable(code, declaration);
  switch (node.type) {
    case "FunctionDeclaration":
      return { kind: "function" };
    case "BinaryExpression":
    case "BooleanLiteral":
    case "NumericLiteral":
    case "StringLiteral":
    case "UnaryExpression":
      return { kind: "data" };
    case "NilLiteral":
      return { kind: "nil" };
    case "TableConstructorExpression":
      return readTable(code, node);
    case "MemberExpression":
    case "IndexExpression": {
      const name = fieldName(node);
      return name === undefined ? OTHER : readField(evaluate(code, node.base), name);
    }
    default:
      return OTHER;
  }
}

type Call = Extract<Expression, { arguments: unknown } | { argument: unknown; base: unknown }>;

const isCall = (node: Node): node is Call =>
  node.type === "CallExpression" || node.type === "StringCallExpression" || node.type === "TableCallExpression";

/** Whether the check still knows what happens to a table of a module that stands directly in the parent. */
function canFollow(node: Node, parent: Node | undefined): boolean {
  if (!parent) return false;
  if (parent.type === "LocalStatement" || parent.type === "CallStatement") return true;
  return "base" in parent && parent.base === node && (isCall(parent) || fieldName(parent) !== undefined);
}

/** Returns what is wrong when the call does not surely reach a function of a module. */
function checkCall(code: Code, base: Node): string | undefined {
  const called = evaluate(code, base);
  if ((called.kind !== "table" && called.kind !== "unclear") || called.file === code.file) return undefined;
  const name = called.name === "" ? called.file : `${called.name} of ${called.file}`;
  return `cannot see that ${name} is a function`;
}

/** Returns what is wrong with this node of a migration, without the nodes inside it. */
function checkNode(code: Code, node: Node, parent: Node | undefined): string | undefined {
  if (node.type === "Identifier" && DYNAMIC.has(node.name) && isGlobal(code, node, node.name)) {
    return `cannot see which code ${node.name} reaches here`;
  }
  if (isGlobal(code, node, "require") && !(parent && requiredModule(code, parent) !== undefined)) {
    return "cannot see which module require loads here";
  }

  const value = evaluate(code, node);
  // Tables of the migration itself are not checked.
  if (value.kind === "problem" && value.file !== code.file) return value.text;
  if (mustFollow(code, value) && !canFollow(node, parent)) return cannotFollow(value);

  return isCall(node) ? checkCall(code, node.base) : undefined;
}

function checkMigration(code: Code): string[] {
  // A problem appears again where the migration uses the same variable again, so keep only the first line of each.
  const lines = new Map<string, number>();
  const visit = (node: Node, parent?: Node): void => {
    const problem = checkNode(code, node, parent);
    const line = node.loc?.start.line ?? 0;
    if (problem !== undefined) lines.set(problem, Math.min(line, lines.get(problem) ?? line));
    for (const child of children(node)) visit(child, node);
  };
  for (const statement of code.body) visit(statement);
  return [...lines].map(([problem, line]) => `${code.file}:${line}: ${problem}`);
}

/** Returns a message for each problem in the migrations of the built mod in this folder. */
export function findMigrationProblems(folder: string): string[] {
  const migrations = path.join(folder, "migrations");
  const files = fs.existsSync(migrations) ? fs.readdirSync(migrations).filter((file) => file.endsWith(".lua")) : [];
  if (files.length === 0) return ["migrations/ contains no Lua file"];

  const mod: Mod = { folder, codes: new Map() };
  return files.toSorted().flatMap((name) => {
    const file = `migrations/${name}`;
    try {
      return checkMigration(readCode(mod, file));
    } catch (error) {
      if (error instanceof RangeError) return [`${file}: cannot follow a value that depends on itself`];
      return [`${file}: ${error instanceof Error ? error.message : String(error)}`];
    }
  });
}
