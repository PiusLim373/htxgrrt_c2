import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ConfirmModal } from '../ui/Modal'
import { SaveIcon } from '../ui/Icons'
import { UnsavedModal } from '../ui/UnsavedModal'
import { useBlockDrag } from '../../hooks/useBlockDrag'
import { confirmLeave, setLeaveGuard } from '../../lib/leaveGuard'
import { change, redo, replace, startHistory, undo } from '../../lib/history'
import { reveal, startView } from '../../lib/flowView'
import { copySkill, copiedSkill } from '../../lib/wfClipboard'
import { SKILLS, findBlock, pasteBlock, placeBlock, removeBlock, updateBlock } from '../../lib/wfBlocks'
import { destinations, lostPins, notices, problems } from '../../lib/wfCheck'
import { FLOW_W, FlowCanvas } from './FlowCanvas'
import { SkillIcon } from './SkillIcon'
import { SkillPalette } from './SkillPalette'
import { SkillSettings } from './SkillSettings'

const FLASH_MS = 900
const isTyping = (t) => Boolean(t) && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
const content = ({ name, graph_id, priority, robot_type, blocks }) => JSON.stringify([name, graph_id, priority, robot_type ?? null, blocks])

// Builds one workflow. Changes stay here until Save, as in the Graph Editor.
// onSave(workflow): throws when C2 refuses.
export function WorkflowEditor({ initial, isNew, graphs, robotTypes, activeGraphId, onSave, onClose }) {
  const [history, setHistory] = useState(() => startHistory(initial))
  const wf = history.value
  const [saved, setSaved] = useState(isNew ? null : initial)
  const [selected, setSelected] = useState(null)
  const [flashId, setFlashId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [askLeave, setAskLeave] = useState(null)
  const [askGraph, setAskGraph] = useState(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const canvasRef = useRef(null)
  const flowRef = useRef(null)
  const [revealId, setRevealId] = useState(null)

  const graph = graphs.find((g) => g.id === wf.graph_id) ?? null
  const places = useMemo(() => destinations(graph), [graph])
  const names = useMemo(() => new Map(places.map((d) => [d.id, d.name])), [places])
  const bad = useMemo(() => problems(wf, graph), [wf, graph])
  const dirty = !saved || content(saved) !== content(wf)
  // A new workflow nobody touched yet can be left without asking
  const worthAsking = dirty && !(isNew && !saved && content(wf) === content(initial))
  const nameOk = Boolean(wf.name.trim())
  const empty = !wf.blocks.length   // not saved until it has a skill
  // An undo can take the selected skill away
  const selectedId = selected && findBlock(wf.blocks, selected) ? selected : null

  // edit(workflow) -> the changed workflow. key: joins quick changes of one field into one undo step
  const mutate = useCallback((edit, key) => setHistory((h) => change(h, edit(h.value), { key })), [])
  const setBlocks = useCallback((edit, key) => mutate((w) => ({ ...w, blocks: edit(w.blocks) }), key), [mutate])
  const remove = useCallback((id) => setBlocks((blocks) => removeBlock(blocks, id)), [setBlocks])

  const land = (item, slot, stays) => {
    const placed = stays ? { id: item.id } : placeBlock(wf.blocks, item, slot)
    if (!placed.id) return
    if (!stays) setBlocks(() => placed.blocks)
    setSelected(placed.id)
    setFlashId(placed.id)
    setRevealId(placed.id)
  }
  // Kept in the browser, so a skill can be pasted into another workflow
  const [copied, setCopied] = useState(copiedSkill)
  const copy = useCallback((id) => setCopied(copySkill(findBlock(wf.blocks, id))), [wf.blocks])
  const paste = useCallback(() => {
    const block = copiedSkill()
    if (!block) return
    const placed = pasteBlock(wf.blocks, block, selectedId)
    setBlocks(() => placed.blocks)
    setSelected(placed.id); setFlashId(placed.id); setRevealId(placed.id)
  }, [wf.blocks, selectedId, setBlocks])
  const { drag, begin } = useBlockDrag({
    canvasRef, flowRef, blocks: wf.blocks, setView,
    onTap: (item) => { if (item.id) setSelected(item.id) },
    onDrop: land,
  })
  useEffect(() => {
    if (!flashId) return undefined
    const t = setTimeout(() => setFlashId(null), FLASH_MS)
    return () => clearTimeout(t)
  }, [flashId])

  const canvasSize = () => ({ width: canvasRef.current.clientWidth, height: canvasRef.current.clientHeight })
  useLayoutEffect(() => { setView(startView({ width: FLOW_W, height: flowRef.current.offsetHeight }, canvasSize())) }, [])
  useLayoutEffect(() => {
    if (!revealId) return
    setRevealId(null)
    const el = flowRef.current.querySelector(`[data-block="${revealId}"]`)
    if (!el) return
    const r = el.getBoundingClientRect()
    const box = canvasRef.current.getBoundingClientRect()
    setView((v) => {
      const flow = (px, origin, at) => (px - origin - at) / v.scale
      return reveal(v, {
        left: flow(r.left, box.left, v.x), right: flow(r.right, box.left, v.x), top: flow(r.top, box.top, v.y), bottom: flow(r.bottom, box.top, v.y),
      }, canvasSize())
    })
  }, [revealId])

  // -- save / discard / leave ---------------------------------------------
  const saveNow = useCallback(async () => {
    if (empty) return false
    if (!nameOk) { setError('Give the workflow a name first.'); return false }
    setSaving(true); setError('')
    // The names as they are now, to still name a waypoint after it is deleted
    let blocks = wf.blocks
    const refresh = (list) => list.forEach((b) => {
      if (b.type === 'goto' && names.has(b.p.pin) && names.get(b.p.pin) !== b.p.pin_name) blocks = updateBlock(blocks, b.id, { pin_name: names.get(b.p.pin) })
      if (b.blocks) refresh(b.blocks)
    })
    refresh(wf.blocks)
    const next = { ...wf, name: wf.name.trim(), blocks }
    try {
      await onSave(next)
      setHistory((h) => (h.value === wf ? replace(h, next) : h))
      setSaved(next)
      return true
    } catch (err) {
      setError(`Not saved: ${err.message}`)
      return false
    } finally { setSaving(false) }
  }, [wf, names, nameOk, empty, onSave])
  const discard = () => { setError(''); if (saved) setHistory((h) => change(h, saved)); else onClose() }

  useEffect(() => {
    if (!worthAsking) return undefined
    setLeaveGuard((proceed) => setAskLeave({ proceed }))
    const onUnload = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onUnload)
    return () => { setLeaveGuard(null); window.removeEventListener('beforeunload', onUnload) }
  }, [worthAsking])
  const leave = () => { const { proceed } = askLeave; setAskLeave(null); proceed() }

  // -- keyboard ------------------------------------------------------------
  const asking = Boolean(askLeave || askGraph)
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === 's') { e.preventDefault(); if (dirty && !saving && !asking) saveNow(); return }
      if (asking || isTyping(e.target)) return
      if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); setHistory(redo) }
      else if (mod && key === 'z') { e.preventDefault(); setHistory(undo) }
      else if (mod && key === 'c' && selectedId && !window.getSelection().toString()) { e.preventDefault(); copy(selectedId) }
      else if (mod && key === 'v') { e.preventDefault(); paste() }
      else if (e.key === 'Escape') setSelected(null)
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) { e.preventDefault(); remove(selectedId) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dirty, saving, asking, saveNow, selectedId, remove, copy, paste])

  const setGraph = (id) => mutate((w) => ({ ...w, graph_id: id }))
  const pickGraph = (id) => {
    const lost = lostPins(wf, graphs.find((g) => g.id === id))
    if (lost) setAskGraph({ id, lost, name: graphs.find((g) => g.id === id).name })
    else setGraph(id)
  }
  const dragged = drag && (drag.item.type ?? findBlock(wf.blocks, drag.item.id)?.type)

  return (
    <div className="panel" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div className="panel-header" style={{ gap: 10 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <button className="btn-icon" style={{ fontSize: 11, padding: '2px 10px', textTransform: 'none', letterSpacing: 0 }} onClick={() => confirmLeave(onClose)}>← All workflows</button>
          <span>WORKFLOW EDITOR</span>
          <span className="c2-ellipsis" style={{ color: 'var(--text-h)', fontSize: 12, textTransform: 'none', letterSpacing: 0 }}>{wf.name}</span>
        </span>
        <span className="c2-ellipsis" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 11 }}>{graph ? `Graph: ${graph.name}` : 'Graph deleted'}</span>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <SkillPalette begin={begin} onAdd={(type) => land({ type }, { parent: null, index: wf.blocks.length }, false)} />
        <FlowCanvas
          canvasRef={canvasRef} flowRef={flowRef} view={view} onView={setView} blocks={wf.blocks} names={names} problems={bad}
          selectedId={selectedId} flashId={flashId} drag={drag} begin={begin} onSelect={setSelected} onRemove={remove}
        />
        <SkillSettings
          workflow={wf} graphs={graphs} robotTypes={robotTypes} activeGraphId={activeGraphId} places={places} problems={bad} notices={notices(wf)} selectedId={selectedId}
          onSelect={(id) => { setSelected(id); setRevealId(id) }}
          onBlock={(id, patch) => setBlocks((blocks) => updateBlock(blocks, id, patch), `${id}.${Object.keys(patch)[0]}`)}
          onWorkflow={(patch, key) => mutate((w) => ({ ...w, ...patch }), key)}
          onGraph={pickGraph}
          onRemove={remove} onCopy={copy} onPaste={paste} copied={copied}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, padding: '6px 10px', borderTop: '1px solid var(--border)' }}>
        {error && <span role="alert" style={{ fontSize: 11, color: 'var(--danger)', marginRight: 'auto' }}>{error}</span>}
        <span className="val-mono" style={{ fontSize: 11, color: dirty ? 'var(--warning)' : 'var(--text-dim)' }}>
          {saving ? 'Saving…' : dirty ? `● Unsaved changes${empty ? ': add a skill to save' : ''}` : 'All changes saved'}
        </span>
        <button className="btn-icon" style={{ fontSize: 11, padding: '5px 12px' }} disabled={!saved || !dirty || saving} onClick={discard} title="Back to the last saved version">Discard</button>
        <button
          className="btn-icon"
          style={{
            fontSize: 11, padding: '5px 14px', display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600,
            ...(dirty && !empty && { borderColor: 'var(--accent-bright)', background: 'var(--accent-bright)', color: '#fff' }),
          }}
          data-guide="wf.save"
          disabled={!dirty || empty || saving}
          onClick={saveNow}
          title={empty ? 'Add at least one skill first' : 'Save (Ctrl+S)'}
        >
          <SaveIcon size={13} />Save
        </button>
      </div>

      {drag && (
        <div className={`wf-ghost${drag.slot ? '' : ' wf-ghost-no'}`} style={{ left: drag.x + 12, top: drag.y + 10 }}>
          <SkillIcon type={dragged} size={22} />
          <span>
            <b>{SKILLS[dragged].name}</b>
            {!drag.slot && <span className="wf-ghost-why">{drag.problem ?? 'Can’t drop here'}</span>}
          </span>
        </div>
      )}
      <UnsavedModal
        open={Boolean(askLeave)} name={wf.name.trim() || 'This workflow'} busy={saving} error={askLeave ? error : ''}
        saveBlock={empty ? 'A workflow needs at least one skill to be saved.' : ''}
        onSave={async () => { if (await saveNow()) leave() }} onDiscard={leave} onStay={() => setAskLeave(null)}
      />
      <ConfirmModal
        open={Boolean(askGraph)}
        title="CHANGE GRAPH"
        confirmLabel="Change graph"
        body={askGraph ? `${askGraph.lost} waypoint${askGraph.lost === 1 ? ' is' : 's are'} not on ${askGraph.name}. ${askGraph.lost === 1 ? 'Its skill' : 'Their skills'} will ask for a new one.` : ''}
        onCancel={() => setAskGraph(null)}
        onConfirm={() => { setGraph(askGraph.id); setAskGraph(null) }}
      />
    </div>
  )
}
