// The slot a dragged skill would drop into: the one closest to the pointer, at most reach away.
// slots: [{ rect: { left, top, right, bottom }, depth, ... }]. On a tie the deeper lane wins.
export function nearestSlot(slots, point, reach) {
  let best = null
  let bestGap = Infinity
  for (const s of slots) {
    const dx = Math.max(s.rect.left - point.x, 0, point.x - s.rect.right)
    const dy = Math.max(s.rect.top - point.y, 0, point.y - s.rect.bottom)
    const gap = Math.hypot(dx, dy)
    if (gap > reach || gap > bestGap || (gap === bestGap && s.depth <= best.depth)) continue
    best = s
    bestGap = gap
  }
  return best
}
