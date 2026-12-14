import { useEffect, useState } from 'react'

// Robots as c2_fleet sees them (/api/fleet/ws pushes the registry snapshot): robot_id,
// robot_info, ui_url, rosbridge_url, online (status newer than 3 s), status (RobotMainStatus).
const RETRY_MS = 2000

export function useFleet() {
  const [robots, setRobots] = useState([])
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    let ws = null
    let timer = null
    let stopped = false
    const open = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${scheme}://${window.location.host}/api/fleet/ws`)
      ws.onopen = () => setConnected(true)
      ws.onmessage = (e) => {
        try { setRobots(JSON.parse(e.data).robots ?? []) } catch { /* keep the last list */ }
      }
      ws.onclose = () => {
        setConnected(false)
        if (!stopped) timer = setTimeout(open, RETRY_MS)
      }
    }
    open()
    return () => { stopped = true; clearTimeout(timer); ws?.close() }
  }, [])

  return { robots, connected }
}

// One robot until phase 4 brings a selector: the first one C2 knows.
export function pickRobot(robots) {
  return robots[0] ?? null
}
