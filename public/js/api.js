// Thin fetch layer over the mindmeld REST surface, plus the hook every view
// uses to load into. Errors surface as messages, never as a blank screen.

import { useState, useEffect, useCallback, useRef } from 'preact'

const buildUrl = (path, params = {}) => {
  const url = new URL(path, location.origin)
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '' && v !== false) url.searchParams.set(k, v)
  return url.pathname + url.search
}

// Every route answers {status: 'ok', ...} or {status: 'error', error}; a
// non-JSON body (a proxy error page) is reported with its HTTP status.
const readBody = async res => {
  const text = await res.text()

  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`${res.status} ${res.statusText}: ${text.slice(0, 200)}`)
  }

  if (!res.ok || body.status === 'error')
    throw new Error(body.error ?? `${res.status} ${res.statusText}`)

  return body
}

// Names this tab to the search log, so opening a hit links to the search it
// came from (src/mcp/search-log.ts). One id per tab, kept across reloads.
const tabId = (() => {
  const fresh = Math.random().toString(36).slice(2, 10)
  try {
    const id = sessionStorage.getItem('mindmeld-tab') ?? fresh
    sessionStorage.setItem('mindmeld-tab', id)
    return id
  } catch {
    return fresh
  }
})()

export const apiGet = async (path, params, signal) =>
  readBody(
    await fetch(buildUrl(path, params), {
      signal,
      headers: { accept: 'application/json', 'x-mindmeld-caller': `ui:${tabId}`, 'x-mindmeld-client': 'web-ui' },
    })
  )

export const apiPost = async (path, body) =>
  readBody(
    await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body ?? {}),
    })
  )

// key: any serialisable value. Changing it refetches; a null key means "not
// ready yet", which keeps a view from firing a request with missing params.
export const useApi = (path, params, key) => {
  const [state, setState] = useState({ data: null, error: null, loading: !!path })
  const [nonce, setNonce] = useState(0)
  const paramsRef = useRef(params)
  paramsRef.current = params
  const inFlight = useRef(false)

  const serialised = JSON.stringify([path, key ?? params])

  useEffect(() => {
    if (!path) {
      setState({ data: null, error: null, loading: false })
      return
    }
    const controller = new AbortController()
    inFlight.current = true
    setState(s => ({ ...s, loading: true, error: null }))

    apiGet(path, paramsRef.current, controller.signal)
      .then(data => setState({ data, error: null, loading: false }))
      .catch(err => {
        if (err.name === 'AbortError') return
        // Keep whatever was last loaded. Views poll now, so a single failed
        // refresh must not blank a screen that was working a second ago — the
        // same reason the service worker serves a cached view when the tunnel
        // drops. A view with no data yet still gets data: null and renders its
        // error, because there is nothing else it could show.
        setState(s => ({ data: s.data, error: err.message, loading: false }))
      })
      .finally(() => {
        if (!controller.signal.aborted) inFlight.current = false
      })

    return () => controller.abort()
  }, [serialised, nonce])

  // A reload while the same request is still out is dropped, not restarted.
  // Views poll on a timer, and /status can take longer than the interval: if
  // each tick aborted the last request, none would ever land.
  const reload = useCallback(() => {
    if (!inFlight.current) setNonce(n => n + 1)
  }, [])
  return { ...state, reload }
}
