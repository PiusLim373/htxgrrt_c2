import { Page } from '../ui/Page'
import { FlagIcon } from '../ui/Icons'

export function MissionsPage() {
  return (
    <Page title="Missions and Tasks" subtitle="Plan missions and give robots tasks.">
      <div
        className="panel"
        style={{
          borderRadius: 8, padding: '56px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
          textAlign: 'center', borderStyle: 'dashed',
        }}
      >
        <span style={{ color: 'var(--accent-bright)' }}><FlagIcon size={36} /></span>
        <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-h)' }}>Coming soon</span>
        <span style={{ fontSize: 12.5, color: 'var(--text-dim)', maxWidth: 420, lineHeight: 1.6 }}>
          Missions and tasks are not ready yet. Until then, send robots to points from the Home page.
        </span>
      </div>
    </Page>
  )
}
