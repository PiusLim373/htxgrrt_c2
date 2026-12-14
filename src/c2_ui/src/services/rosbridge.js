import { Ros, Topic } from 'roslib'

// View only: C2 never publishes or calls robot services from the browser (c2_revamp.md 3.2).
// The robot's rosbridge URL comes from its handshake (fleet snapshot `rosbridge_url`);
// connectRosbridge switches to it, and Topics re-subscribe on their own after a reconnect.

export const ros = new Ros({})

let currentUrl = null
let reconnectTimer = null

ros.on('close', () => {
  clearTimeout(reconnectTimer)
  if (currentUrl) reconnectTimer = setTimeout(() => ros.connect(currentUrl), 2000)
})

// https pages can't open a plain ws:// socket, so follow the page's scheme
function forPage(url) {
  return window.location.protocol === 'https:' ? url.replace(/^ws:/, 'wss:') : url
}

export function connectRosbridge(url) {
  const next = url ? forPage(url) : null
  if (next === currentUrl) return
  currentUrl = next
  clearTimeout(reconnectTimer)
  if (ros.isConnected) ros.close()          // 'close' reconnects to currentUrl
  else if (next) ros.connect(next)
}

// Returns the unsubscribe function. throttleMs: rosbridge sends at most one message per period.
export function subscribe(topicName, messageType, callback, throttleMs = 0) {
  const topic = new Topic({ ros, name: topicName, messageType, throttle_rate: throttleMs, queue_length: 1 })
  topic.subscribe(callback)
  return () => topic.unsubscribe()
}
