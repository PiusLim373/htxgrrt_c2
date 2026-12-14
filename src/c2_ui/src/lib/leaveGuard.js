// One page at a time can hold unsaved work (the Path Editor). It sets a guard here; anything that
// navigates away inside C2 calls confirmLeave(proceed) instead of going straight there.
let guard = null

// fn(proceed): show the page's own "unsaved changes" dialog and call proceed() to leave; null clears it
export function setLeaveGuard(fn) { guard = fn }

export function confirmLeave(proceed) {
  if (guard) guard(proceed)
  else proceed()
}
