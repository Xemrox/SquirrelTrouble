// Tells whether Node started a file directly. Otherwise another file, for example a test, only imports it.

/** The part of `import.meta` that this needs. @types/node says that `main` always exists, but Node 23, 24.0 and 24.1 do not have it. */
interface Meta {
  main?: boolean;
  filename: string;
}

/** Each tool starts only behind `if (isStarted(import.meta))`, and the mutation tests leave this condition out. */
export const isStarted = ({ main, filename }: Meta): boolean => main ?? process.argv[1] === filename;
