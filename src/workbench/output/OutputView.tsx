import { useEffect, useRef } from "preact/hooks";
import { activeOutputChannel, outputChannels } from "./output";
import { Codicon } from "../ui/labels";

export function OutputView() {
  const channel = outputChannels.value.find((c) => c.id === activeOutputChannel.value) ?? outputChannels.value[0];
  const pre = useRef<HTMLPreElement>(null);
  const lines = channel?.lines.value ?? [];
  // Follow the end unless the user scrolled up.
  useEffect(() => {
    const el = pre.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <pre class="output-view" ref={pre} tabIndex={0} aria-label={channel ? `${channel.name} output` : "Output"}>
      {lines.join("\n")}
    </pre>
  );
}

export function OutputActions() {
  const channels = outputChannels.value;
  const channel = channels.find((c) => c.id === activeOutputChannel.value);
  return (
    <>
      <select
        class="select"
        aria-label="Output channel"
        value={activeOutputChannel.value}
        onChange={(e) => (activeOutputChannel.value = (e.target as HTMLSelectElement).value)}
      >
        {channels.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button class="action-button" title="Clear Output" onClick={() => channel?.clear()}>
        <Codicon name="clear-all" />
      </button>
    </>
  );
}
