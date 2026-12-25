import { fieldStyle } from '../ui/Page'

const TYPE_LABEL = { action: 'POIs', home: 'Homes', charger: 'Chargers', staging: 'Staging' }
export const field = { ...fieldStyle, width: '100%' }

export const Field = ({ label, hint, bad, children }) => (
  <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: 'var(--text-dim)' }}>
    {label}
    {children}
    {hint && <span style={{ lineHeight: 1.5, color: bad ? 'var(--danger)' : undefined }}>{hint}</span>}
  </label>
)

// places: destinations(graph). onChange({ pin, pin_name })
export function WaypointSelect({ p, places, label, onChange }) {
  const lost = p.pin && !places.some((d) => d.id === p.pin)
  return (
    <select
      aria-label={label}
      style={{ ...field, ...((lost || !p.pin) && { borderColor: 'var(--danger)' }) }}
      value={p.pin ?? ''}
      onChange={(e) => onChange({ pin: e.target.value, pin_name: places.find((d) => d.id === e.target.value).name })}
    >
      {!p.pin && <option value="" disabled>Choose a waypoint</option>}
      {lost && <option value={p.pin} disabled>{p.pin_name || 'Waypoint'} (missing)</option>}
      {Object.entries(TYPE_LABEL).map(([type, label]) => {
        const own = places.filter((d) => d.type === type)
        return own.length > 0 && <optgroup key={type} label={label}>{own.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>
      })}
    </select>
  )
}
