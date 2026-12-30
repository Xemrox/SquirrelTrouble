// The lint rules for the TypeScript code of the mod that oxlint does not have. `.oxlintrc.json` loads this file as the
// plugin `mod` and turns the rules on for `src/`. A rule here cannot see types, so prefer a type error where one is
// possible. docs/typescript.md lists the mistakes, and lint-rules.test.ts tests all rules through oxlint.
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
          "Use the global storage without a declaration here, and add a missing key in src/scripts/storage.ts. A second type hides a key that no game has. While scripts/storage.lua is not ported, port it first.",
      });
    },
  }),
};

export default {
  meta: { name: "mod" },
  rules: {
    "contents-are-a-list": contentsAreAList,
    "no-game-while-loading": noGameWhileLoading,
    "no-late-import": noLateImport,
    "no-ts-nocheck": noTsNocheck,
    "one-storage-type": oneStorageType,
    "spill-names-belts": spillNamesBelts,
  } satisfies Record<string, Rule>,
};
