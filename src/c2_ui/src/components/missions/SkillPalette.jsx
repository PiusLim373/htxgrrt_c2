import { GROUPS, SKILLS } from '../../lib/wfBlocks'
import { SkillIcon } from './SkillIcon'

// The skills to drag into the flow, by group.
export function SkillPalette({ begin, onAdd }) {
  return (
    <aside data-guide="wf.skills" className="wf-side" style={{ width: 218, borderRight: '1px solid var(--border)' }} aria-label="Skills">
      <div className="wf-side-title">Skills</div>
      {GROUPS.map((g) => (
        <section key={g.id} className="wf-group" style={{ '--c': `var(--skill-${g.id})` }}>
          <h3>{g.label}</h3>
          {Object.entries(SKILLS).filter(([, s]) => s.group === g.id).map(([type, s]) => (
            <div
              key={type}
              className="wf-skill"
              role="button"
              tabIndex={0}
              title="Drag into the flow, or double-click to add at the end"
              onPointerDown={(e) => begin(e, { type })}
              onDoubleClick={() => onAdd(type)}
              onKeyDown={(e) => { if (e.key === 'Enter') onAdd(type) }}
            >
              <SkillIcon type={type} size={22} />{s.name}
            </div>
          ))}
        </section>
      ))}
      <p className="wf-help">Drag a skill into the flow, or double-click it to add it at the end.</p>
    </aside>
  )
}
