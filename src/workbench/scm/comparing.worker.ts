import { comparer, type Question } from "./comparing";

const answer = comparer();
self.onmessage = ({ data }: MessageEvent<Question>) => {
  const found = answer(data);
  if (found) self.postMessage(found);
};
