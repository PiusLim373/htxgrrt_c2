import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, blocksOf, closeDraft, dropPending, fit, recall, remember, resized, settle, toWire, waiting, withId } from '../src/lib/assistant.js'

const feed = (events, start = []) => events.reduce((m, e, i) => apply(m, e, 1000 * i), start)

test('thinking and text build one reply, timed until the first word', () => {
  const live = feed([{ type: 'thinking', text: 'a' }, { type: 'thinking', text: 'b' }, { type: 'text', text: 'Hi' }])
  assert.equal(live.length, 1)
  assert.equal(live[0].draft, true)
  const [m] = feed([{ type: 'text', text: '!' }, { type: 'message', message: { role: 'assistant', content: 'Hi!' } }], live)
  assert.deepEqual([m.content, m.thinking, m.secs, m.draft, m.id], ['Hi!', 'ab', 2, undefined, live[0].id])
})

test('only what the LLM needs goes back', () => {
  const list = [withId({ role: 'user', content: 'x', images: ['A'] }), withId({ role: 'tool', tool_name: 't', content: 'c', card: {}, pending: true }), withId({ role: 'assistant', content: 'half', draft: true })]
  assert.deepEqual(toWire(list), [{ role: 'user', content: 'x', images: ['A'] }, { role: 'tool', content: 'c', tool_name: 't' }])
})

test('cards wait until decided, or are dropped when the user types instead', () => {
  const list = [withId({ role: 'tool', content: '', pending: true }), withId({ role: 'tool', content: '', pending: true })]
  const one = settle(list, list[0].id, 'yes', { ok: true })
  assert.equal(waiting(one), true)
  const none = dropPending(one)
  assert.equal(waiting(none), false)
  assert.deepEqual(none[0].result, { ok: true })
  assert.deepEqual(none[1].result, { skipped: true })
})

test('stopping keeps what was written and drops an empty reply', () => {
  assert.equal(closeDraft(feed([{ type: 'text', text: 'Hel' }]))[0].content, 'Hel')
  assert.deepEqual(closeDraft(feed([{ type: 'thinking', text: 'hm' }])), [])
})

test('markup is shown as text pieces', () => {
  assert.deepEqual(blocksOf('**Hi** <b>\n- one\n```js\nx()\n```'), [
    { parts: [{ text: 'Hi', style: 'b' }, { text: ' <b>\n' }, { text: '• ' }, { text: 'one' }] }, { code: 'x()' }])
})

test('the panel stays inside the window', () => {
  const view = { width: 800, height: 600 }
  assert.deepEqual(fit({ x: 700, y: -20, w: 400, h: 900 }, view), { x: 400, y: 0, w: 400, h: 600 })
  const box = { x: 100, y: 100, w: 400, h: 400 }
  assert.deepEqual(resized(box, 'se', 900, 900, view), { x: 100, y: 100, w: 700, h: 500 })
  assert.deepEqual(resized(box, 'nw', 900, 900, view), { x: 160, y: 140, w: 340, h: 360 })
  assert.deepEqual(resized(box, 'nw', -900, -900, view), { x: 0, y: 0, w: 500, h: 500 })
})

test('only the newest pictures go back, and the LLM is told which are gone', () => {
  const shown = (n) => withId({ role: 'tool', tool_name: 'show_photos', content: 'x', images: Array(n).fill('A'), photos: [] })
  const list = [shown(4), shown(4), shown(2)]
  const wire = toWire(list)
  assert.deepEqual(wire.map((m) => m.images?.length), [undefined, 4, 2])
  assert.match(wire[0].content, /no longer attached/)
  assert.equal(list[0].images.length, 4, 'the page still shows them')
})

test('the arrow keys go through the sent messages and back to the draft', () => {
  const msg = (text, images = []) => ({ text, images })
  let sent = []
  for (const m of [msg('one'), msg('two', ['A']), msg('three'), msg('three')]) sent = remember(sent, m)
  assert.deepEqual(sent.map((m) => m.text), ['one', 'two', 'three'])
  const draft = msg('half')
  const a = recall(sent, null, -1, draft)
  assert.equal(a.show.text, 'three')
  const b = recall(sent, a.now, -1, a.show)
  assert.deepEqual(b.show, msg('two', ['A']))
  const c = recall(sent, b.now, -1, b.show)
  assert.equal(recall(sent, c.now, -1, c.show), null)
  assert.equal(recall(sent, b.now, 1, b.show).show.text, 'three')
  assert.deepEqual(recall(sent, a.now, 1, a.show), { now: null, show: draft })
  assert.equal(recall(sent, null, 1, draft), null)
  assert.equal(recall([], null, -1, draft), null)
})

test('only the newest sent messages are kept', () => {
  let sent = []
  for (let i = 0; i < 60; i++) sent = remember(sent, { text: `m${i}`, images: [] })
  assert.deepEqual([sent.length, sent.at(-1).text], [50, 'm59'])
})

test('the time shown counts from the question, not from the first word', () => {
  const [m] = apply(apply([], { type: 'thinking', text: 'a' }, 5000, 1000), { type: 'text', text: 'Hi' }, 6000, 1000)
  assert.equal(m.secs, 5)
})
