// The parts of the Debug Adapter Protocol the workbench uses
// (https://microsoft.github.io/debug-adapter-protocol/specification).

export interface Capabilities {
  supportsConfigurationDoneRequest?: boolean;
  supportsFunctionBreakpoints?: boolean;
  supportsConditionalBreakpoints?: boolean;
  supportsHitConditionalBreakpoints?: boolean;
  supportsEvaluateForHovers?: boolean;
  exceptionBreakpointFilters?: ExceptionBreakpointsFilter[];
  supportsRestartRequest?: boolean;
  supportsTerminateRequest?: boolean;
  supportsLogPoints?: boolean;
  supportsSetVariable?: boolean;
  supportsDelayedStackTraceLoading?: boolean;
  supportsExceptionFilterOptions?: boolean;
  supportTerminateDebuggee?: boolean;
  supportsSingleThreadExecutionRequests?: boolean;
  [key: string]: unknown;
}

export interface ExceptionBreakpointsFilter {
  filter: string;
  label: string;
  description?: string;
  default?: boolean;
  supportsCondition?: boolean;
  conditionDescription?: string;
}

export interface Source {
  name?: string;
  path?: string;
  sourceReference?: number;
  presentationHint?: "normal" | "emphasize" | "deemphasize";
  origin?: string;
}

export interface Thread {
  id: number;
  name: string;
}

export interface StackFrame {
  id: number;
  name: string;
  source?: Source;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  presentationHint?: "normal" | "label" | "subtle";
}

export interface Scope {
  name: string;
  presentationHint?: string;
  variablesReference: number;
  expensive: boolean;
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
  namedVariables?: number;
  indexedVariables?: number;
  presentationHint?: { kind?: string; attributes?: string[]; visibility?: string };
  /** What `when` clauses of extensions can ask for, from their own adapter. */
  __vscodeVariableMenuContext?: string;
}

/** A breakpoint as the adapter reports it. */
export interface Breakpoint {
  id?: number;
  verified: boolean;
  message?: string;
  line?: number;
  column?: number;
  source?: Source;
}

export interface SourceBreakpointArgs {
  line: number;
  column?: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export interface StoppedEventBody {
  reason: string;
  description?: string;
  threadId?: number;
  preserveFocusHint?: boolean;
  text?: string;
  allThreadsStopped?: boolean;
  hitBreakpointIds?: number[];
}

export interface OutputEventBody {
  category?: string;
  output: string;
  group?: "start" | "startCollapsed" | "end";
  variablesReference?: number;
  source?: Source;
  line?: number;
}

export interface EvaluateResponse {
  result: string;
  type?: string;
  variablesReference: number;
}

export interface RunInTerminalArguments {
  kind?: "integrated" | "external";
  title?: string;
  cwd: string;
  args: string[];
  env?: Record<string, string | null>;
  argsCanBeInterpretedByShell?: boolean;
}

export interface StartDebuggingArguments {
  configuration: Record<string, unknown>;
  request: "launch" | "attach";
}
