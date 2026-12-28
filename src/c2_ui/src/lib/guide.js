// The steps of an on-screen guide (app/c2_llm/guides.json): which one is on, and where its tip goes.
// seen(at): whether that element is on the screen now.

// Where to begin: past the steps that only lead to a page the user already has open
export function startAt(steps, seen, last = steps.length - 1) {
  const firstReal = steps.findIndex((s) => !s.nav)
  let i = Math.min(last, firstReal === -1 ? steps.length - 1 : firstReal)
  while (i > 0 && !seen(steps[i].at)) i--
  return i
}

// The step for what is on the screen now. gone: the step's element has been missing for a while,
// so the user went somewhere else and is led back.
export function follow(steps, i, seen, gone) {
  if (seen(steps[i].at)) return i
  if (i + 1 < steps.length && seen(steps[i + 1].at)) return i + 1
  return gone ? startAt(steps, seen, i) : i
}

const GAP = 14
const EDGE = 10
const clamp = (v, max) => Math.min(Math.max(EDGE, v), Math.max(EDGE, max))

// The tip beside the element: right, left, below or above it, else inside its top right corner
export function placeTip(rect, tip, view) {
  const top = clamp(rect.top + rect.height / 2 - tip.height / 2, view.height - tip.height - EDGE)
  const left = clamp(rect.left + rect.width / 2 - tip.width / 2, view.width - tip.width - EDGE)
  const right = rect.left + rect.width
  const bottom = rect.top + rect.height
  if (right + GAP + tip.width + EDGE <= view.width) return { left: right + GAP, top }
  if (rect.left - GAP - tip.width >= EDGE) return { left: rect.left - GAP - tip.width, top }
  if (bottom + GAP + tip.height + EDGE <= view.height) return { left, top: bottom + GAP }
  if (rect.top - GAP - tip.height >= EDGE) return { left, top: rect.top - GAP - tip.height }
  return { left: clamp(right - tip.width - GAP, view.width - tip.width - EDGE), top: clamp(rect.top + GAP, view.height - tip.height - EDGE) }
}
