// Describes the ported modules for the Lua type check: `node tooling/lua-types.ts`.
// For each module it writes a Lua file to dist/lua-types/, with the types of its exports and without code.
// It stops at a type that it cannot translate, because Lua code could then use the module wrongly without a finding.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listGenerated } from "./build-mod.ts";

const ROOT = path.join(import.meta.dirname, "..");

// In Lua, the plain name of these also stands for a list such as {1, 2}, and only `<name>.struct` promises the fields.
// So Lua code can pass both, and gets a table with fields.
const TABLES_OR_LISTS = new Set(["BoundingBox", "ChunkPosition", "MapPosition", "TilePosition"]);

const KEYWORDS = new Map([
  [ts.SyntaxKind.StringKeyword, "string"],
  [ts.SyntaxKind.NumberKeyword, "number"],
  [ts.SyntaxKind.BooleanKeyword, "boolean"],
  [ts.SyntaxKind.UndefinedKeyword, "nil"],
]);

function refuse(node: ts.Node, message: string): never {
  const file = node.getSourceFile();
  const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  throw new Error(`src/${file.fileName}:${line}: ${message}: ${node.getText().split("\n")[0]}`);
}

/** `fromLua` is true for a value that Lua code passes, and false for one that it gets. */
function describeType(type: ts.TypeNode, fromLua: boolean): string {
  const keyword = KEYWORDS.get(type.kind);
  if (keyword !== undefined) return keyword;
  if (ts.isParenthesizedTypeNode(type)) return describeType(type.type, fromLua);
  if (ts.isArrayTypeNode(type)) return `${describeType(type.elementType, fromLua)}[]`;
  if (ts.isUnionTypeNode(type)) return `(${type.types.map((part) => describeType(part, fromLua)).join("|")})`;
  if (ts.isLiteralTypeNode(type)) return type.getText();
  if (ts.isFunctionTypeNode(type)) return describeSignature(type, fromLua);
  if (ts.isTypeLiteralNode(type)) return `{${describeFields(type.members, fromLua).join(", ")}}`;
  // EmmyLua reports a name that it does not know in the written file.
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments) {
    const name = type.typeName.text;
    return TABLES_OR_LISTS.has(name) && !fromLua ? `${name}.struct` : name;
  }
  return refuse(type, "Lua code cannot use this type yet, see tooling/lua-types.ts");
}

function describeFields(members: ts.NodeArray<ts.TypeElement>, fromLua: boolean, separator = ":"): string[] {
  return members.map((member) => {
    if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) || !member.type)
      return refuse(member, "only fields with a name and a type can reach Lua code");
    return `${member.name.text}${member.questionToken ? "?" : ""}${separator} ${describeType(member.type, fromLua)}`;
  });
}

interface Parameter {
  name: string;
  optional: boolean;
  type: string;
}

function describeParameters(node: ts.SignatureDeclaration, fromLua: boolean): Parameter[] {
  if (node.typeParameters) refuse(node, "Lua code cannot use a type parameter");
  return node.parameters
    .filter(({ name, type }) => name.getText() !== "this" || type?.kind !== ts.SyntaxKind.VoidKeyword)
    .map((parameter) => {
      const { name, type, dotDotDotToken, questionToken, initializer } = parameter;
      if (!ts.isIdentifier(name) || !type || dotDotDotToken)
        return refuse(parameter, "give the parameter a name and a type");
      return { name: name.text, optional: Boolean(questionToken ?? initializer), type: describeType(type, fromLua) };
    });
}

function describeResults(node: ts.SignatureDeclaration, fromLua: boolean): string[] {
  const { type } = node;
  if (!type) return refuse(node, "write the type of the result");
  if (type.kind === ts.SyntaxKind.VoidKeyword) return [];
  const [several] =
    ts.isTypeReferenceNode(type) && type.typeName.getText() === "LuaMultiReturn" ? (type.typeArguments ?? []) : [];
  if (!several || !ts.isTupleTypeNode(several)) return [describeType(type, fromLua)];
  return several.elements.map((element) =>
    describeType(ts.isNamedTupleMember(element) ? element.type : element, fromLua),
  );
}

/** Lua code gets the parameters of a function that it passes, and passes those of a function that it gets. */
function describeSignature(node: ts.SignatureDeclaration, fromLua: boolean): string {
  const parameters = describeParameters(node, !fromLua).map(
    ({ name, optional, type }) => `${name}${optional ? "?" : ""}: ${type}`,
  );
  const results = describeResults(node, fromLua);
  return `fun(${parameters.join(", ")})${results.length > 0 ? `: ${results.join(", ")}` : ""}`;
}

/** `signatures` are the overloads of the function, or only the function itself. */
function describeFunction(name: string, signatures: ts.FunctionDeclaration[]): string {
  const last = signatures.at(-1)!;
  const parameters = describeParameters(last, true);
  return [
    ...signatures.slice(0, -1).map((signature) => `---@overload ${describeSignature(signature, false)}`),
    ...parameters.map(({ name: parameter, optional, type }) => `---@param ${parameter}${optional ? "?" : ""} ${type}`),
    ...describeResults(last, false).map((type) => `---@return ${type}`),
    `function M.${name}(${parameters.map(({ name: parameter }) => parameter).join(", ")}) end`,
  ].join("\n");
}

const has = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);

/**
 * Returns the description of a module as Lua code. The file is relative to src/.
 * An interface becomes a class, which Lua code must name. A type with fields accepts every table with the same fields.
 */
export function describeForLua(file: string, code: string): string {
  const parts: string[] = [];
  const functions = new Map<string, ts.FunctionDeclaration[]>();
  for (const node of ts.createSourceFile(file, code, ts.ScriptTarget.ESNext, true).statements) {
    if (ts.isExportAssignment(node) || ts.isExportDeclaration(node))
      refuse(node, "export each function and type where it is declared");
    if (!has(node, ts.SyntaxKind.ExportKeyword)) continue;
    if (has(node, ts.SyntaxKind.DefaultKeyword)) refuse(node, "export it with its name, without default");

    if (ts.isFunctionDeclaration(node) && node.name) {
      functions.set(node.name.text, [...(functions.get(node.name.text) ?? []), node]);
    } else if (ts.isInterfaceDeclaration(node) && !node.heritageClauses && !node.typeParameters) {
      const fields = describeFields(node.members, false, "").map((field) => `---@field ${field}`);
      parts.push([`---@class (exact) ${node.name.text}`, ...fields].join("\n"));
    } else if (ts.isTypeAliasDeclaration(node) && !node.typeParameters) {
      parts.push(`---@alias ${node.name.text} ${describeType(node.type, false)}`);
    } else {
      refuse(node, "Lua code cannot use this export yet, see tooling/lua-types.ts");
    }
  }
  for (const [name, declarations] of functions) {
    // Callers see only the overloads, not the function that implements them.
    const overloads = declarations.filter((declaration) => !declaration.body);
    parts.push(describeFunction(name, overloads.length > 0 ? overloads : declarations));
  }
  const head = `-- Generated from src/${file}. Do not edit.\n---@diagnostic disable: unused, missing-return\nlocal M = {}`;
  return `${[head, ...parts, "return M"].join("\n\n")}\n`;
}

export function writeLuaTypes(source = path.join(ROOT, "src"), output = path.join(ROOT, "dist/lua-types")): void {
  fs.rmSync(output, { recursive: true, force: true });
  for (const file of listModules(source)) {
    const target = path.join(output, file.replace(/\.ts$/, ".lua"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, describeForLua(file, fs.readFileSync(path.join(source, file), "utf8")));
  }
}

/** All modules that Lua code can load. Nothing loads a file with tests. */
const listModules = (source: string): string[] =>
  listGenerated(source)
    .filter((file) => !file.endsWith("_test.lua"))
    .map((file) => file.replace(/\.lua$/, ".ts"));

if (import.meta.main ?? process.argv[1] === import.meta.filename) writeLuaTypes();
