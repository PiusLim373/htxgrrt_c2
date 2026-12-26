// Live camera frames through c2_fleet (/api/fleet/cameras), all on one socket. It is told which
// feeds are on the screen; the robots send only those, and nothing while the page is hidden.
const RETRY_MS = 2000
const LINGER_MS = 1000   // keep the socket this long after the last feed

const watchers = new Map()   // "robot|camera" -> Set of { fps, onFrame, onError }
let ws = null
let retry = null
let idle = null
let queued = false

function sendWant() {
  queued = false
  if (ws?.readyState !== WebSocket.OPEN) return
  const want = document.hidden ? [] : [...watchers].map(([key, set]) => {
    const [robot, camera] = key.split('|')
    return { robot, camera, fps: Math.max(...[...set].map((w) => w.fps)) }
  })
  ws.send(JSON.stringify({ want }))
}

// Once for all the changes of one render
function sync() {
  clearTimeout(idle)
  if (watchers.size) open()
  else idle = setTimeout(() => { if (!watchers.size) ws?.close() }, LINGER_MS)
  if (!queued) { queued = true; queueMicrotask(sendWant) }
}

function onMessage(e) {
  if (typeof e.data === 'string') {
    const { robot, camera, error } = JSON.parse(e.data)
    watchers.get(`${robot}|${camera}`)?.forEach((w) => w.onError(error))
    return
  }
  const n = new DataView(e.data).getUint16(0)
  const { robot, camera } = JSON.parse(new TextDecoder().decode(new Uint8Array(e.data, 2, n)))
  const picture = new Blob([new Uint8Array(e.data, 2 + n)])
  watchers.get(`${robot}|${camera}`)?.forEach((w) => w.onFrame(picture))
}

function open() {
  clearTimeout(retry)
  if (ws) return
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const socket = new WebSocket(`${scheme}://${window.location.host}/api/fleet/cameras`)
  ws = socket
  socket.binaryType = 'arraybuffer'
  socket.onopen = sendWant
  socket.onmessage = onMessage
  socket.onclose = () => {
    ws = null
    if (!watchers.size) return
    watchers.forEach((set) => set.forEach((w) => w.onError('C2 is not reachable')))
    retry = setTimeout(open, RETRY_MS)
  }
}

document.addEventListener('visibilitychange', sync)

// Returns the function that stops watching.
export function watchCamera(robot, camera, fps, onFrame, onError) {
  const key = `${robot}|${camera}`
  const w = { fps, onFrame, onError }
  if (!watchers.has(key)) watchers.set(key, new Set())
  watchers.get(key).add(w)
  sync()
  return () => {
    const set = watchers.get(key)
    set.delete(w)
    if (!set.size) watchers.delete(key)
    sync()
  }
}
