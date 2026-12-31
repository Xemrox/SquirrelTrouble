interface JSON {
  /**
   * For a call that names the type of the value: `JSON.parse<{ version: string }>(text)`. Nothing compares the type with the
   * content. Without a type, TypeScript itself gives `any`, which the linter reports.
   */
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the type
  parse<Value>(text: string): Value;
}
