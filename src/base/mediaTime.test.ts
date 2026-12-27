import { expect, it } from "vitest";
import { parseTime, timeText } from "./mediaTime";

it("writes times as people do, and never one that is still to come (WB-18)", () => {
  expect([0, 12.3, 12.49, 59.99, 60, 754.2, 3723.4].map(timeText)).toEqual(["0:00.0", "0:12.3", "0:12.4", "0:59.9", "1:00.0", "12:34.2", "1:02:03.4"]);
  expect(timeText(-1)).toBe("0:00.0");
});

it("reads them, and seconds alone (WB-18)", () => {
  expect(["83.5", "1:23.5", " 1:02:03 ", "0:5", "1,5"].map(parseTime)).toEqual([83.5, 83.5, 3723, 5, 1.5]);
  expect(["", "a", "1:", ":5", "1:2:3:4", "-3", "1.2.3"].map(parseTime)).toEqual(Array(7).fill(undefined));
  for (const text of ["0:12.4", "1:02:03.4"]) expect(timeText(parseTime(text)!)).toBe(text);
});
