// The texts that PDF.js shows on its own: there are three of them. It marks
// the elements, and here they get their words.

import { language, t } from "../../base/l10n";

function say(element: Element): void {
  const args = JSON.parse(element.getAttribute("data-l10n-args") ?? "{}") as { page?: number; dateObj?: number };
  switch (element.getAttribute("data-l10n-id")) {
    case "pdfjs-page-landmark":
      return element.setAttribute("aria-label", t("Page {0}", args.page ?? 0));
    case "pdfjs-text-annotation-type":
      return element.setAttribute("alt", t("Note"));
    case "pdfjs-annotation-date-time-string":
      return void (args.dateObj !== undefined && (element.textContent = new Date(args.dateObj).toLocaleString(language)));
  }
}

/** Gives all that is marked in an element its words, now and when more comes, until `signal`. */
export function translatePdf(root: Element, signal: AbortSignal): void {
  const all = () => {
    for (const element of root.querySelectorAll("[data-l10n-id]:not([data-said])")) {
      element.setAttribute("data-said", "");
      say(element);
    }
  };
  const observer = new MutationObserver(all);
  observer.observe(root, { childList: true, subtree: true });
  signal.addEventListener("abort", () => observer.disconnect());
  all();
}

/** What PDF.js calls for its texts. `translatePdf` does the work. */
export const pdfTexts = {
  getLanguage: () => language,
  getDirection: () => "ltr",
  get: async () => "",
  translate: async () => undefined,
  translateOnce: async () => undefined,
  destroy: async () => undefined,
  pause: () => undefined,
  resume: () => undefined,
};
