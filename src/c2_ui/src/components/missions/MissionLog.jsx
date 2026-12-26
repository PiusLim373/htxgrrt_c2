import { useEffect, useMemo, useRef } from 'react'
import { isLive, logLines, runsOf } from '../../lib/missionView'
import { SKILLS, findBlock } from '../../lib/wfBlocks'
import { Resolution } from './Resolution'
import { skillColor } from './SkillIcon'

const TONE = { warning: 'var(--warning)', error: 'var(--danger)' }
const time = (sec) => new Date(sec * 1000).toLocaleTimeString('en-GB')

// When the skill ran, a button for every lap that leads to its last line
function Runs({ mission: m, block, runs, kept, onGo }) {
  if (!block) return <div className="ms-runs" style={{ color: 'var(--text-dim)' }}>Hover a skill to find its lines. Click it to keep them marked.</div>
  const laps = runs.some((r) => r.lap)
  return (
    <div className="ms-runs ms-runs-on" style={{ '--c': skillColor(block.type) }}>
      <b>{SKILLS[block.type].name}{block.p.pin_name ? `: ${block.p.pin_name}` : ''}</b>
      <span>{!runs.length ? (isLive(m) ? 'has not run yet' : 'did not run') : !laps ? 'last at' : runs.length === 1 ? 'ran once, finished at' : `ran ${runs.length} times, finished at`}</span>
      {runs.map((r) => (
        <button key={r.lap} disabled={r.line === undefined} onClick={() => onGo(r.line)}>{[r.lap, r.going ? 'now' : time(r.at)].filter(Boolean).join(' · ')}</button>
      ))}
      {kept && <span style={{ color: 'var(--text-dim)' }}>Kept: click the skill again to let go</span>}
    </div>
  )
}

// What happened, newest first, each line with its skill. shown: the skill whose lines are marked
// (kept: until clicked again). onLine(ids | null): the pointer is on a line about these skills.
export function MissionLog({ mission: m, shown, kept, onLine }) {
  const list = useRef(null)
  const lines = useMemo(() => logLines(m), [m])
  const found = useMemo(() => (shown ? runsOf(m, shown) : null), [m, shown])
  const block = shown ? findBlock(m.blocks, shown) : null
  const go = (i) => list.current.querySelector(`[data-line="${i}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  const last = found?.lines.size ? Math.max(...found.lines) : null
  useEffect(() => { if (shown && last !== null) go(last) }, [shown, last])
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="wf-side-title" style={{ margin: 0 }}>Activity</div>
      <Runs mission={m} block={block} runs={found?.runs ?? []} kept={kept} onGo={go} />
      <ol ref={list} className={found ? 'ms-log ms-log-dim' : 'ms-log'} style={block ? { '--h': skillColor(block.type) } : undefined}>
        {lines.map((l, i) => {
          const hit = found?.lines.has(i)
          return (
            <li
              key={i} data-line={i} className={hit ? 'ms-hit' : undefined} style={{ '--c': l.type ? skillColor(l.type) : 'var(--text-dim)' }}
              onPointerEnter={() => onLine(l.blocks)} onPointerLeave={() => onLine(null)}
            >
              <span className="val-mono" style={{ color: 'var(--text-dim)', flexShrink: 0 }}>{time(l.at)}</span>
              <span style={{ color: TONE[l.severity] ?? 'var(--text)', minWidth: 0, overflowWrap: 'anywhere' }}>
                {hit && l.lap && <span className="ms-lap">{l.lap}</span>}
                <span className="ms-skill">[{l.name}]</span> {l.resolution ? <>Resolved by the operator<Resolution {...l.resolution} /></> : l.text}
              </span>
            </li>
          )
        }).reverse()}
      </ol>
    </div>
  )
}
