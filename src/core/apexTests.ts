/** A test method in an Apex class, with the zero-based line its name is on. */
export type ApexTestMethod = { name: string; line: number };

/** An Apex test class and its test methods. */
export type ApexTestClass = { name: string; line: number; methods: ApexTestMethod[] };

/**
 * Blanks out comments and string literals, keeping every other character and line break in place,
 * so names found in the result are at the same offsets as in the source.
 */
export function blankCommentsAndStrings(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'/g, (match) => match.replace(/[^\n]/g, ' '));
}

function lineAt(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * The test class in an Apex source file and its test methods: those annotated `@IsTest` and the
 * older `testMethod` ones. Undefined when the file's top-level class isn't a test class. Apex is
 * case-insensitive, and so is this.
 */
export function findTestClass(source: string): ApexTestClass | undefined {
  const text = blankCommentsAndStrings(source);
  const classMatch = /\bclass\s+(\w+)/i.exec(text);
  if (!classMatch) return undefined;
  if (!/@istest\b/i.test(text.slice(0, classMatch.index))) return undefined;
  const methods: ApexTestMethod[] = [];
  const seen = new Set<number>();
  // An @IsTest annotation (with or without parameters), then modifiers and a return type, then the method name.
  // Neither can reach past a `{`, so a class annotation never matches.
  const patterns = [
    /@istest\b(?:\s*\([^)]*\))?(?:\s*@\w+(?:\s*\([^)]*\))?)*[\s\w<>,.[\]]*?\b(\w+)\s*\(/gi,
    /\btestmethod\b[\s\w<>,.[\]]*?\b(\w+)\s*\(/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const name = match[1];
      const offset = match.index + match[0].lastIndexOf(name);
      if (seen.has(offset)) continue;
      seen.add(offset);
      methods.push({ name, line: lineAt(text, offset) });
    }
  }
  methods.sort((a, b) => a.line - b.line);
  return { name: classMatch[1], line: lineAt(text, classMatch.index), methods };
}
