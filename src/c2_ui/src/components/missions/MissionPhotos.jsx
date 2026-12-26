import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { DETECT } from '../../lib/wfBlocks'
import { Modal } from '../ui/Modal'

export const photoUrl = (missionId, file) => `/api/route-photos/${missionId}/file/${encodeURIComponent(file)}`
const clock = (sec) => new Date(sec * 1000).toLocaleTimeString('en-GB')

// The files C2 has of a mission: { key of a shot or an incident: { snapshots: [file] } }
export function useMissionPhotos({ mission_id: id, shots, anomalies, uploaded }) {
  const [index, setIndex] = useState({})
  const count = uploaded ? uploaded.length : shots.length
  const any = shots.length + anomalies.length > 0
  useEffect(() => {
    if (any) api(`/api/route-photos/${id}`).then(setIndex).catch(() => {})
  }, [id, count, any])
  return index
}

function Photo({ missionId, file, title }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="ms-photo" title={title} aria-label={`Photo: ${title}`} onClick={() => setOpen(true)}>
        <img src={photoUrl(missionId, file)} alt="" loading="lazy" />
      </button>
      <Modal open={open} title={title} width={900} onClose={() => setOpen(false)}>
        <img src={photoUrl(missionId, file)} alt={title} style={{ width: '100%', borderRadius: 6 }} />
      </Modal>
    </>
  )
}

// The photos a mission took, newest first; click one to see it large.
export function MissionPhotos({ mission: m, photos }) {
  const list = [...m.shots].reverse().flatMap((s) => (photos[s.key]?.snapshots ?? []).map((file) => ({ file, title: `${s.place || 'On the way'}, ${clock(s.at)}` })))
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
      {list.map((p) => <Photo key={p.file} missionId={m.mission_id} file={p.file} title={p.title} />)}
    </div>
  )
}

// What video analytics found, newest first, each with its picture.
export function Anomalies({ mission: m, photos }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {[...m.anomalies].reverse().map((a) => {
        const name = DETECT[a.kind] ?? a.kind
        const file = photos[a.image]?.snapshots[0]
        return (
          <div key={a.n} className="ms-anomaly">
            {file ? <Photo missionId={m.mission_id} file={file} title={`${name}, ${clock(a.at)}`} />
              : <span className="ms-nophoto">{a.image ? 'Not received yet' : 'No picture'}</span>}
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', color: 'var(--text-h)', fontWeight: 600 }}>{name}</span>
              <span style={{ display: 'block', overflowWrap: 'anywhere' }}>{a.place || 'Place not known'}</span>
              <span className="val-mono" style={{ color: 'var(--text-dim)' }}>{clock(a.at)}</span>
            </span>
          </div>
        )
      })}
    </div>
  )
}
