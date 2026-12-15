// How views side by side or under one another share out the room when a
// divider between them is dragged, as VS Code's SplitView does.

/**
 * Moves the divider before view `index` by `delta`. The views it moves into
 * give way nearest first, none smaller than `min`, so it pushes on past one
 * that can give no more; the view next to it on the other side takes it all.
 */
export function moveDivider(sizes: readonly number[], index: number, delta: number, min: number): number[] {
  if (index <= 0 || index >= sizes.length) return [...sizes];
  // Nearest the divider first, on both sides.
  const above = sizes.slice(0, index).reverse();
  const below = sizes.slice(index);
  const spare = (side: readonly number[]) => side.reduce((sum, size) => sum + Math.max(0, size - min), 0);
  const move = Math.max(-spare(above), Math.min(spare(below), delta));
  const [growing, shrinking] = move > 0 ? [above, below] : [below, above];
  let left = Math.abs(move);
  const shrunk = shrinking.map((size) => {
    const given = Math.min(left, Math.max(0, size - min));
    left -= given;
    return size - given;
  });
  const grown = growing.map((size, i) => (i === 0 ? size + Math.abs(move) : size));
  const [up, down] = move > 0 ? [grown, shrunk] : [shrunk, grown];
  return [...up.reverse(), ...down];
}
