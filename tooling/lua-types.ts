// Describes the ported modules for the Lua type check: `node tooling/lua-types.ts`.
// With the folder of the types of Factorio, it also refuses a type of ours with the name of one of them.
// For each module it writes a Lua file to dist/lua-types/, with the types of its exports and the values of its
// constants, but without the code of the functions.
// It stops at a type that it cannot translate, because Lua code could then use the module wrongly without a finding.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listCode, listFiles } from "./build-mod.ts";

const ROOT = path.join(import.meta.dirname, "..");

// In Lua, the plain name of these also stands for a list such as {1, 2}, and only `<name>.struct` promises the fields.
// So Lua code can pass both, and gets a table with fields.
const TABLES_OR_LISTS = new Set(["BoundingBox", "ChunkPosition", "MapPosition", "TilePosition"]);

// Both are a plain table with a type for its keys and one for its values.
const TABLES = new Set(["LuaMap", "Record"]);

const KEYWORDS = new Map([
  [ts.SyntaxKind.StringKeyword, "string"],
  [ts.SyntaxKind.NumberKeyword, "number"],
  [ts.SyntaxKind.BooleanKeyword, "boolean"],
  [ts.SyntaxKind.ObjectKeyword, "table"],
  [ts.SyntaxKind.UndefinedKeyword, "nil"],
]);

function refuse(node: ts.Node, message: string): never {
  const file = node.getSourceFile();
  const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  throw new Error(`src/${file.fileName}:${line}: ${message}: ${node.getText().split("\n")[0]}`);
}

const isPlainName = (type: ts.TypeNode): type is ts.TypeReferenceNode & { typeName: ts.Identifier } =>
  ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments;

/** A type such as `defines.direction`. EmmyLua knows it by the same name, from the types of Factorio. */
const isFromDefines = (type: ts.TypeNode): type is ts.TypeReferenceNode =>
  ts.isTypeReferenceNode(type) &&
  ts.isQualifiedName(type.typeName) &&
  ts.isIdentifier(type.typeName.left) &&
  type.typeName.left.text === "defines" &&
  !type.typeArguments;

/** The file has a `defines` of its own, which is not the one of Factorio. */
const hidesDefines = (file: ts.SourceFile): boolean =>
  file.statements.some((node) => {
    if (ts.isModuleDeclaration(node) || ts.isEnumDeclaration(node)) return node.name.text === "defines";
    if (!ts.isImportDeclaration(node)) return false;
    const bindings = node.importClause?.namedBindings;
    const names = bindings === undefined ? [] : ts.isNamespaceImport(bindings) ? [bindings] : bindings.elements;
    return [node.importClause, ...names].some((named) => named?.name?.text === "defines");
  });

/** EmmyLua knows a type only by the name of its declaration, and reports a name that it does not know in the written file. */
function nameOfType(name: ts.Identifier): string {
  const isRenamed = name
    .getSourceFile()
    .statements.filter(ts.isImportDeclaration)
    .map(({ importClause }) => importClause?.namedBindings)
    .filter((bindings) => bindings !== undefined && ts.isNamedImports(bindings))
    .some(({ elements }) => elements.some((element) => element.propertyName && element.name.text === name.text));
  return isRenamed ? refuse(name, "import the type without another name") : name.text;
}

/** EmmyLua gives the wrong fields for a part of anything but a type with fields. checkParts() finds an imported one. */
function hasFields({ typeName }: { typeName: ts.Identifier }): boolean {
  const alias = typeName
    .getSourceFile()
    .statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === typeName.text);
  const isOther = alias !== undefined && ts.isTypeAliasDeclaration(alias) && !ts.isTypeLiteralNode(alias.type);
  return !isOther && !TABLES_OR_LISTS.has(typeName.text);
}

/** `fromLua` is true for a value that Lua code passes, and false for one that it gets. */
function describeType(type: ts.TypeNode, fromLua: boolean): string {
  const keyword = KEYWORDS.get(type.kind);
  if (keyword !== undefined) return keyword;
  if (ts.isParenthesizedTypeNode(type)) return describeType(type.type, fromLua);
  if (ts.isTypeReferenceNode(type) && type.typeArguments?.length === 2 && TABLES.has(type.typeName.getText()))
    return `table<${type.typeArguments.map((part) => describeType(part, fromLua)).join(", ")}>`;
  // EmmyLua knows Partial too.
  if (ts.isTypeReferenceNode(type) && type.typeName.getText() === "Partial") {
    const [whole] = type.typeArguments ?? [];
    if (whole && isPlainName(whole) && hasFields(whole)) return `Partial<${nameOfType(whole.typeName)}>`;
  }
  if (ts.isArrayTypeNode(type)) return `${describeType(type.elementType, fromLua)}[]`;
  if (ts.isUnionTypeNode(type)) return `(${type.types.map((part) => describeType(part, fromLua)).join("|")})`;
  if (ts.isLiteralTypeNode(type)) return type.getText();
  if (ts.isFunctionTypeNode(type)) return describeSignature(type, fromLua);
  if (ts.isTypeLiteralNode(type)) return `{${describeFields(type.members, fromLua).join(", ")}}`;
  if (isPlainName(type)) {
    const name = nameOfType(type.typeName);
    return TABLES_OR_LISTS.has(name) && !fromLua ? `${name}.struct` : name;
  }
  if (isFromDefines(type) && !hidesDefines(type.getSourceFile())) return type.getText();
  return refuse(type, "Lua code cannot use this type yet, see tooling/lua-types.ts");
}

function describeFields(members: ts.NodeArray<ts.TypeElement>, fromLua: boolean, separator = ":"): string[] {
  return members.map((member) => {
    if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) || !member.type)
      return refuse(member, "only fields with a name and a type can reach Lua code");
    return `${member.name.text}${member.questionToken ? "?" : ""}${separator} ${describeType(member.type, fromLua)}`;
  });
}

function describeParents(node: ts.InterfaceDeclaration): string {
  const names = (node.heritageClauses ?? []).flatMap(({ types }) =>
    types.map((parent) =>
      ts.isIdentifier(parent.expression) && !parent.typeArguments
        ? nameOfType(parent.expression)
        : refuse(parent, "Lua code can use only an interface that extends plain names"),
    ),
  );
  return names.length > 0 ? ` : ${names.join(", ")}` : "";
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
      if (!ts.isIdentifier(name) || !type) return refuse(parameter, "give the parameter a name and a type");
      if (dotDotDotToken) {
        // Lua knows the type of each value, and no name for all of them.
        if (!ts.isArrayTypeNode(type)) return refuse(parameter, "write the type of the values as a list, such as A[]");
        return { name: "...", optional: false, type: describeType(type.elementType, fromLua) };
      }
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

/** The parts of a type, sorted, so that `A | B` equals `B | A`. */
function partsOf(type: ts.TypeNode): string[] {
  return (ts.isUnionTypeNode(type) ? [...type.types] : [type]).map((part) => part.getText()).toSorted();
}

/** After `a is B`, Lua code can use the value of `a` when the result is true. */
function describeProof(signatures: ts.FunctionDeclaration[]): string[] | undefined {
  const last = signatures.at(-1);
  const type = last?.type;
  if (!last || !type || !ts.isTypePredicateNode(type)) return undefined;
  const name = type.parameterName.getText();
  const parameter = last.parameters.find((candidate) => candidate.name.getText() === name);
  const parts = parameter?.type ? partsOf(parameter.type) : [];
  const canBeMissing = parameter?.questionToken !== undefined || parts.includes("undefined");
  const existing = parts.filter((part) => part !== "undefined");
  // `@return_cast` belongs to the whole function, not to one overload. It takes only nil away: with another type, Lua
  // code would lose a more exact one, and the Lua type check would find no mistake after a failed check.
  if (
    signatures.length > 1 ||
    type.assertsModifier ||
    !type.type ||
    !canBeMissing ||
    existing.join("|") !== partsOf(type.type).join("|")
  )
    return refuse(
      type,
      "Lua code can use only `a is B` for a parameter `a: B | undefined`, in a function without overloads",
    );
  // Without `else`, EmmyLua adds nil after a failed check, also when the code knew before that the value exists. Taking
  // `never` away changes nothing.
  return ["---@return boolean", `---@return_cast ${name} -nil else -never`];
}

/** `signatures` are the overloads of the function, or only the function itself. */
function describeFunction(name: string, signatures: ts.FunctionDeclaration[]): string {
  const last = signatures.at(-1)!;
  const parameters = describeParameters(last, true);
  return [
    ...signatures.slice(0, -1).map((signature) => `---@overload ${describeSignature(signature, false)}`),
    ...parameters.map(({ name: parameter, optional, type }) => `---@param ${parameter}${optional ? "?" : ""} ${type}`),
    ...(describeProof(signatures) ?? describeResults(last, false).map((type) => `---@return ${type}`)),
    `function M.${name}(${parameters.map(({ name: parameter }) => parameter).join(", ")}) end`,
  ].join("\n");
}

const isPlainField = (
  property: ts.ObjectLiteralElementLike,
): property is ts.PropertyAssignment & { name: ts.Identifier } =>
  ts.isPropertyAssignment(property) && ts.isIdentifier(property.name);

type Constants = ReadonlyMap<string, ts.VariableDeclaration>;

const CALCULATIONS = new Map<ts.SyntaxKind, (left: number, right: number) => number>([
  [ts.SyntaxKind.PlusToken, (left, right) => left + right],
  [ts.SyntaxKind.MinusToken, (left, right) => left - right],
  [ts.SyntaxKind.AsteriskToken, (left, right) => left * right],
  [ts.SyntaxKind.SlashToken, (left, right) => left / right],
]);

/**
 * Follows the name of a constant, or `a.b` for an object `a`, to the value in the same file.
 * It follows only names that are declared before their use, so it never runs in a circle.
 */
function findValue(value: ts.Expression, constants: Constants): ts.Expression {
  if (ts.isParenthesizedExpression(value)) return findValue(value.expression, constants);
  if (ts.isAsExpression(value) && value.type.getText() === "const") return findValue(value.expression, constants);
  if (ts.isIdentifier(value)) {
    const constant = constants.get(value.text);
    if (constant?.initializer && !constant.type && constant.end <= value.pos)
      return findValue(constant.initializer, constants);
  }
  if (ts.isPropertyAccessExpression(value)) {
    const object = findValue(value.expression, constants);
    const properties = ts.isObjectLiteralExpression(object) ? [...object.properties] : [];
    // A spread or a calculated key can change the field.
    const field = properties.every(isPlainField)
      ? properties.find(({ name }) => name.text === value.name.text)
      : undefined;
    if (field) return findValue(field.initializer, constants);
  }
  return value;
}

function calculate(expression: ts.Expression, constants: Constants): number | undefined {
  const value = findValue(expression, constants);
  if (ts.isNumericLiteral(value)) return Number(value.text);
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken) {
    const operand = calculate(value.operand, constants);
    return operand === undefined ? undefined : -operand;
  }
  if (!ts.isBinaryExpression(value)) return undefined;
  const left = calculate(value.left, constants);
  const right = calculate(value.right, constants);
  if (left === undefined || right === undefined) return undefined;
  return CALCULATIONS.get(value.operatorToken.kind)?.(left, right);
}

/** Writes the value in Lua, so that EmmyLua finds the same type as for a constant in a Lua file. */
function writeValue(expression: ts.Expression, constants: Constants): string {
  const number = calculate(expression, constants);
  if (Number.isFinite(number)) return String(number);

  const value = findValue(expression, constants);
  if (ts.isStringLiteral(value)) return JSON.stringify(value.text);
  if (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword) return value.getText();
  if (ts.isArrayLiteralExpression(value))
    return `{${value.elements.map((element) => writeValue(element, constants)).join(", ")}}`;
  return refuse(value, "write the type of the constant, because lua-types.ts cannot find it from this value");
}

function writeFields(object: ts.ObjectLiteralExpression, constants: Constants): string {
  const fields = object.properties.map((field) =>
    isPlainField(field)
      ? `${field.name.text} = ${writeValue(field.initializer, constants)}`
      : refuse(field, "write the type of the constant, because this is not a field with a plain name and a value"),
  );
  return `{${fields.join(", ")}}`;
}

function describeConstant(module: string, declaration: ts.VariableDeclaration, constants: Constants): string {
  const { name, type, initializer } = declaration;
  if (!ts.isIdentifier(name) || !initializer) return refuse(name, "export each constant with its own name and value");
  if (type) return `---@type ${describeType(type, false)}\nM.${name.text} = nil`;

  const value = findValue(initializer, constants);
  if (!ts.isObjectLiteralExpression(value)) return `M.${name.text} = ${writeValue(value, constants)}`;
  // EmmyLua reports a misspelled field only when the object is a class. So writeValue() refuses an object in another value.
  return `---@class (exact) ${module}.${name.text}\nM.${name.text} = ${writeFields(value, constants)}`;
}

/** The modules of `import * as name from "./file"`, by this name. The value is the name that Lua code requires. */
function listImportedModules(file: string, statements: readonly ts.Statement[]): Map<string, string> {
  const modules = new Map<string, string>();
  for (const { importClause, moduleSpecifier } of statements.filter(ts.isImportDeclaration)) {
    // `import type` reaches no Lua code, so such a module cannot be passed on.
    if (!importClause || importClause.isTypeOnly) continue;
    const bindings = importClause.namedBindings;
    if (!bindings || !ts.isNamespaceImport(bindings) || !ts.isStringLiteral(moduleSpecifier)) continue;
    const { text } = moduleSpecifier;
    const target = text.startsWith(".") ? path.posix.join(path.posix.dirname(file), text).replaceAll("/", ".") : text;
    modules.set(bindings.name.text, target);
  }
  return modules;
}

/**
 * Finds what `export { … }` passes on. This form is only for a function with a name that it cannot have in TypeScript, such
 * as `export { create as new }`, and for a whole module under the name of its import, such as `export { feeder }`.
 */
function listPassedOn(
  node: ts.ExportDeclaration,
  statements: readonly ts.Statement[],
  modules: ReadonlyMap<string, string>,
): { functions: [string, ts.FunctionDeclaration][]; modules: [string, string][] } {
  const advice = "export each function and type where it is declared";
  const { exportClause, moduleSpecifier, isTypeOnly } = node;
  if (moduleSpecifier || isTypeOnly || !exportClause || !ts.isNamedExports(exportClause)) return refuse(node, advice);

  const passedOn: ReturnType<typeof listPassedOn> = { functions: [], modules: [] };
  for (const { name, propertyName, isTypeOnly: isType } of exportClause.elements) {
    const module = propertyName || isType ? undefined : modules.get(name.text);
    if (module !== undefined) {
      passedOn.modules.push([name.text, module]);
      continue;
    }
    const keyword = ts.identifierToKeywordKind(ts.factory.createIdentifier(name.text));
    const isReserved = keyword !== undefined && keyword <= ts.SyntaxKind.LastReservedWord;
    const declaration = statements.find(
      (other) => ts.isFunctionDeclaration(other) && other.name?.text === propertyName?.text,
    );
    if (!isReserved || !declaration || !ts.isFunctionDeclaration(declaration)) return refuse(node, advice);
    passedOn.functions.push([name.text, declaration]);
  }
  return passedOn;
}

const isConstant = (node: ts.Node): node is ts.VariableStatement =>
  ts.isVariableStatement(node) && Boolean(node.declarationList.flags & ts.NodeFlags.Const);

function listConstants(statements: readonly ts.Statement[]): Constants {
  const declarations = statements
    .filter(isConstant)
    .filter((statement) => !has(statement, ts.SyntaxKind.DeclareKeyword))
    .flatMap(({ declarationList }) => [...declarationList.declarations]);
  return new Map(declarations.map((declaration) => [declaration.name.getText(), declaration]));
}

const has = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);

/** The names of the types that the Lua type check knows from Factorio. They are generated for the version that we use. */
export function readFactorioNames(library: string): Set<string> {
  const names = new Set<string>();
  for (const file of listFiles(library).filter((name) => name.endsWith(".lua"))) {
    const code = fs.readFileSync(path.join(library, file), "utf8");
    for (const [, name = ""] of code.matchAll(/^\s*---@(?:class|alias|enum)\s+(?:\([^)]*\)\s*)?([\w.]+)/gm))
      names.add(name);
  }
  // One of the classes, one of the prototypes, and one of the concepts of each stage. Without them, the check would miss names.
  for (const name of ["LuaEntity", "RecipePrototype", "EntitySearchFilters", "TriggerEffect"])
    if (!names.has(name)) throw new Error(`The types of Factorio in ${library} do not contain ${name}`);
  return names;
}

/**
 * Returns the description of a module as Lua code. The file is relative to src/.
 * It refuses an exported type with one of the names of Factorio, because the Lua type check would silently merge the two types. It
 * reports two types of our own with the same name itself.
 * An interface becomes a class, which Lua code must name. A type with fields accepts every table with the same fields.
 */
export function describeForLua(file: string, code: string, factorioNames: ReadonlySet<string> = new Set()): string {
  const parts: string[] = [];
  const functions = new Map<string, ts.FunctionDeclaration[]>();
  const { statements } = ts.createSourceFile(file, code, ts.ScriptTarget.ESNext, true);
  const constants = listConstants(statements);
  const module = file.replace(/\.ts$/, "").replaceAll("/", ".");
  for (const node of statements) {
    if (ts.isExportAssignment(node)) refuse(node, "export each function and type where it is declared");
    if (ts.isExportDeclaration(node)) {
      const passedOn = listPassedOn(node, statements, listImportedModules(file, statements));
      for (const [name, declaration] of passedOn.functions) functions.set(name, [declaration]);
      for (const [name, target] of passedOn.modules) parts.push(`M.${name} = require("${target}")`);
      continue;
    }
    if (!has(node, ts.SyntaxKind.ExportKeyword)) continue;
    if (has(node, ts.SyntaxKind.DefaultKeyword)) refuse(node, "export it with its name, without default");
    if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && factorioNames.has(node.name.text))
      refuse(node, `Factorio has a type ${node.name.text} too, so give this one another name`);
    if (has(node, ts.SyntaxKind.DeclareKeyword))
      refuse(node, "export it without declare, because the build writes no code for it");

    if (ts.isFunctionDeclaration(node) && node.name) {
      functions.set(node.name.text, [...(functions.get(node.name.text) ?? []), node]);
    } else if (ts.isInterfaceDeclaration(node) && !node.typeParameters) {
      const fields = describeFields(node.members, false, "").map((field) => `---@field ${field}`);
      parts.push([`---@class (exact) ${node.name.text}${describeParents(node)}`, ...fields].join("\n"));
    } else if (ts.isTypeAliasDeclaration(node) && !node.typeParameters) {
      parts.push(`---@alias ${node.name.text} ${describeType(node.type, false)}`);
    } else if (isConstant(node)) {
      parts.push(
        ...node.declarationList.declarations.map((declaration) => describeConstant(module, declaration, constants)),
      );
    } else {
      refuse(node, "Lua code cannot use this export yet, see tooling/lua-types.ts");
    }
  }
  for (const [name, declarations] of functions) {
    // Callers see only the overloads, not the function that implements them.
    const overloads = declarations.filter((declaration) => !declaration.body);
    parts.push(describeFunction(name, overloads.length > 0 ? overloads : declarations));
  }
  // A module with functions of an object, such as a view, is a field of another module. There, EmmyLua finds a misspelled
  // name only when the module is a class. The others are none, because it reports a field of a class that a test replaces.
  const isNested = [...constants.values()].some(
    (constant) =>
      constant.type && ts.isFunctionTypeNode(constant.type) && has(constant.parent.parent, ts.SyntaxKind.ExportKeyword),
  );
  const head = `-- Generated from src/${file}. Do not edit.\n---@diagnostic disable: unused, missing-return\n${isNested ? `---@class (exact) ${module}\n` : ""}local M = {}`;
  return `${[head, ...parts, "return M"].join("\n\n")}\n`;
}

function readIfExists(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Like hasFields(), for the types that a module imports from another one. */
function checkParts(modules: ReadonlyMap<string, string>): void {
  const aliases = [...modules.values()].flatMap((content) => [...content.matchAll(/^---@alias (\w+) (?!\{)/gm)]);
  const withoutFields = new Set(aliases.map(([, name]) => name));
  for (const [file, content] of modules) {
    for (const [text, name] of content.matchAll(/\bPartial<(\w+)>/g)) {
      if (withoutFields.has(name))
        throw new Error(`src/${file}: Lua code cannot use a part of a type without fields: ${text}`);
    }
  }
}

/** Another run can do the same at the same time. So each file is complete at each moment, and a refused module changes nothing. */
export function writeLuaTypes(
  source = path.join(ROOT, "src"),
  output = path.join(ROOT, "dist/lua-types"),
  library?: string,
): void {
  const factorioNames = library === undefined ? undefined : readFactorioNames(library);
  const described = new Map(
    listCode(source)
      // Nothing loads a file with tests.
      .filter((file) => !file.endsWith("_test.ts"))
      .map((file) => [file, describeForLua(file, fs.readFileSync(path.join(source, file), "utf8"), factorioNames)]),
  );
  checkParts(described);
  const modules = new Map(
    [...described].map(([file, content]) => [path.join(output, file.replace(/\.ts$/, ".lua")), content]),
  );

  fs.mkdirSync(output, { recursive: true });
  const temporary = fs.mkdtempSync(`${output}.new-`);
  try {
    for (const [target, content] of modules) {
      if (readIfExists(target) === content) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(path.join(temporary, "module"), content);
      fs.renameSync(path.join(temporary, "module"), target);
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(output, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile() && !modules.has(file)) fs.rmSync(file, { force: true });
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) writeLuaTypes(undefined, undefined, process.argv[2]);
