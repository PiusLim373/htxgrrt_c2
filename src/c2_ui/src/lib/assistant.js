// The assistant's conversation. A message is what the LLM gets ({ role, content, images?,
// tool_calls?, tool_name? }) plus what only the page shows: id, thinking, secs, and on a tool's
// message the card, ask or guide with pending (it waits for the user) and result.

let seq = 0
export const withId = (m) => ({ ...m, id: `a${++seq}` })

const KEEP = ['role', 'content', 'images', 'tool_calls', 'tool_name']
const MAX_IMAGES = 6   // as the server keeps (MAX_IMAGES in server/assistant.js)
const GONE = '\n(The pictures of this message are no longer attached. To say anything about them, show them again.)'
export function toWire(messages) {
  const out = messages.filter((m) => !m.draft).map((m) => Object.fromEntries(KEEP.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])))
  let images = 0
  for (const m of out.toReversed()) {
    images += m.images?.length ?? 0
    if (m.images && images > MAX_IMAGES) { delete m.images; m.content += GONE }
  }
  return out
}

// One line of the server's answer applied to the messages. The reply being written is a draft.
// asked: when the wait for this reply began, so its time matches what the user saw.
export function apply(messages, e, now = Date.now(), asked = now) {
  const last = messages.at(-1)
  const draft = last?.draft ? last : null
  const rest = draft ? messages.slice(0, -1) : messages
  if (e.type === 'thinking' || e.type === 'text') {
    const m = draft ?? withId({ role: 'assistant', content: '', thinking: '', since: asked, draft: true })
    if (e.type === 'thinking') return [...rest, { ...m, thinking: m.thinking + e.text }]
    return [...rest, { ...m, content: m.content + e.text, secs: m.secs ?? (now - m.since) / 1000 }]
  }
  if (e.type === 'message') {
    if (e.message.role !== 'assistant') return [...rest, withId(e.message)]
    const { thinking = '', since = now, secs, id } = draft ?? {}
    return [...rest, { ...withId(e.message), ...(id && { id }), thinking, secs: secs ?? (now - since) / 1000 }]
  }
  return messages
}

// Stopped or cut off: what was written so far stays, an empty draft goes
export function closeDraft(messages) {
  const last = messages.at(-1)
  if (!last?.draft) return messages
  const rest = messages.slice(0, -1)
  const { draft: _draft, since: _since, ...m } = last
  return m.content ? [...rest, m] : rest
}

export const waiting = (messages) => messages.some((m) => m.pending)
export const settle = (messages, id, content, result) => messages.map((m) => (m.id === id ? { ...m, content, result, pending: false } : m))
// The user typed something else: open cards and questions are over
export const dropPending = (messages) => messages.map((m) => (m.pending
  ? { ...m, pending: false, result: { skipped: true }, content: 'The user did not choose, and wrote a message instead.' } : m))

export const TOOL_TEXT = {
  get_robots: 'Checking the robots', get_waypoints: 'Reading the waypoints', get_missions: 'Checking the missions',
  get_mission: 'Looking into the mission', get_schedules: 'Checking the schedules', get_workflows: 'Reading the workflows', get_logs: 'Reading the log',
  camera_photo: 'Taking a picture', show_photos: 'Looking for the pictures',
}

// A reply's text as blocks: { code } or { parts: [{ text, style? }] }. Shown as text, never as HTML.
export function blocksOf(text) {
  return text.split(/```/).map((part, i) => {
    if (i % 2) return { code: part.replace(/^[\w+-]*\n/, '').trimEnd() }
    const parts = part.trim().split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|^#{1,6} .+$|^\s*[-*] )/m).filter(Boolean).map((s) => {
      if (/^\*\*[^*]+\*\*$/.test(s)) return { text: s.slice(2, -2), style: 'b' }
      if (/^`[^`]+`$/.test(s)) return { text: s.slice(1, -1), style: 'code' }
      if (/^#{1,6} /.test(s)) return { text: s.replace(/^#+ /, '').replaceAll('**', ''), style: 'b' }
      if (/^\s*[-*] $/.test(s)) return { text: '• ' }
      return { text: s }
    })
    return { parts }
  }).filter((b) => b.code || b.parts?.length)
}

// The messages the user sent, newest last, for the arrow keys in the input box
const MAX_SENT = 50
export function remember(sent, message) {
  const last = sent.at(-1)
  if (last?.text === message.text && !last.images.length && !message.images.length) return sent
  return [...sent, message].slice(-MAX_SENT)
}

// One step through them (step -1: older, 1: newer). now: null, or { at, draft } while browsing.
// Returns { now, show }, past the newest the unsent draft again, or null at the oldest.
export function recall(sent, now, step, box) {
  const at = (now ? now.at : sent.length) + step
  if (at < 0 || (!now && step > 0)) return null
  const draft = now ? now.draft : box
  return at >= sent.length ? { now: null, show: draft } : { now: { at, draft }, show: sent[at] }
}

// The floating panel kept inside the window
export const MIN = { w: 340, h: 360 }
export function fit({ x, y, w, h }, view) {
  const width = Math.min(Math.max(MIN.w, w), view.width)
  const height = Math.min(Math.max(MIN.h, h), view.height)
  return { x: Math.min(Math.max(0, x), view.width - width), y: Math.min(Math.max(0, y), view.height - height), w: width, h: height }
}

// The box after dragging an edge or corner (dir: some of n, s, e, w) by dx, dy
export function resized(box, dir, dx, dy, view) {
  let { x, y, w, h } = box
  if (dir.includes('e')) w = Math.min(Math.max(MIN.w, w + dx), view.width - x)
  if (dir.includes('s')) h = Math.min(Math.max(MIN.h, h + dy), view.height - y)
  if (dir.includes('w')) { const right = x + w; x = Math.min(Math.max(0, x + dx), right - MIN.w); w = right - x }
  if (dir.includes('n')) { const bottom = y + h; y = Math.min(Math.max(0, y + dy), bottom - MIN.h); h = bottom - y }
  return { x, y, w, h }
}
