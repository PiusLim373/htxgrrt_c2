import { useState } from 'react'
import { MAX_REASON, REASONS } from '../../lib/missionView'
import { SKILLS, findBlock } from '../../lib/wfBlocks'
import { Btn, Chip, fieldStyle } from '../ui/Page'
import { PlayIcon, RotateIcon, SkipIcon, StopIcon, WarnIcon } from '../ui/Icons'
import { skillColor } from './SkillIcon'

function Why({ mission: m, block, by }) {
  if (m.need.kind === 'ask') return 'The mission waits until you continue it.'
  const where = m.need.kind === 'anomaly' && block?.type === 'goto' ? `${m.robot_id} stopped on its way to ${block.p.pin_name}.` : `${m.robot_id} waits where it is.`
  return <>{by && <>Flagged by <b style={{ color: skillColor(by.type) }}>{SKILLS[by.type].name}</b>. </>}{where}</>
}

// What the mission needs from the operator, and the ways on. It sits beside the skill that is
// held up (MissionView places it) and blinks until someone is on it.
export function Intervention({ ref, mission: m, busy, picture, side, style, onResume, onCancel }) {
  const [why, setWhy] = useState('')
  const [seen, setSeen] = useState(false)
  const block = findBlock(m.blocks, m.at)
  const ask = m.need.kind === 'ask'
  const touch = () => setSeen(true)
  return (
    <div ref={ref} data-guide="mission.answer" role="alert" className={`ms-ask ${side ? 'ms-ask-side' : 'ms-ask-below'}${seen ? ' ms-ask-seen' : ''}`} style={style} onPointerDown={touch} onFocus={touch}>
      <div style={{ display: 'flex', gap: 10 }}>
        <WarnIcon size={21} className="ms-ask-sign" />
        <div style={{ minWidth: 0 }}>
          <div className="ms-ask-text">{m.need.text}</div>
          <div style={{ fontSize: 12, lineHeight: 1.45, marginTop: 3 }}><Why mission={m} block={block} by={m.need.va ? findBlock(m.blocks, m.need.va) : null} /></div>
        </div>
      </div>
      {picture}
      <input style={fieldStyle} maxLength={MAX_REASON} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Reason (optional), kept in the mission log" aria-label="Reason (optional)" />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(REASONS[m.need.kind] ?? REASONS.other).map((t) => <Chip key={t} on={why === t} tone="var(--warning)" onClick={() => setWhy(why === t ? '' : t)}>{t}</Chip>)}
      </div>
      <Btn solid icon={ask ? PlayIcon : RotateIcon} disabled={busy} onClick={() => onResume(false, why.trim())}>{ask ? 'Continue' : 'Retry'}</Btn>
      <div className="ms-ask-more">
        {!ask && <Btn icon={SkipIcon} disabled={busy} onClick={() => onResume(true, why.trim())}>Go to next skill</Btn>}
        <Btn danger icon={StopIcon} disabled={busy} onClick={() => onCancel(why.trim())}>Cancel mission</Btn>
      </div>
    </div>
  )
}
