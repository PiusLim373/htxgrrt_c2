import { useEffect, useState } from 'react'
import { Btn, Card, Page, Segmented, fieldStyle } from '../ui/Page'
import { MoonIcon, SunIcon } from '../ui/Icons'
import { logsMeta, readAutoReturn, setAutoReturn, setLogRetention } from '../../services/fleetApi'

const THEMES = [
  { id: 'dark', label: 'Dark', icon: MoonIcon },
  { id: 'light', label: 'Light', icon: SunIcon },
]
const ON_OFF = [{ id: true, label: 'On' }, { id: false, label: 'Off' }]
const RETENTION_PRESETS = [7, 30, 90, 365]

function Row({ label, hint, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 220 }}>
        <span style={{ fontSize: 12.5, color: 'var(--text-h)' }}>{label}</span>
        {hint && <span style={{ fontSize: 11.5, color: 'var(--text-dim)', lineHeight: 1.4 }}>{hint}</span>}
      </div>
      {children}
    </div>
  )
}

// How long C2 keeps its event log (c2_fleet deletes older entries itself).
function Retention() {
  const [saved, setSaved] = useState(null)
  const [days, setDays] = useState('')
  const [state, setState] = useState({ busy: false, error: '', done: false })

  useEffect(() => {
    logsMeta()
      .then((m) => { setSaved(m.retention_days); setDays(String(m.retention_days)) })
      .catch((err) => setState((s) => ({ ...s, error: `Log settings unavailable: ${err.message}` })))
  }, [])

  const n = Number(days)
  const valid = Number.isInteger(n) && n >= 1 && n <= 3650
  const save = async () => {
    setState({ busy: true, error: '', done: false })
    try {
      const out = await setLogRetention(n)
      setSaved(out.retention_days)
      setState({ busy: false, error: '', done: true })
    } catch (err) {
      setState({ busy: false, error: err.message, done: false })
    }
  }

  return (
    <Row label="Keep logs for" hint="Older entries are deleted automatically.">
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {RETENTION_PRESETS.map((d) => (
          <Btn key={d} small primary={String(d) === days} onClick={() => { setDays(String(d)); setState((s) => ({ ...s, done: false })) }}>
            {d === 365 ? '1 year' : `${d} days`}
          </Btn>
        ))}
        <input
          aria-label="Days to keep logs"
          value={days}
          onChange={(e) => { setDays(e.target.value.replace(/\D/g, '')); setState((s) => ({ ...s, done: false })) }}
          className="val-mono"
          style={{ ...fieldStyle, width: 64, textAlign: 'right' }}
        />
        <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>days</span>
        <Btn primary disabled={!valid || state.busy || n === saved} onClick={save}>{state.busy ? 'Saving…' : 'Save'}</Btn>
      </div>
      {(state.error || state.done || (days && !valid)) && (
        <span style={{ flexBasis: '100%', fontSize: 11.5, color: state.done ? 'var(--success)' : 'var(--danger)' }}>
          {state.error || (state.done ? `Logs are kept for ${saved} days.` : 'Pick 1 to 3650 days.')}
        </span>
      )}
    </Row>
  )
}

// Robots go to the nearest free charger once their mission is over (c2_fleet returns.py)
function AutoReturn() {
  const [on, setOn] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { readAutoReturn().then((r) => setOn(r.enabled)).catch((err) => setError(`Setting unavailable: ${err.message}`)) }, [])
  const change = (enabled) => {
    setError('')
    setAutoReturn(enabled).then((r) => setOn(r.enabled)).catch((err) => setError(`Not saved: ${err.message}`))
  }
  return (
    <Row label="Return to a charger after a mission" hint="Robots go to the nearest free charger when a mission completes or is cancelled. Cancel the route back, or send the robot somewhere else, and it stays there.">
      <Segmented label="Return to a charger after a mission" value={on} options={ON_OFF} onChange={change} />
      {error && <span role="alert" style={{ flexBasis: '100%', fontSize: 11.5, color: 'var(--danger)' }}>{error}</span>}
    </Row>
  )
}

export function SettingsPage({ theme, onTheme }) {
  return (
    <Page guide="settings.page" title="Settings" subtitle="How C2 looks and what it keeps. Robots are managed on the Fleet page." width={820}>
      <Card title="Appearance">
        <Row label="Theme" hint="Applies to this browser only.">
          <Segmented label="Theme" value={theme} options={THEMES} onChange={onTheme} />
        </Row>
      </Card>
      <Card title="Robots">
        <AutoReturn />
      </Card>
      <Card title="Logs">
        <Retention />
      </Card>
    </Page>
  )
}
