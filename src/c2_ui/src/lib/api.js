// fetch + JSON with C2's error text ({error} from c2_ui, {detail} from c2_fleet) as the Error.
export async function api(url, { method = 'GET', json, form } = {}) {
  const init = { method }
  if (json !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(json)
  } else if (form) {
    init.body = form
  }
  const res = await fetch(url, init)
  const body = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    const detail = typeof body?.detail === 'string' ? body.detail : null
    const err = new Error(body?.error || detail || `HTTP ${res.status}`)
    err.status = res.status
    err.body = body
    throw err
  }
  return body
}
