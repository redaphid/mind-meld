import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('preact', () => import('../vendor/preact.js'))

// Preact runs effects on the next animation frame, falling back to a 100ms
// timer when there is none. It reads this once at load, so it is set before
// the import, and a zero-delay frame keeps every test off the wall clock.
globalThis.requestAnimationFrame = cb => setTimeout(cb, 0)
globalThis.cancelAnimationFrame = id => clearTimeout(id)

const { h, render } = await import('../vendor/preact.js')
const { useApi } = await import('./api.js')

// Drains pending effects, renders and promise callbacks. Every fetch is
// answered by hand, so nothing here races a timer.
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0))
}

// No DOM here: the probe renders nothing, so preact only needs a parent it can
// hang an empty tree on.
const fakeParent = () => ({ childNodes: [], firstChild: null, insertBefore: () => {}, removeChild: () => {} })

const ok = body => new Response(JSON.stringify({ status: 'ok', ...body }))
const failed = error => new Response(JSON.stringify({ status: 'error', error }), { status: 500 })

describe('useApi', () => {
  let requests
  let latest
  let parent

  const Probe = ({ id }) => {
    latest = useApi('/sessions', { id }, id)
    return null
  }

  const show = id => render(h(Probe, { id }), parent)

  beforeEach(() => {
    requests = []
    vi.stubGlobal('location', { origin: 'http://mindmeld.example.com' })
    vi.stubGlobal('fetch', (url, { signal }) =>
      new Promise((resolve, reject) => {
        requests.push({ url, signal, answer: resolve })
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    )
    parent = fakeParent()
  })

  afterEach(() => {
    render(null, parent)
    vi.unstubAllGlobals()
  })

  describe('when a view polls faster than the request answers', () => {
    beforeEach(async () => {
      show('slow-glacier')
      await settle()
      for (let tick = 0; tick < 3; tick++) {
        latest.reload()
        await settle()
      }
      requests[0].answer(ok({ totals: 'TEST_TOTALS_slow-glacier' }))
      await settle()
    })

    it('should send one request, not one per tick', () => {
      expect(requests).toHaveLength(1)
    })

    it('should still land the response', () => {
      expect(latest.data).toEqual(expect.objectContaining({ totals: 'TEST_TOTALS_slow-glacier' }))
    })
  })

  describe('when the key changes while a request is out', () => {
    beforeEach(async () => {
      show('rusty-conquistador')
      await settle()
      show('valley-of-the-sun')
      await settle()
      latest.reload()
      await settle()
    })

    it('should fetch the new key', () => {
      expect(requests.map(r => r.url)).toEqual(['/sessions?id=rusty-conquistador', '/sessions?id=valley-of-the-sun'])
    })

    it('should abort the old request', () => {
      expect(requests[0].signal.aborted).toBe(true)
    })

    it('should keep the new request in flight through a poll', () => {
      expect(requests[1].signal.aborted).toBe(false)
    })

    describe('when the new request answers', () => {
      beforeEach(async () => {
        requests[1].answer(ok({ title: 'TEST_TITLE_valley-of-the-sun' }))
        await settle()
      })

      it('should show the new key', () => {
        expect(latest.data).toEqual(expect.objectContaining({ title: 'TEST_TITLE_valley-of-the-sun' }))
      })
    })
  })

  describe('when a refresh fails', () => {
    beforeEach(async () => {
      show('thunderwrench')
      await settle()
      requests[0].answer(ok({ title: 'TEST_TITLE_thunderwrench' }))
      await settle()
      latest.reload()
      await settle()
      requests[1].answer(failed('TEST_ERROR_gnome-depot-flooded'))
      await settle()
    })

    it('should keep the last good data', () => {
      expect(latest.data).toEqual(expect.objectContaining({ title: 'TEST_TITLE_thunderwrench' }))
    })

    it('should report the error', () => {
      expect(latest.error).toBe('TEST_ERROR_gnome-depot-flooded')
    })

    describe('when the view polls again', () => {
      beforeEach(async () => {
        latest.reload()
        await settle()
      })

      it('should fetch again', () => {
        expect(requests).toHaveLength(3)
      })
    })
  })
})
