// The lint rules for the TypeScript code of the mod that oxlint does not have. `.oxlintrc.json` loads this file as the
// plugin `mod` and turns the rules on for `src/`. A rule here cannot see types, so prefer a type error where one is
// possible. docs/typescript.md lists the mistakes, and lint-rules.test.ts tests all rules through oxlint.
import fs from "node:fs";
import path from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

// oxlint does not export these types by name.
type Rule = Exclude<Parameters<RuleTester["run"]>[1], { createOnce: unknown }>;
type Context = Parameters<Rule["create"]>[0];
type Node = Parameters<Context["sourceCode"]["getScope"]>[0];
type Call = Extract<Node, { type: "CallExpression" }>;
type Declarator = Extract<Node, { type: "VariableDeclarator" }>;

/** Removes what changes only the type, or only skips a missing value: `(a as B)!` and `a?.b`. */
function unwrap(node: Node): Node {
  switch (node.type) {
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
    case "TSNonNullExpression":
    case "ParenthesizedExpression":
    case "ChainExpression":
      return unwrap(node.expression);
    default:
      return node;
  }
}

/** The text of `"a"` or of a template without values. */
function textOf(node: Node): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** The last name of `a`, `b.a`, `b["a"]` or `b?.a`. */
function nameOf(wrapped: Node): string | undefined {
  const node = unwrap(wrapped);
  if (node.type === "Identifier") return node.name;
  if (node.type !== "MemberExpression") return undefined;
  if (node.computed) return textOf(node.property);
  return node.property.type === "Identifier" ? node.property.name : undefined;
}

/** The first name of `a.b.c` or `a.b(1)(2)`. */
function rootName(wrapped: Node): string | undefined {
  const node = unwrap(wrapped);
  if (node.type === "MemberExpression") return rootName(node.object);
  if (node.type === "CallExpression") return rootName(node.callee);
  return node.type === "Identifier" ? node.name : undefined;
}

/** The value of an expression. For the name of a `const`, this is the value that the `const` gets. */
function valueOf(context: Context, wrapped: Node): Node {
  const node = unwrap(wrapped);
  if (node.type !== "Identifier") return node;
  const reference = context.sourceCode.getScope(node).references.find(({ identifier }) => identifier === node);
  const definition = reference?.resolved?.defs[0]?.node;
  if (definition?.type !== "VariableDeclarator" || definition.id.type !== "Identifier" || !definition.init) return node;
  return definition.parent.type === "VariableDeclaration" && definition.parent.kind === "const"
    ? unwrap(definition.init)
    : node;
}

/** Whether the declaration only describes a value that exists elsewhere: `declare const a`, also in `declare global`. */
function isAmbient(declarator: Declarator): boolean {
  const declaration = declarator.parent;
  if (declaration.type !== "VariableDeclaration") return false;
  return declaration.declare === true || declaration.parent.type === "TSModuleBlock";
}

const LOOP_METHODS = new Set(["every", "filter", "find", "findIndex", "flatMap", "forEach", "map", "reduce", "some"]);

/** Whether a function runs where it is written, while the file loads, and not later in an event or a test. */
function runsAtOnce(fn: Node): boolean {
  let outer = fn;
  while (outer.parent && unwrap(outer.parent) === fn) outer = outer.parent;
  const call = outer.parent;
  if (call?.type !== "CallExpression") return false;
  if (call.callee === outer) return true;
  // The body of describe() runs while the file loads, unlike the functions of the hooks and tests in it.
  if (rootName(call.callee) === "describe") return true;
  return unwrap(call.callee).type === "MemberExpression" && LOOP_METHODS.has(nameOf(call.callee) ?? "");
}

/** Whether the code runs while the file loads. */
function runsWhileLoading(node: Node): boolean {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (/Function/.test(child.type) && !runsAtOnce(child)) return false;
    // A field of an object gets its value when the object is created.
    if (parent.type === "PropertyDefinition" && !parent.static && parent.value === child) return false;
  }
  return true;
}

const noGameWhileLoading: Rule = {
  create: (context) => ({
    Program() {
      for (const { references } of context.sourceCode.scopeManager.scopes) {
        for (const { identifier, resolved } of references) {
          if (
            !/^(game|rendering|storage)$/.test(identifier.name) ||
            /^TS(TypeQuery|QualifiedName)$/.test(identifier.parent.type)
          )
            continue;
          // A variable of our own can have the same name.
          const isOwn = resolved?.defs.some(({ node }) => node.type !== "VariableDeclarator" || !isAmbient(node));
          if (isOwn === true || !runsWhileLoading(identifier)) continue;
          context.report({
            node: identifier,
            message: `Move this into a function that runs in an event, or in a test into it(), before_each() or another hook. This code runs while the file loads, when ${identifier.name} is not ready.`,
          });
        }
      }
    },
  }),
};

// The rule ban-ts-comment of oxlint misses `/// @ts-nocheck` and `@TS-NoCheck`, which the compiler accepts.
const noTsNocheck: Rule = {
  create: (context) => ({
    Program() {
      for (const comment of context.sourceCode.getAllComments()) {
        if (!/^\/*\s*@ts-nocheck/i.test(comment.value)) continue;
        context.report({
          node: comment,
          message:
            "Remove this comment and fix the type errors. It hides every type error of the file, for example a global of another stage. For a single line, write // @ts-expect-error with the reason.",
        });
      }
    },
  }),
};

const noLateImport: Rule = {
  create: (context) => ({
    ImportExpression(node) {
      context.report({
        node,
        message:
          "Import the module at the top of the file. A module can load only while the mod loads, so this crashes in an event.",
      });
    },
  }),
};

const spillNamesBelts: Rule = {
  create: (context) => ({
    CallExpression(node) {
      const [first] = node.arguments;
      if (nameOf(node.callee) !== "spill_item_stack" || !first) return;
      const options = valueOf(context, first);
      if (options.type !== "ObjectExpression") return;
      const isNamed = options.properties.some(
        (property) =>
          property.type === "SpreadElement" || (nameOf(property.key) ?? textOf(property.key)) === "allow_belts",
      );
      if (isNamed) return;
      context.report({
        node,
        message: "Also pass allow_belts, which is usually false. Without it, items can land on belts.",
      });
    },
  }),
};

/** Whether the call gives the keys of its argument: `pairs(a)`, `Object.keys(a)` or `Object.entries(a)`. */
function readsKeys({ callee }: Call): boolean {
  if (callee.type === "Identifier") return callee.name === "pairs";
  return rootName(callee) === "Object" && /^(keys|entries)$/.test(nameOf(callee) ?? "");
}

const contentsAreAList: Rule = {
  create: (context) => ({
    CallExpression(node) {
      const [first] = node.arguments;
      if (!first || !readsKeys(node)) return;
      const contents = valueOf(context, first);
      if (contents.type !== "CallExpression" || nameOf(contents.callee) !== "get_contents") return;
      context.report({
        node,
        message:
          "Write for (const { name, count } of …) instead. get_contents() returns a list of objects, not counts by item name.",
      });
    },
  }),
};

const STORAGE_FILE = /(^|\/)src\/(scripts\/storage\.ts|types\/storage\.d\.ts)$/;

const oneStorageType: Rule = {
  create: (context) => ({
    VariableDeclarator(node) {
      if (node.id.type !== "Identifier" || node.id.name !== "storage" || !isAmbient(node)) return;
      if (STORAGE_FILE.test(context.filename.replaceAll("\\", "/"))) return;
      context.report({
        node,
        message:
          "Use the global storage without a declaration here, and add a missing key in src/scripts/storage.ts. A second type hides a key that no game has.",
      });
    },
  }),
};

/** The modules that `scripts/util/` holds. They have no common interface, so they are not a package. */
const SINGLE_MODULES = "util";

/**
 * The files that may import the inside of another package. A `from` with a slash at the end means every file in the folder.
 * lint-rules.test.ts fails when our code, in Lua or TypeScript, does this in another place, and when an entry is not
 * needed any more.
 */
export const INNER_IMPORTS: { from: string; to: string; spec: string }[] = [
  // Named by a spec. Only the coverage of the feeders, which needs no regions. So there is no circle between modules.
  { from: "scripts/regions/", to: "scripts/feeders/coverage", spec: "#6" },
  // Named by a spec. The entry point for migrations replaces these.
  { from: "migrations/2026-12-27-one-feeder-entity", to: "scripts/squirrels/target", spec: "#7" },
  { from: "migrations/2026-12-28-belt-rides-follow-lines", to: "scripts/squirrels/belt", spec: "#7" },
  { from: "migrations/2026-12-28-rename-flee-goals", to: "scripts/squirrels/flee", spec: "#7" },
  // Not named by a spec: the Lua code did this before the port, and the first step of a port keeps the structure (rule 3
  // of #2). The second step of the package that is imported removes its entries (rule 5 of #2). Add none here.
  { from: "tests/scene", to: "scripts/regions/math", spec: "#2" },
  { from: "tests/scene", to: "scripts/regions/store", spec: "#2" },
  { from: "tests/runtime_test", to: "scripts/squirrels/stash", spec: "#2" },
  { from: "tests/runtime_test", to: "scripts/squirrels/storage", spec: "#2" },
  { from: "tests/runtime_test", to: "scripts/squirrels/variant", spec: "#2" },
  { from: "tests/surface_data_test", to: "scripts/squirrels/stash", spec: "#2" },
];

/** The module that an import names, as a path from `src/` without ending. Other libraries give undefined. */
function importedModule(source: string, file: string, name: string): string | undefined {
  const text = name.replaceAll("\\", "/");
  if (!/^\.\.?(\/|$)/.test(text)) return /^(scripts|tests)[./]/.test(text) ? text.replaceAll(".", "/") : undefined;
  const target = path.posix.join(source, path.posix.dirname(file), text).replace(/(\/|(\.d)?\.ts|\.js)$/, "");
  if (!target.startsWith(source)) return undefined;
  return fs.existsSync(`${target}/index.ts`) ? `${target.slice(source.length)}/index` : target.slice(source.length);
}

const packageInterface: Rule = {
  create(context) {
    const [, source = "", file = ""] = /^(.*\/src\/)(.*)\.ts$/.exec(context.filename.replaceAll("\\", "/")) ?? [];
    // The tests of a package are in the folder with its name.
    const own = /^(?:scripts|tests)\/([^/]+)\//.exec(file)?.[1];

    function check(node: Node | null): void {
      const name = node && textOf(node);
      const target = name && importedModule(source, file, name);
      if (!name || !target) return;
      const [, folder = "", inner = ""] = /^scripts\/([^/]+)\/(.+)$/.exec(target) ?? [];
      const isInside = inner !== "" && !/^(module|debug)$/.test(inner) && folder !== own && folder !== SINGLE_MODULES;
      const isAllowed = INNER_IMPORTS.some(
        ({ from, to }) => to === target && (from.endsWith("/") ? file.startsWith(from) : file === from),
      );
      const isLuaName = !name.startsWith(".");
      const isPorted = fs.existsSync(`${source}${target}.ts`);
      // A module that is still Lua can be imported as in the Lua code.
      if (isInside && !isAllowed && (isPorted || !isLuaName)) {
        context.report({
          node,
          message: `Import scripts/${folder}/module instead, or scripts/${folder}/debug for a debug function. ${target} belongs to the inside of its package. When something is missing in the module, add it there, also a type that other packages need.`,
        });
      } else if (isLuaName && isPorted) {
        context.report({
          node,
          message: `Import src/${target}.ts by its relative path, and delete the declaration of ${name} in src/types/. The module is TypeScript now, so the compiler can check its real types.`,
        });
      }
    }

    return {
      ImportDeclaration: ({ source: name }) => check(name),
      ExportNamedDeclaration: ({ source: name }) => check(name),
      ExportAllDeclaration: ({ source: name }) => check(name),
      ImportExpression: ({ source: name }) => check(name),
      TSImportType: ({ source: name }) => check(name),
      TSExternalModuleReference: ({ expression }) => check(expression),
    };
  },
};

const noLogicalAssignmentValue: Rule = {
  create: (context) => ({
    AssignmentExpression(node) {
      if (!/^(\?\?|\|\||&&)=$/.test(node.operator)) return;
      // The compiler also reads the value of `(a ??= b);`. The brackets are no node, so only the start shows them.
      if (node.parent.type === "ExpressionStatement" && node.parent.range[0] === node.range[0]) return;
      context.report({
        node,
        message:
          "The compiler runs the left side twice here. Write the assignment as a statement of its own, and read the value after it.",
      });
    },
  }),
};

const EXTEND_ADVICE =
  "Write data.extend<RecipePrototype>([…]) with the type of your prototypes. Without the type, the compiler accepts a misspelled field.";

const extendNamesType: Rule = {
  create: (context) => ({
    MemberExpression(node) {
      if (nameOf(node) !== "extend") return;
      let outer: Node = node;
      while (outer.parent && unwrap(outer.parent) === node) outer = outer.parent;
      const call = outer.parent;
      if (call?.type === "CallExpression" && call.callee === outer && call.typeArguments) return;
      context.report({ node, message: EXTEND_ADVICE });
    },
    // Under another name, no rule sees the call.
    ObjectPattern(node) {
      for (const property of node.properties) {
        if (property.type !== "Property" || (nameOf(property.key) ?? textOf(property.key)) !== "extend") continue;
        context.report({ node: property, message: EXTEND_ADVICE });
      }
    },
  }),
};

export default {
  meta: { name: "mod" },
  rules: {
    "contents-are-a-list": contentsAreAList,
    "extend-names-type": extendNamesType,
    "no-game-while-loading": noGameWhileLoading,
    "no-late-import": noLateImport,
    "no-logical-assignment-value": noLogicalAssignmentValue,
    "no-ts-nocheck": noTsNocheck,
    "one-storage-type": oneStorageType,
    "package-interface": packageInterface,
    "spill-names-belts": spillNamesBelts,
  } satisfies Record<string, Rule>,
};
