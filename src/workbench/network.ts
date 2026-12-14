// Whether this computer has a network at all (SRS REL-3), for the places that
// need one to be of use. Nothing is blocked by it: an agent may use a model on
// this computer, and a network does not mean that a server answers.

import { computed, signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { networkOnline } from "../platform/ipc";

/** Milliseconds until it is asked again. At rest it is not (PERF-4). */
const OFFLINE = 5000;
const BUSY = 15_000;

const online = signal(true);
/** Kept up to date only while somebody uses `useNetwork`. */
export const offline = computed(() => !online.value);

/** How many show it now, and how many of these wait for something from the network. */
let shown = 0;
let busy = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let asked = 0;

async function look(): Promise<void> {
  const mine = ++asked;
  // If the system does not say, there is no reason to warn.
  const found = await networkOnline().catch(() => true);
  if (mine !== asked || !shown) return;
  online.value = found;
  plan();
}

function plan(): void {
  clearTimeout(timer);
  const wait = !shown ? undefined : !online.peek() ? OFFLINE : busy ? BUSY : undefined;
  timer = wait === undefined ? undefined : setTimeout(() => void look(), wait);
}

const now = () => void look();
const EVENTS = ["online", "offline", "focus"] as const;

function show(): () => void {
  if (!shown++) for (const event of EVENTS) addEventListener(event, now);
  now();
  return () => {
    if (--shown) return;
    for (const event of EVENTS) removeEventListener(event, now);
    // What was true then may not be when the next one appears.
    online.value = true;
    plan();
  };
}
function work(): () => void {
  busy++;
  plan();
  return () => {
    busy--;
    plan();
  };
}

/**
 * Whether there is no network, for what is on the screen. `waits`: something
 * from the network is awaited. `back` is called when there is one again.
 */
export function useNetwork(waits = false, back?: () => unknown): boolean {
  useEffect(show, []);
  useEffect(() => (waits ? work() : undefined), [waits]);
  const none = offline.value;
  const before = useRef(none);
  useEffect(() => {
    if (before.current && !none) back?.();
    before.current = none;
  }, [none]);
  return none;
}
