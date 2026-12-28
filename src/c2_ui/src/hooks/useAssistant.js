import { useCallback, useEffect, useRef, useState } from 'react'
import { apply, closeDraft, dropPending, remember, settle, toWire, waiting, withId } from '../lib/assistant'
import { sendCard, streamChat } from '../services/assistant'

// The assistant's conversation. screenNow(): { page, robot } sent along with each question.
// onGuide(guide, message id): the assistant started an on-screen guide. onCamera(card): it opens or
// closes a camera on the Dashboard, returns { ok, message }.
export function useAssistant({ screenNow, onGuide, onCamera }) {
  const [messages, setMessages] = useState([])
  const [busy, setBusy] = useState(false)
  const [tool, setTool] = useState(null)   // the tool running now
  const [error, setError] = useState(null)   // { message, offline }
  const [usage, setUsage] = useState(null)
  const list = useRef(messages)
  const live = useRef(null)   // the AbortController of the answer being written
  const sending = useRef(new Set())   // cards whose command is on its way
  const sent = useRef([])   // what the user typed, kept over a new chat
  const calls = useRef({})
  calls.current = { screenNow, onGuide, onCamera }

  const put = useCallback((next) => { list.current = next; setMessages(next) }, [])

  const run = useCallback(async () => {
    const ctl = new AbortController()
    live.current = ctl
    const mine = () => live.current === ctl
    let asked = Date.now()
    setBusy(true); setError(null)
    try {
      await streamChat({ messages: toWire(list.current), screen: calls.current.screenNow() }, (e) => {
        if (!mine()) return
        setTool(e.type === 'tool' ? e.name : null)
        if (e.type === 'error') setError({ message: e.message, offline: e.offline })
        else if (e.type === 'done') setUsage(e.usage)
        else {
          put(apply(list.current, e, Date.now(), asked))
          if (e.type === 'message') asked = Date.now()
          if (e.message?.guide) calls.current.onGuide(e.message.guide, list.current.at(-1).id)
        }
      }, ctl.signal)
    } catch (err) {
      if (mine() && !ctl.signal.aborted) setError({ message: err instanceof TypeError ? 'C2 is not reachable.' : err.message })
    }
    if (!mine()) return
    live.current = null
    put(closeDraft(list.current))
    setBusy(false); setTool(null)
  }, [put])

  // false: not now, an answer or a command is on its way
  const send = useCallback((text, images = []) => {
    if (live.current || sending.current.size) return false
    sent.current = remember(sent.current, { text, images })
    put([...dropPending(list.current), withId({ role: 'user', content: text, ...(images.length && { images }) })])
    run()
    return true
  }, [put, run])

  // The user decided on a card or a question: once none is open, the assistant goes on
  const decide = useCallback((id, content, result) => {
    if (!list.current.some((m) => m.id === id && m.pending)) return
    put(settle(list.current, id, content, result))
    if (!waiting(list.current) && !live.current) run()
  }, [put, run])

  // action: the button of a card with several, { do, label }
  const confirm = useCallback(async (m, action) => {
    if (sending.current.has(m.id)) return
    sending.current.add(m.id)
    put(list.current.map((x) => (x.id === m.id ? { ...x, sending: true } : x)))
    const out = m.card.kind === 'camera' ? calls.current.onCamera(m.card) : await sendCard(m.card, action?.do)
    sending.current.delete(m.id)
    put(list.current.map((x) => (x.id === m.id ? { ...x, sending: false } : x)))
    const said = `${m.card.auto ? '' : action ? `The user chose "${action.label}". ` : 'The user confirmed. '}${out.ok ? 'C2 did it' : 'C2 refused it'}: ${out.message}.`
    // Typed over or a new chat meanwhile: the card still shows what happened
    if (list.current.some((x) => x.id === m.id && x.pending)) decide(m.id, said, out)
    else put(settle(list.current, m.id, said, out))
  }, [put, decide])

  // Pausing only stops things and a camera moves nothing (card.auto), so they don't wait for a click
  useEffect(() => {
    if (busy) return
    const m = messages.find((x) => x.pending && x.card?.auto && !sending.current.has(x.id))
    if (m) confirm(m)
  }, [busy, messages, confirm])

  const note = useCallback((id, content) => put(list.current.map((m) => (m.id === id ? { ...m, content } : m))), [put])
  const stop = useCallback(() => live.current?.abort(), [])
  const retry = useCallback(() => { if (!live.current && list.current.length) run() }, [run])
  const reset = useCallback(() => {
    live.current?.abort()
    live.current = null
    put([]); setBusy(false); setTool(null); setError(null); setUsage(null)
  }, [put])
  useEffect(() => () => live.current?.abort(), [])

  return { messages, busy, tool, error, usage, sent, send, decide, confirm, note, stop, retry, reset }
}
