import { useEffect, useRef, useState } from 'react'
import { blocksOf } from '../../lib/assistant'
import { Btn } from '../ui/Page'
import { CheckIcon, PlayIcon, XIcon } from '../ui/Icons'
import { Spinner } from '../dashboard/ui'
import { Photos } from './Photos'

// The robot commands' buttons; the other cards bring their own label or actions
const CONFIRM = { send: 'Send', charge: 'Send to charge', unpause: 'Unpause', cancel: 'Cancel route', release: 'Release' }

function Text({ text }) {
  return (
    <div className="as-text">
      {blocksOf(text).map((b, i) => (b.parts
        ? <span key={i}>{b.parts.map((p, k) => (p.style === 'b' ? <b key={k}>{p.text}</b> : p.style === 'code' ? <code key={k}>{p.text}</code> : p.text))}</span>
        : <pre key={i}>{b.code}</pre>))}
    </div>
  )
}

// Moving dots after a word: something is going on
export const Dots = () => <span className="as-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>

// Open while the assistant thinks, folded once it answers; a click decides from then on
function Thinking({ text, live, secs }) {
  const [open, setOpen] = useState(null)
  const box = useRef(null)
  const shown = open ?? live
  useEffect(() => { if (live && box.current) box.current.scrollTop = box.current.scrollHeight }, [text, live])
  return (
    <details className="as-think" open={shown}>
      <summary onClick={(e) => { e.preventDefault(); setOpen(!shown) }}>{live ? <>Thinking<Dots /></> : `Thought for ${(secs ?? 0).toFixed(1)} s`}</summary>
      <div ref={box}>{text}</div>
    </details>
  )
}

function Outcome({ result, robot }) {
  if (result.skipped) return <span className="as-state">Not chosen</span>
  if (result.declined) return <span className="as-state"><XIcon size={12} />{robot ? 'Not sent' : 'Nothing changed'}</span>
  const Icon = result.ok ? CheckIcon : XIcon
  return <span className="as-state" role="status" style={{ color: result.ok ? 'var(--success)' : 'var(--danger)' }}><Icon size={13} />{result.message}</span>
}

function CommandCard({ m, busy, onConfirm, onDecline }) {
  const { card, result } = m
  const actions = card.actions ?? [{ label: card.label ?? CONFIRM[card.kind] }]
  return (
    <div className={result ? 'as-card as-over' : 'as-card'} role="group" aria-label={card.title}>
      <b>{card.title}</b>
      {card.notes.map((n) => <small key={n}>{n}</small>)}
      {result ? <Outcome result={result} robot={card.robot} />
        : m.sending || card.auto ? <span className="as-state"><Spinner />Sending</span>
          : (
            <div className="as-row">
              {actions.map((a, i) => (
                <Btn key={a.label} solid={i === 0} danger={i > 0 && a.do === 'cancel'} disabled={busy} onClick={() => onConfirm(m, a.do && a)}>{a.label}</Btn>
              ))}
              <Btn disabled={busy} onClick={() => onDecline(m)}>{card.robot ? 'Don’t send' : 'Not now'}</Btn>
            </div>
          )}
    </div>
  )
}

function Question({ m, busy, onAnswer }) {
  return (
    <div className={m.pending ? 'as-card' : 'as-card as-over'} role="group" aria-label={m.ask.question}>
      <Text text={m.ask.question} />
      <div className="as-row">
        {m.ask.options.map((o) => (
          <button key={o} className={m.result?.answer === o ? 'as-option as-on' : 'as-option'} disabled={!m.pending || busy} onClick={() => onAnswer(m, o)}>{o}</button>
        ))}
      </div>
      {m.pending && <small>Or type your answer below.</small>}
    </div>
  )
}

// One message of the conversation. Tool answers show only when they hold something for the user.
export function ChatMessage({ m, busy, onConfirm, onDecline, onAnswer, onGuide, onOpenMission }) {
  if (m.role === 'user') {
    return (
      <div className="as-me">
        {m.images?.map((src, i) => <img key={i} src={`data:image/jpeg;base64,${src}`} alt="Attached screenshot" />)}
        {m.content && <p>{m.content}</p>}
      </div>
    )
  }
  if (m.role === 'assistant') {
    if (!m.content && !m.thinking) return null
    return (
      <div>
        {m.thinking && <Thinking text={m.thinking} live={Boolean(m.draft && !m.content)} secs={m.secs} />}
        {m.content && <Text text={m.content} />}
      </div>
    )
  }
  if (m.photos) return <Photos photos={m.photos} images={m.images} onOpenMission={onOpenMission} />
  if (m.card) return <CommandCard m={m} busy={busy} onConfirm={onConfirm} onDecline={onDecline} />
  if (m.ask) return <Question m={m} busy={busy} onAnswer={onAnswer} />
  if (m.guide) {
    return (
      <div className="as-card as-over">
        <b>{m.guide.title}</b>
        <small>Follow the blinking frame on the page, {m.guide.steps.length} steps.</small>
        <div className="as-row"><Btn primary icon={PlayIcon} onClick={() => onGuide(m.guide, m.id)}>Show me again</Btn></div>
      </div>
    )
  }
  return null
}
