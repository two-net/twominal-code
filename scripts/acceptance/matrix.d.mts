export interface Requirement {
  id: string;
  text: string;
  priority: "M" | "S" | "C";
  heading: string;
}
export interface Test {
  file: string;
  title: string;
  ids: string[];
  /** It does not run on every system. */
  some: boolean;
  /** The command, if it is a program. */
  run?: string;
}
export interface SourceFile {
  name: string;
  source: string;
}

export const root: string;
export function requirements(srs?: string): Requirement[];
export function testsIn(file: SourceFile): Test[];
export function nativeTestsIn(file: SourceFile): Test[];
export function scenariosOf(script: string): string[];
export function runs(): Record<string, Record<string, string[]>>;
export function tests(): Test[];
export function matrix(): (Requirement & { tests: Test[] })[];
export function unknown(): string[];
