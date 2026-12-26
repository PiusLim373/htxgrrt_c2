import { walk } from '../../lib/wfBlocks'
import { SkillIcon } from './SkillIcon'

const MAX_ICONS = 14

// The picture on a workflow's card: the icons of its skills, in order
export function SkillStrip({ blocks }) {
  const list = []
  walk(blocks, (b) => list.push(b))
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexWrap: 'wrap', gap: 5, alignContent: 'center', justifyContent: 'center', padding: 12 }}>
      {list.slice(0, MAX_ICONS).map((b) => <SkillIcon key={b.id} type={b.type} off={b.p.on === false} size={26} />)}
      {list.length > MAX_ICONS && <span style={{ fontSize: 11, alignSelf: 'center' }}>+{list.length - MAX_ICONS}</span>}
      {!list.length && <span style={{ fontSize: 11.5, color: 'var(--text-dim)', alignSelf: 'center' }}>No skills yet</span>}
    </div>
  )
}
