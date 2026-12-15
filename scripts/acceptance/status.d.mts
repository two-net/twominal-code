import type { Requirement, Test } from "./matrix.mjs";

/** What a run has found on one system. */
export interface Result {
  version: string;
  commit: string;
  date: string;
  [more: string]: unknown;
}
export type Results = Record<string, Record<string, Result>>;
export interface Criterion {
  name: string;
  /** By system. Nothing is open where it holds. */
  systems: Record<string, { open: string; found?: string }>;
}

export const SYSTEMS: Record<string, string>;
export const STEPS: Record<string, string>;
export const PROFILES: Record<string, string>;
export const ENOUGH: number;
export function version(): string;
export function results(): Results;
export function tried(): Pick<Result, "version" | "commit">;
export function keep(run: string, tried: Pick<Result, "version" | "commit">, found: object, system?: string): void;
export function status(of?: { of?: string; kept?: Results; rows?: (Requirement & { tests: Test[] })[] }): Criterion[];
export function openOf(criteria: readonly Criterion[]): string[];
export function pageNow(text?: string): string;
export function writePage(): void;
