// Says what happened to those who use a screen reader (SRS ACC-3): what else
// one sees only where the focus is not. What streams in is not announced, as
// nobody could listen to it; its end is.

/** So long nothing newer has to come, in ms. What counts up while a search runs is said once. */
const SETTLES_AFTER = 400;

const waiting = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Two places for each kind: what is written into the other one is read also if it is the same as before. */
const places: Partial<Record<"alert" | "status", [HTMLElement, HTMLElement]>> = {};

/** Makes the places that a screen reader watches. They have to be there before something is written into them. */
export function startAnnouncing(): void {
  const box = document.createElement("div");
  box.className = "announcements";
  for (const role of ["alert", "status"] as const) {
    const [one, other] = [document.createElement("div"), document.createElement("div")];
    for (const place of [one, other]) {
      place.setAttribute("role", role);
      place.setAttribute("aria-atomic", "true");
    }
    box.append(one, other);
    places[role] = [one, other];
  }
  document.body.append(box);
}

function say(role: "alert" | "status", text: string): void {
  const pair = places[role];
  if (!pair) return;
  const [last, next] = pair;
  last.textContent = "";
  next.textContent = text;
  places[role] = [next, last];
}

/**
 * Says `text` once there is nothing newer about the same thing. `urgent`: now,
 * and over what is being read, for what waits for the user. `about` names the
 * thing, if its text is not always the same.
 */
export function announce(text: string, { urgent = false, about = text }: { urgent?: boolean; about?: string } = {}): void {
  if (!text) return void waiting.delete(about);
  if (urgent) return say("alert", text);
  // The newest is said last.
  waiting.delete(about);
  waiting.set(about, text);
  clearTimeout(timer);
  timer = setTimeout(() => {
    const said = [...waiting.values()].join("\n");
    waiting.clear();
    if (said) say("status", said);
  }, SETTLES_AFTER);
}
