import { Btn, Segmented } from '../ui/Page'
import { CheckIcon, ChevronIcon, CopyIcon, InfoIcon, PasteIcon, TrashIcon, WarnIcon } from '../ui/Icons'
import { CLIPS, DETECT, MIN_REPEAT, ON_FAIL, PLAY, PRIORITIES, SKILLS, findBlock, pathTo } from '../../lib/wfBlocks'
import { SkillIcon } from './SkillIcon'
import { Field, WaypointSelect, field } from './fields'

const MAX_NUMBER = 100000
const options = (map) => Object.entries(map).map(([id, label]) => <option key={id} value={id}>{label}</option>)

// A row of choices has its own labels: no <label> around it
const Choice = ({ label, value, choices, onChange }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: 'var(--text-dim)', alignItems: 'flex-start' }}>
    {label}
    <Segmented label={label} value={value} onChange={onChange} options={choices.map(([id, text]) => ({ id, label: text }))} />
  </div>
)
const Whole = ({ value, onChange, ...rest }) => (
  <input
    {...rest} style={field} inputMode="numeric" value={value || ''}
    onChange={(e) => onChange(Math.min(MAX_NUMBER, Number(e.target.value.replace(/\D/g, '')) || 0))}
  />
)

// A whole number with up and down arrows (also the arrow keys); min applies once typing is over
function Stepper({ value, min, onChange }) {
  const step = (by) => onChange(Math.min(MAX_NUMBER, Math.max(min, value + by)))
  const arrow = (up) => (
    <button
      type="button" aria-label={up ? 'One more' : 'One less'} disabled={up ? value >= MAX_NUMBER : value <= min}
      onMouseDown={(e) => e.preventDefault()} onClick={() => step(up ? 1 : -1)}
    >
      <ChevronIcon up={up} size={11} />
    </button>
  )
  return (
    <span className="wf-stepper">
      <Whole
        value={value} onChange={onChange} role="spinbutton" aria-valuenow={value} aria-valuemin={min}
        onBlur={() => { if (value < min) onChange(min) }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          step(e.key === 'ArrowUp' ? 1 : -1)
        }}
      />
      <span>{arrow(true)}{arrow(false)}</span>
    </span>
  )
}

function Notes({ items, tone, icon: Icon }) {
  if (!items?.length) return null
  return (
    <div className="wf-notes" style={{ '--c': tone }}>
      {items.map((t) => <div key={t} style={{ display: 'flex', gap: 7 }}><Icon size={14} style={{ flexShrink: 0, marginTop: 1, color: tone }} /><span>{t}</span></div>)}
    </div>
  )
}

function BlockFields({ block, set, places, inAnomaly }) {
  const { type, p } = block
  return (
    <>
      {type === 'goto' && (
        <>
          <Field label="Waypoint" hint={places.length ? undefined : 'This graph has no POI, Home, Staging or Charger yet.'}>
            <WaypointSelect p={p} places={places} onChange={set} />
          </Field>
          <Choice label="How" value={p.mode} choices={[['through', 'Go through links'], ['to', 'Go to']]} onChange={(mode) => set({ mode })} />
        </>
      )}
      {type === 'repeat' && <Field label="How many times" hint={`At least ${MIN_REPEAT}.`}><Stepper min={MIN_REPEAT} value={p.times} onChange={(times) => set({ times })} /></Field>}
      {type === 'wait' && <Field label="Seconds"><Whole value={p.sec} onChange={(sec) => set({ sec })} /></Field>}
      {(type === 'ask' || type === 'notify') && (
        <Field
          label="Message to the operator"
          hint={type === 'ask' ? 'The mission waits here until someone confirms.' : 'The mission keeps going.'}
        >
          <textarea rows={3} maxLength={200} style={{ ...field, resize: 'vertical', fontFamily: 'inherit' }} value={p.text} onChange={(e) => set({ text: e.target.value })} />
        </Field>
      )}
      {(type === 'va' || type === 'sound') && <Choice label="Turn it" value={p.on} choices={[[true, 'On'], [false, 'Off']]} onChange={(on) => set({ on })} />}
      {type === 'va' && p.on && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5, color: 'var(--text-dim)' }}>
            Look for
            {Object.entries(DETECT).map(([id, label]) => (
              <label key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-h)' }}>
                <input
                  type="checkbox" checked={p.detect.includes(id)} style={{ accentColor: 'var(--accent-bright)' }}
                  onChange={(e) => set({ detect: Object.keys(DETECT).filter((d) => (d === id ? e.target.checked : p.detect.includes(d))) })}
                />
                {label}
              </label>
            ))}
          </div>
          <Field
            label="When an anomaly is detected"
            hint={p.next === 'intervene' ? 'The mission pauses until an operator resolves it.' : 'C2 shows it and the mission keeps going.'}
          >
            <select style={field} value={p.next} onChange={(e) => set({ next: e.target.value })}>
              {options({ intervene: 'Request intervention', report: 'Report only' })}
            </select>
          </Field>
          <span style={{ fontSize: 11.5, lineHeight: 1.5 }}>Skills dropped inside this block run first, for example Toggle Sound with a siren.</span>
        </>
      )}
      {type === 'sound' && p.on && (
        <>
          <Field label="Sound"><select style={field} value={p.clip} onChange={(e) => set({ clip: e.target.value })}>{options(CLIPS)}</select></Field>
          <Field label="Play">
            <select style={field} value={p.play} onChange={(e) => set({ play: e.target.value })}>
              {options(inAnomaly || p.play === 'until_resolved' ? PLAY : { once: PLAY.once, loop: PLAY.loop })}
            </select>
          </Field>
        </>
      )}
      {p.on_fail && <Field label="Failure outcome" hint="What the mission does when this skill fails."><select style={field} value={p.on_fail} onChange={(e) => set({ on_fail: e.target.value })}>{options(ON_FAIL)}</select></Field>}
    </>
  )
}

// Right side of the editor: the selected skill, or the workflow itself.
export function SkillSettings({ workflow, graphs, robotTypes, activeGraphId, places, problems, notices, selectedId, onSelect, onBlock, onWorkflow, onGraph, onRemove, onCopy, onPaste, copied }) {
  const block = selectedId ? findBlock(workflow.blocks, selectedId) : null
  const paste = copied && <Btn small icon={PasteIcon} title="Ctrl+V" onClick={onPaste}>Paste {SKILLS[copied.type].name}{block ? ' below' : ''}</Btn>
  if (block) {
    const inAnomaly = pathTo(workflow.blocks, block.id).at(-2)?.type === 'va'
    return (
      <aside key={block.id} data-guide="wf.settings" className="wf-side wf-settings" aria-label="Skill settings">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <SkillIcon type={block.type} off={block.p.on === false} />
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>{SKILLS[block.type].name}</span>
        </div>
        <Notes items={problems.get(block.id)} tone="var(--danger)" icon={WarnIcon} />
        <BlockFields block={block} set={(patch) => onBlock(block.id, patch)} places={places} inAnomaly={inAnomaly} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginTop: 6 }}>
          <Btn small icon={CopyIcon} title="Ctrl+C" onClick={() => onCopy(block.id)}>Copy skill</Btn>
          {paste}
          <Btn danger small icon={TrashIcon} title="Delete" onClick={() => onRemove(block.id)}>Remove skill</Btn>
        </div>
      </aside>
    )
  }
  const known = graphs.some((g) => g.id === workflow.graph_id)
  return (
    <aside data-guide="wf.settings" className="wf-side wf-settings" aria-label="Workflow settings">
      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)' }}>Workflow settings</span>
      <Field label="Name">
        <input style={{ ...field, ...(!workflow.name.trim() && { borderColor: 'var(--danger)' }) }} maxLength={80} value={workflow.name} onChange={(e) => onWorkflow({ name: e.target.value }, 'name')} />
      </Field>
      <Field label="Graph" hint="Go to waypoint uses this graph’s waypoints.">
        <select style={{ ...field, ...(!known && { borderColor: 'var(--danger)' }) }} value={workflow.graph_id} onChange={(e) => onGraph(e.target.value)}>
          {!known && <option value={workflow.graph_id} disabled>Deleted graph</option>}
          {graphs.map((g) => <option key={g.id} value={g.id}>{g.name}{g.id === activeGraphId ? ' (active)' : ''}</option>)}
        </select>
      </Field>
      <Field label="Robot type" hint="Only robots of this type get its missions.">
        <select style={field} value={workflow.robot_type ?? ''} onChange={(e) => onWorkflow({ robot_type: e.target.value || null })}>
          <option value="">Any</option>
          {[...new Set([...robotTypes, workflow.robot_type].filter(Boolean))].sort().map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </Field>
      <Choice label="Default priority" value={workflow.priority} choices={PRIORITIES.map((v) => [v, String(v)])} onChange={(priority) => onWorkflow({ priority })} />
      {problems.size > 0 ? (
        <div className="wf-notes" style={{ '--c': 'var(--danger)' }}>
          <span style={{ color: 'var(--text-h)', fontWeight: 600 }}>{problems.size} skill{problems.size === 1 ? ' needs' : 's need'} attention</span>
          {[...problems].map(([id, list]) => (
            <button key={id} className="wf-problem" onClick={() => onSelect(id)}>{SKILLS[findBlock(workflow.blocks, id).type].name}: {list[0]}</button>
          ))}
        </div>
      ) : workflow.blocks.length > 0 && <Notes items={['Every skill is set up.']} tone="var(--success)" icon={CheckIcon} />}
      <Notes items={notices} tone="var(--info)" icon={InfoIcon} />
      {paste && <div>{paste}</div>}
      <p className="wf-help">Click a skill to set it up. Ctrl+C copies it, Ctrl+V pastes it below the selected skill, also in another workflow. Delete removes it, Ctrl+Z undoes.</p>
    </aside>
  )
}
