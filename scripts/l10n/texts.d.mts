export interface SourceFile {
  name: string;
  source: string;
}

export interface Text {
  text: string;
  kind: "t" | "tIn" | "plural" | "tParts";
  one?: string;
  context?: string;
  line: number;
}

export interface Problem {
  line: number;
  what: string;
}

export function pageFiles(): SourceFile[];
export function nativeFiles(): SourceFile[];
export function look(file: SourceFile): { texts: Text[]; problems: Problem[]; forgotten: { text: string; line: number }[] };
export function lookNative(file: SourceFile): { texts: Text[]; problems: Problem[] };
export function collect(): Map<string, { text: string; one?: string; plural: boolean; places: string[] }>;
