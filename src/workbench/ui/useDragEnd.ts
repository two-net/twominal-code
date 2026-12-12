// Drop feedback (a highlighted folder, tab gap or split zone) must not
// outlive the drag. A drag that ends without a drop or a dragleave here, as
// when it is let go too quickly, still ends with dragend on its source.

import { useEffect } from "preact/hooks";

/** Runs `clear` whenever a drag that started in this window ends. */
export function useDragEnd(clear: () => void): void {
  useEffect(() => {
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [clear]);
}
