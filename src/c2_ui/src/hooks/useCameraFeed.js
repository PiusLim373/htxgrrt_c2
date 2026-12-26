import { useEffect, useRef, useState } from 'react'
import { watchCamera } from '../services/cameras'

const CHECK_MS = 500

// Draws a robot's camera on canvasRef. state: waiting (no picture yet), live, or lost (the last
// picture stays); why: the reason when known; size: the picture's own.
export function useCameraFeed(robot, camera, fps) {
  const canvasRef = useRef(null)
  const [feed, setFeed] = useState({ state: 'waiting', why: '' })
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    let stopped = false
    let busy = false
    let next = null      // the newest picture that came while one was being decoded
    let last = Date.now()
    const patience = Math.max(3000, 3000 / fps)
    const lose = (why) => setFeed((f) => (f.state === 'lost' && (!why || f.why === why) ? f : { state: 'lost', why }))

    const draw = async (picture) => {
      if (busy) { next = picture; return }
      busy = true
      try {
        const img = await createImageBitmap(picture)
        const canvas = canvasRef.current
        if (!stopped && canvas) {
          if (canvas.width !== img.width || canvas.height !== img.height) {
            canvas.width = img.width
            canvas.height = img.height
          }
          canvas.getContext('2d').drawImage(img, 0, 0)
          last = Date.now()
          setSize((s) => (s.width === img.width && s.height === img.height ? s : { width: img.width, height: img.height }))
          setFeed((f) => (f.state === 'live' ? f : { state: 'live', why: '' }))
        }
        img.close()
      } catch { /* a broken picture: the next one comes */ }
      busy = false
      if (next && !stopped) { const p = next; next = null; draw(p) }
    }

    const stop = watchCamera(robot, camera, fps, draw, lose)
    const timer = setInterval(() => {
      if (document.hidden) last = Date.now()       // nothing is sent to a hidden page
      else if (Date.now() - last > patience) lose('')
    }, CHECK_MS)
    return () => { stopped = true; stop(); clearInterval(timer) }
  }, [robot, camera, fps])

  return { canvasRef, ...feed, size }
}
