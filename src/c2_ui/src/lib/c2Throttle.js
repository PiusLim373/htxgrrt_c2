// At most one call per `waitMs`: a poke while one is pending does not restart the wait, so a
// steady stream of pokes (a moving robot) still gets calls.
export function createThrottle(waitMs, fn) {
  let timer = null
  return {
    poke() {
      if (timer !== null) return
      timer = setTimeout(() => { timer = null; fn() }, waitMs)
    },
    cancel() {
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
