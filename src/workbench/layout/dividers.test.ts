import { describe, expect, it } from "vitest";
import { moveDivider } from "./dividers";

const sum = (sizes: readonly number[]) => sizes.reduce((a, b) => a + b, 0);

describe("a divider between views", () => {
  it("moves only the two beside it while they have room", () => {
    expect(moveDivider([200, 200, 200], 1, 50, 142)).toEqual([250, 150, 200]);
    expect(moveDivider([200, 200, 200], 2, -50, 142)).toEqual([200, 150, 250]);
  });

  it("pushes on past one that is as small as it gets, nearest first", () => {
    expect(moveDivider([200, 200, 200], 1, 100, 142)).toEqual([300, 142, 158]);
    expect(moveDivider([200, 200, 200], 2, -100, 142)).toEqual([158, 142, 300]);
    expect(moveDivider([200, 142, 200, 200], 1, 100, 142)).toEqual([300, 142, 142, 158]);
  });

  it("stops where none on that side can give more", () => {
    const sizes = moveDivider([200, 200, 200], 1, 500, 142);
    expect(sizes).toEqual([316, 142, 142]);
    expect(sum(sizes)).toBe(600);
    expect(moveDivider([200, 200, 200], 1, -500, 142)).toEqual([142, 258, 200]);
  });

  it("does not make one that is already too small give", () => {
    expect(moveDivider([100, 200, 300], 2, -100, 142)).toEqual([100, 142, 358]);
  });

  it("works as well in fractions of the whole, as terminals beside one another are sized", () => {
    const sizes = moveDivider([0.25, 0.25, 0.25, 0.25], 1, 0.4, 0.1);
    [0.65, 0.1, 0.1, 0.15].forEach((size, i) => expect(sizes[i]).toBeCloseTo(size));
    expect(sum(sizes)).toBeCloseTo(1);
  });

  it("leaves the sizes as they are where there is no such divider", () => {
    expect(moveDivider([200, 200], 0, 50, 142)).toEqual([200, 200]);
    expect(moveDivider([200, 200], 2, 50, 142)).toEqual([200, 200]);
    expect(moveDivider([200, 200], 1, 0, 142)).toEqual([200, 200]);
  });
});
