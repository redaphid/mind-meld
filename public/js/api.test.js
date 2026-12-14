import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('preact', () => import('../vendor/preact.js'))

const { h, render } = await import('../vendor/preact.js')
const { useApi } = await import('./api.js')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// No DOM here: the probe renders nothing, so preact only needs a parent it can
// hang an empty tree on.
const fakeParent = () => ({ childNodes: [], firstChild: null, insertBefore: () => {}, removeChild: () => {} })

describe('useApi', () => {
  describe('when a view polls faster than the request answers', () => {
    const answerMs = 60
    const pollMs = 15
    let latest
    let poll
    let parent

    beforeEach(async () => {
      vi.stubGlobal('location', { origin: 'http://mindmeld.example.com' })
      vi.stubGlobal('fetch', (_url, { signal }) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(
            () => resolve(new Response(JSON.stringify({ status: 'ok', totals: 'TEST_TOTALS_slow-glacier' }))),
            answerMs
          )
          signal.addEventListener('abort', () => {
            clearTimeout(t)
            reject(new DOMException('aborted', 'AbortError'))
          })
        })
      )

      const Probe = () => {
        latest = useApi('/status')
        return null
      }
      parent = fakeParent()
      render(h(Probe), parent)
      poll = setInterval(() => latest.reload(), pollMs)

      await sleep(answerMs * 4)
    })

    afterEach(() => {
      clearInterval(poll)
      render(null, parent)
      vi.unstubAllGlobals()
    })

    it('should still land the response', () => {
      expect(latest.data).toEqual(expect.objectContaining({ totals: 'TEST_TOTALS_slow-glacier' }))
    })
  })
})
