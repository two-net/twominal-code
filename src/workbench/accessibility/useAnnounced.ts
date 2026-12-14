import { useEffect, useRef } from "preact/hooks";
import { announce } from "./announce";

/** Announces a text that a view shows, whenever it is another one: not the one that it begins with. */
export function useAnnounced(text: string | undefined, about: string): void {
  const before = useRef(text);
  useEffect(() => {
    if (before.current === text) return;
    before.current = text;
    announce(text ?? "", { about });
  }, [text]);
}
