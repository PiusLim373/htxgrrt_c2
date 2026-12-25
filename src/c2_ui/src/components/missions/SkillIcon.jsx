// A skill's icon in its group's colour. Same grid and stroke as ui/Icons.
import { SKILLS } from '../../lib/wfBlocks'

const PATHS = {
  repeat: <><path d="m17 2 4 4-4 4" /><path d="M3 11V9a3 3 0 0 1 3-3h15" /><path d="m7 22-4-4 4-4" /><path d="M21 13v2a3 3 0 0 1-3 3H3" /></>,
  wait: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  ask: <><path d="M21 12a8 8 0 0 1-12 7l-5 1 1-4a8 8 0 1 1 16-4z" /><path d="M12 8v4M12 15h.01" /></>,
  notify: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" /></>,
  goto: <><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z" /><circle cx="12" cy="10" r="2" /></>,
  photos: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="m8 7 2-3h4l2 3" /><circle cx="12" cy="13" r="3.5" /></>,
  va: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  sound: <><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12" /></>,
}

export const skillColor = (type) => `var(--skill-${SKILLS[type].group})`

export function SkillIcon({ type, off = false, size = 26 }) {
  const color = skillColor(type)
  return (
    <span
      style={{
        width: size, height: size, borderRadius: size * 0.24, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color, background: `color-mix(in srgb, ${color} 18%, transparent)`,
      }}
    >
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {PATHS[type]}
        {off && <path d="m4 4 16 16" />}
      </svg>
    </span>
  )
}
