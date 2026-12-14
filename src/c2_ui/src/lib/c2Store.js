
async function asJson(res) {
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).error ?? '' } catch {}
    throw new Error(detail || `HTTP ${res.status}`)
  }
  return res.json()
}

export function listGraphs() {
  return fetch('/api/c2/graphs').then(asJson)
}

export function saveGraph(graph, { keepalive = false } = {}) {
  return fetch(`/api/c2/graphs/${encodeURIComponent(graph.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: graph.name,
      maps: graph.maps,
      rotations: graph.rotations ?? {},
      hiddenPois: graph.hiddenPois ?? [],
      alignments: graph.alignments ?? {},
      pins: graph.pins,
      links: graph.links ?? [],
    }),
    keepalive,
  }).then(asJson)
}

// -- Photos of a route's own Points of Interest --------------------------------
// Taken by c2_fleet through the robot's cameras (on arrival or by hand); c2_ui serves them.

export const routePhotoUrl = (routeId, file) =>
  `/api/route-photos/${encodeURIComponent(routeId)}/file/${encodeURIComponent(file)}`

export function listRoutePhotos(routeId) {
  return fetch(`/api/route-photos/${encodeURIComponent(routeId)}`).then(asJson)
}

// A route's own POIs with their photos attached as `poi`, like mapping POIs carry theirs,
// so the hover card and viewer show both the same way.
export function withRoutePhotos(pins, photos, routeId) {
  return pins.map((p) => {
    const set = p.source !== 'mapping' && photos?.[p.id]
    if (!set) return p
    const bust = `?t=${encodeURIComponent(set.takenAt)}`
    return {
      ...p,
      poi: {
        description: p.action?.description ?? '',
        snapshots: set.snapshots,
        timestamp: set.takenAt,
        urls: Object.fromEntries(set.snapshots.map((f) => [f, routePhotoUrl(routeId, f) + bust])),
      },
    }
  })
}
