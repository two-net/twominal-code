/** What came of trying one extension. */
export interface Trial {
  id: string;
  /** Why the app does not run it. */
  off?: string;
  activated: boolean;
  /** How long its activation took, in milliseconds. */
  time: number;
  /** Why it was not activated. */
  failure?: string;
  /** The extension host ended. */
  stopped?: boolean;
  /** What went wrong, from the log. */
  errors: string[];
  /** What it wants of the API that is not stable yet. Installed extensions do not get it. */
  proposals: string[];
  /** The commands in its manifest, and those that nothing would run. */
  commands: number;
  withoutProgram: string[];
  /** What was tried with it, once it was active. */
  tried: { files: number; views: number };
  /** What the user would see. */
  notices: string[];
}
