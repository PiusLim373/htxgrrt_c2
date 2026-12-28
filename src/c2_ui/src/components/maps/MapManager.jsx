import { useCallback, useEffect, useState } from 'react'
import { ImportMapModal } from '../ImportMapModal'
import { MapEditorModal } from '../ui/MapEditorModal'
import { ConfirmModal } from '../ui/Modal'
import { RenameModal } from './RenameModal'
import { UploadMapModal } from './UploadMapModal'
import { ago, cell, head, small, when } from './table'
import { Card, CardGrid, useViewMode } from './CardGrid'
import { MapThumb } from './Thumbs'
import { api } from '../../lib/api'
import { imageToCells, loadMapImage } from '../../lib/gridCodec'
import { newestFirst } from '../../lib/dates'

// C2's maps: import from a robot, upload, edit (Save keeps the map_id), rename, download, delete.
// onEditing(bool): the editor opened or closed (the page hides its tabs meanwhile)
export function MapManager({ onEditing }) {
  const [maps, setMaps] = useState(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [renaming, setRenaming] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [editor, setEditor] = useState(null)
  const [opening, setOpening] = useState(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    api('/api/maps2d').then((list) => setMaps(newestFirst(list))).catch((err) => setError(`Could not read the maps: ${err.message}`))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  async function openEditor(m) {
    setOpening(m.map_id); setError('')
    try {
      const img = await loadMapImage(m.map_id)
      const { cells, width, height } = imageToCells(img)
      setEditor({
        source: {
          cells, width, height, resolution: m.resolution ?? 0.05, origin: m.origin ?? [0, 0, 0],
          mapId: m.map_id, name: m.name || null, readOnly: false,
        },
      })
    } catch (err) {
      setError(`Could not open ${m.name}: ${err.message}`)
    } finally {
      setOpening(null)
    }
  }

  // dest.mapId null = Save as (a new map_id)
  async function saveFromEditor(dest, blob, meta) {
    const form = new FormData()
    form.append('png', blob, 'map.png')
    form.append('meta', JSON.stringify(meta))
    let saved
    if (dest.mapId) {
      saved = await api(`/api/maps2d/${dest.mapId}/image`, { method: 'PUT', form })
    } else {
      form.append('name', dest.name)
      saved = await api('/api/maps2d', { method: 'POST', form })
    }
    refresh()
    return saved
  }

  const remove = async () => {
    setBusy(true); setError('')
    try {
      await api(`/api/maps2d/${removing.map_id}`, { method: 'DELETE' })
      setRemoving(null)
      refresh()
    } catch (err) {
      setError(err.message)
      setRemoving(null)
    } finally {
      setBusy(false)
    }
  }

  const names = (maps ?? []).map((m) => m.name)
  const { view, size, setSize, controls: viewToggle } = useViewMode('htxgrrt.c2.mapsView')
  useEffect(() => { onEditing?.(Boolean(editor)) }, [editor, onEditing])
  useEffect(() => () => onEditing?.(false), [onEditing])
  if (editor) {
    return (
      <MapEditorModal
        open
        inline
        source={editor.source}
        existingNames={names}
        onSave={saveFromEditor}
        onClose={() => { setEditor(null); refresh() }}
      />
    )
  }

  return (
    <div className="panel" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header">
        <span>MAP MANAGER · {maps?.length ?? '…'}</span>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {viewToggle}
          <button data-guide="maps.import" className="btn-icon" style={small} onClick={() => setImporting(true)}>⇩ Import from robot</button>
          <button className="btn-icon" style={small} onClick={() => setUploading(true)}>⇪ Upload</button>
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12 }}>
        {error && <div style={{ marginBottom: 8, fontSize: 12, color: '#F87171' }}>{error}</div>}
        {maps && maps.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>No maps in C2 yet: import one from a robot or upload one.</div>
        )}
        {maps && maps.length > 0 && view === 'icons' && (
          <CardGrid size={size} onSize={setSize}>
            {maps.map((m) => {
              const used = m.used_by ?? []
              const res = m.resolution ?? 0.05
              const size = m.width && m.height ? `${(m.width * res).toFixed(1)} × ${(m.height * res).toFixed(1)} m` : ''
              return (
                <Card
                  key={m.map_id}
                  thumb={<MapThumb mapId={m.map_id} />}
                  title={m.name || m.map_id.slice(0, 8)}
                  subtitle={[size, used.length ? `used by ${used.length} graph${used.length === 1 ? '' : 's'}` : 'not used', ago(m.created_at)].filter(Boolean).join(' · ')}
                  onOpen={() => { if (opening !== m.map_id) openEditor(m) }}
                  openHint={`Edit ${m.name || m.map_id}${used.length ? ` · used by ${used.join(', ')}` : ''}`}
                  menu={[
                    { label: opening === m.map_id ? 'Opening…' : 'Edit map', onClick: () => openEditor(m), disabled: opening === m.map_id },
                    { label: 'Rename', onClick: () => setRenaming(m) },
                    { label: 'Download png', href: `/api/c2maps/${m.map_id}.png`, download: `${m.name || m.map_id}.png` },
                    { label: 'Download yaml', href: `/api/c2maps/${m.map_id}.yaml`, download: `${m.name || m.map_id}.yaml` },
                    {
                      label: 'Delete', onClick: () => setRemoving(m), danger: true, disabled: used.length > 0,
                      title: used.length ? `Used by ${used.join(', ')}: remove it from those graphs first` : undefined,
                    },
                  ]}
                />
              )
            })}
          </CardGrid>
        )}
        {maps && maps.length > 0 && view === 'list' && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>{['NAME', 'MAP ID', 'SIZE', 'RESOLUTION', 'USED BY', 'CREATED', ''].map((h) => <th key={h} style={head}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {maps.map((m) => {
                const used = m.used_by ?? []
                return (
                  <tr key={m.map_id}>
                    <td style={{ ...cell, color: 'var(--text-h)' }} className="val-mono">{m.name || '—'}</td>
                    <td style={{ ...cell, color: 'var(--text-dim)' }} className="val-mono" title={m.map_id}>{m.map_id.slice(0, 8)}</td>
                    <td style={cell} className="val-mono">{m.width}×{m.height} px</td>
                    <td style={cell} className="val-mono">{m.resolution} m</td>
                    <td style={cell}>{used.length ? used.join(', ') : <span style={{ color: 'var(--text-dim)' }}>—</span>}</td>
                    <td style={cell}>{when(m.created_at)}</td>
                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-flex', gap: 5 }}>
                        <button className="btn-icon" style={small} disabled={opening === m.map_id} onClick={() => openEditor(m)}>✎ Edit</button>
                        <button className="btn-icon" style={small} onClick={() => setRenaming(m)}>Rename</button>
                        <a className="btn-icon" style={{ ...small, textDecoration: 'none' }} href={`/api/c2maps/${m.map_id}.png`} download={`${m.name || m.map_id}.png`}>png</a>
                        <a className="btn-icon" style={{ ...small, textDecoration: 'none' }} href={`/api/c2maps/${m.map_id}.yaml`} download={`${m.name || m.map_id}.yaml`}>yaml</a>
                        <button
                          className="btn-icon"
                          style={small}
                          disabled={used.length > 0}
                          title={used.length ? `Used by ${used.join(', ')}: remove it from those graphs first` : undefined}
                          onClick={() => setRemoving(m)}
                        >
                          Delete
                        </button>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <ImportMapModal open={importing} onClose={() => setImporting(false)} onImported={refresh} />
      <UploadMapModal open={uploading} onClose={() => setUploading(false)} onUploaded={refresh} />
      <RenameModal
        open={Boolean(renaming)}
        title="RENAME MAP"
        current={renaming?.name}
        taken={names}
        onClose={() => setRenaming(null)}
        onSave={async (name) => { await api(`/api/maps2d/${renaming.map_id}`, { method: 'PATCH', json: { name } }); refresh() }}
      />
      <ConfirmModal
        open={Boolean(removing)}
        title="DELETE MAP"
        danger
        busy={busy}
        confirmLabel="Delete"
        body={`Delete ${removing?.name} (${removing?.map_id.slice(0, 8)}) from C2? Its png and yaml are removed.`}
        onCancel={() => setRemoving(null)}
        onConfirm={remove}
      />
    </div>
  )
}
