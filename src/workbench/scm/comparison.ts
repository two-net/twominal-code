// Compares open files with what they were, in a worker: with many changes or
// many lines that takes longer than a key may wait (SRS PERF-2, PERF-6).

import { t } from "../../base/l10n";
import type { Answer, Question } from "./comparing";
import ComparingWorker from "./comparing.worker?worker";
import type { DirtyChange } from "./gitModel";

let worker: Worker | undefined;
let next = 1;
const waiting = new Map<number, { resolve: (changes: DirtyChange[]) => void; reject: (error: Error) => void }>();

function ask(question: Question, transfer: Transferable[] = []): void {
  if (!worker) {
    worker = new ComparingWorker();
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      waiting.get(data.id)?.resolve(data.changes);
      waiting.delete(data.id);
    };
    worker.onerror = (event) => {
      for (const { reject } of waiting.values()) reject(new Error(event.message || t("The worker failed.")));
      waiting.clear();
    };
  }
  worker.postMessage(question, transfer);
}

/** One file that is compared again and again. */
export class Comparison {
  private readonly file = next++;

  setOriginal(original: string | undefined): void {
    ask({ file: this.file, original });
  }

  /** The text is given away. */
  changes(text: Uint8Array): Promise<DirtyChange[]> {
    const id = next++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      ask({ file: this.file, id, text }, [text.buffer as ArrayBuffer]);
    });
  }
}
