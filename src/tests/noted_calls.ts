// Puts functions that only note their calls in place of real ones, so that a test can check what runs, and in which order.
// The caller must call the function through its table, such as `habitat.seed_chunk()` after `import * as habitat`.

export interface NotedCalls {
  /** The name of each called function, with the numbers and booleans that it got. */
  readonly calls: string[];
  /** How often each function was called. */
  readonly counts: Record<string, number>;
  /** Replaces a function of a module or of another table. The replacement returns nothing. */
  replace: (this: void, name: string, table: object, key: string) => void;
  /** Puts the real functions back. */
  restore: (this: void) => void;
}

export function create(): NotedCalls {
  const calls: string[] = [];
  const counts: Record<string, number> = {};
  const restore_functions: ((this: void) => void)[] = [];

  function note(name: string, values: unknown[]): void {
    const plain = values.filter((value) => type(value) === "number" || type(value) === "boolean");
    calls.push([name, ...plain.map((value) => tostring(value))].join(" "));
    counts[name] = (counts[name] ?? 0) + 1;
  }

  return {
    calls,
    counts,
    replace(name, table, key) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- any table of Lua
      const changeable = table as Record<string, unknown>;
      const real = changeable[key];
      assert.equal("function", type(real), name);
      restore_functions.push(() => {
        changeable[key] = real;
      });
      changeable[key] = (...values: unknown[]): void => {
        note(name, values);
      };
    },
    restore() {
      for (const restore_function of restore_functions) restore_function();
    },
  };
}
