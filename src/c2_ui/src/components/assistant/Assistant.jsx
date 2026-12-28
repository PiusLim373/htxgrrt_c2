import { useCallback, useState } from 'react'
import { useAssistant } from '../../hooks/useAssistant'
import { ChatPanel } from './ChatPanel'
import { GuideOverlay } from './GuideOverlay'

// The chat and its on-screen guides. It stays mounted, so the conversation outlives a page change
// and a closed panel. During a guide the panel makes way, and comes back after it.
export function Assistant({ open, onOpen, screenNow, onCamera, onOpenMission }) {
  const [guide, setGuide] = useState(null)   // { guide, id: its message, n: a fresh start each time }
  const startGuide = useCallback((g, id) => { setGuide({ guide: g, id, n: Date.now() }); onOpen(false) }, [onOpen])
  const chat = useAssistant({ screenNow, onGuide: startGuide, onCamera })
  const endGuide = (finished, step) => {
    const { guide: g, id } = guide
    chat.note(id, finished ? `The user finished the guide "${g.title}".` : `The user ended the guide "${g.title}" at step ${step} of ${g.steps.length}.`)
    setGuide(null)
    onOpen(true)
  }
  return (
    <>
      {open && <ChatPanel chat={chat} onClose={() => onOpen(false)} onGuide={startGuide} onOpenMission={onOpenMission} />}
      {guide && <GuideOverlay key={guide.n} guide={guide.guide} onEnd={endGuide} />}
    </>
  )
}
