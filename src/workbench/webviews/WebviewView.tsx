// The place in an editor or a view where an extension's page is shown, with
// a bar to search in it. The page itself is over it (layer.ts).

import { useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { Codicon } from "../ui/labels";
import type { Webview } from "./webview";

export function WebviewView({ webview, name }: { webview: Webview; name: string }) {
  const place = useRef<HTMLDivElement>(null);
  // Before the next thing is drawn: one tab goes and another one comes at once.
  useLayoutEffect(() => {
    const shown = webview.show(place.current!, name);
    return () => shown.dispose();
  }, [webview, name]);
  return (
    <div class="webview-view">
      {webview.searching.value && <FindBar key={webview.token} webview={webview} />}
      <div class="webview-place" ref={place} />
    </div>
  );
}

function FindBar({ webview }: { webview: Webview }) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    return () => webview.find("");
  }, [webview]);
  const find = (backwards: boolean) => webview.find(input.current?.value ?? "", { backwards });
  const close = () => {
    webview.searching.value = false;
    webview.focus();
  };
  const none = !webview.found.value;
  return (
    <div class="webview-find" role="search">
      <input
        ref={input}
        class="input"
        type="text"
        placeholder={t("Find")}
        aria-label={t("Find")}
        aria-invalid={none}
        onInput={(e) => webview.find(e.currentTarget.value, { again: true })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Enter") find(e.shiftKey);
          else close();
        }}
      />
      <span class="webview-find-count" role="status">
        {none ? t("No results") : ""}
      </span>
      <button type="button" class="action-button" title={t("Previous Match (Shift+Enter)")} aria-label={t("Previous Match")} onClick={() => find(true)}>
        <Codicon name="arrow-up" />
      </button>
      <button type="button" class="action-button" title={t("Next Match (Enter)")} aria-label={t("Next Match")} onClick={() => find(false)}>
        <Codicon name="arrow-down" />
      </button>
      <button type="button" class="action-button" title={t("Close (Escape)")} aria-label={t("Close")} onClick={close}>
        <Codicon name="close" />
      </button>
    </div>
  );
}
