import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../db/postgres.js', () => ({ query: vi.fn() }))
vi.mock('../sync/orchestrator.js', () => ({
  getIndexTotals: vi.fn(async () => ({ projects: 3, sessions: 42, messages: 6365367, embeddings: 2087901 })),
}))

import { query } from '../db/postgres.js'
import { pendingMessagesCount, vectorisedMessagesCount } from '../embeddings/pending.js'

// Module state is the subject here, so each test gets a fresh copy.
const load = async () => {
  vi.resetModules()
  return import('./queue-counts.js')
}

const counts = (...values: string[]) => {
  for (const count of values) vi.mocked(query).mockResolvedValueOnce({ rows: [{ count }] } as any)
}

beforeEach(() => {
  vi.mocked(query).mockReset()
})

describe('queue counts', () => {
  it('reports nothing, rather than zero, before the first refresh lands', async () => {
    const { queueCounts } = await load()

    expect(queueCounts()).toBeNull()
  })

  it('serves pending, vectorised and totals from one refresh, stamped with when it began', async () => {
    const { queueCounts, refreshQueueCounts } = await load()
    counts('249819', '1489904')
    const before = Date.now()

    await refreshQueueCounts()

    const c = queueCounts()!
    expect(c).toMatchObject({
      pendingMessages: 249819,
      vectorisedMessages: 1489904,
      totals: { projects: 3, sessions: 42, messages: 6365367, embeddings: 2087901 },
    })
    expect(Date.parse(c.countsAsOf)).toBeGreaterThanOrEqual(before - 1)
    expect(Date.parse(c.countsAsOf)).toBeLessThanOrEqual(Date.now())
  })

  // Restating the predicate is how the dashboard once showed 32,339 pending
  // against zero real work.
  it('counts a missing row as zero rather than NaN', async () => {
    const { queueCounts, refreshQueueCounts } = await load()
    vi.mocked(query).mockResolvedValueOnce({ rows: [] } as any)
    counts('2')

    await refreshQueueCounts()

    expect(queueCounts()?.pendingMessages).toBe(0)
  })

  it('counts with the embedder predicate from pending.ts, not a copy of it', async () => {
    const { refreshQueueCounts } = await load()
    counts('0', '0')

    await refreshQueueCounts()

    const issued = vi.mocked(query).mock.calls.map(([text]) => text)
    expect(issued).toContain(pendingMessagesCount().sql)
    expect(issued).toContain(vectorisedMessagesCount().sql)
  })

  it('joins a refresh already running instead of starting a second set of scans', async () => {
    const { queueCounts, refreshQueueCounts } = await load()
    let release!: () => void
    vi.mocked(query).mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ rows: [{ count: '7' }] } as any))),
    )
    counts('8')

    const first = refreshQueueCounts()
    const second = refreshQueueCounts()
    release()
    await Promise.all([first, second])

    expect(query).toHaveBeenCalledTimes(2)
    expect(queueCounts()).toMatchObject({ pendingMessages: 7, vectorisedMessages: 8 })
  })

  it('keeps the last good counts when a refresh fails, and can refresh again after', async () => {
    const { queueCounts, refreshQueueCounts } = await load()
    counts('1', '2')
    await refreshQueueCounts()
    vi.mocked(query).mockRejectedValueOnce(new Error('connection reset'))

    await expect(refreshQueueCounts()).rejects.toThrow('connection reset')
    expect(queueCounts()).toMatchObject({ pendingMessages: 1 })

    counts('4', '5')
    await refreshQueueCounts()
    expect(queueCounts()).toMatchObject({ pendingMessages: 4 })
  })

  describe('when started', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('counts at once, then again only five minutes after the pass ends', async () => {
      vi.useFakeTimers()
      const { queueCounts, startQueueCounts } = await load()
      counts('1', '2', '3', '4')

      startQueueCounts()
      await vi.advanceTimersByTimeAsync(0)
      const first = queueCounts()
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1)
      const beforeInterval = queueCounts()
      await vi.advanceTimersByTimeAsync(1)

      expect([first?.pendingMessages, beforeInterval?.pendingMessages, queueCounts()?.pendingMessages]).toEqual([1, 1, 3])
    })

    it('logs a failed pass and still schedules the next', async () => {
      vi.useFakeTimers()
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { queueCounts, startQueueCounts } = await load()
      vi.mocked(query).mockRejectedValueOnce(new Error('connection reset'))
      counts('5', '6')

      startQueueCounts()
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

      expect([String(logged.mock.calls[0]?.[1]), queueCounts()?.pendingMessages]).toEqual(['Error: connection reset', 5])
    })
  })
})
