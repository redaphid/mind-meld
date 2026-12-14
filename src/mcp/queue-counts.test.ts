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

// Every pass goes through the timer loop, the module's only entry point.
const start = async () => {
  vi.useFakeTimers()
  const mod = await load()
  mod.startQueueCounts()
  await vi.advanceTimersByTimeAsync(0)
  return mod
}
const nextPass = () => vi.advanceTimersByTimeAsync(5 * 60 * 1000)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('queue counts', () => {
  it('reports nothing, rather than zero, before the first refresh lands', async () => {
    const { queueCounts } = await load()

    expect(queueCounts()).toBeNull()
  })

  it('serves pending, vectorised and totals from one pass, stamped with when it began', async () => {
    counts('249819', '1489904')
    const before = Date.now()

    const { queueCounts } = await start()

    const c = queueCounts()!
    expect(c).toMatchObject({
      pendingMessages: 249819,
      vectorisedMessages: 1489904,
      totals: { projects: 3, sessions: 42, messages: 6365367, embeddings: 2087901 },
    })
    expect(Date.parse(c.countsAsOf)).toBeGreaterThanOrEqual(before - 1)
    expect(Date.parse(c.countsAsOf)).toBeLessThanOrEqual(Date.now())
  })

  it('counts a missing row as zero rather than NaN', async () => {
    vi.mocked(query).mockResolvedValueOnce({ rows: [] } as any)
    counts('2')

    const { queueCounts } = await start()

    expect(queueCounts()?.pendingMessages).toBe(0)
  })

  // Restating the predicate is how the dashboard once showed 32,339 pending
  // against zero real work.
  it('counts with the embedder predicate from pending.ts, not a copy of it', async () => {
    counts('0', '0')

    await start()

    const issued = vi.mocked(query).mock.calls.map(([text]) => text)
    expect(issued).toContain(pendingMessagesCount().sql)
    expect(issued).toContain(vectorisedMessagesCount().sql)
  })

  it('counts at once, then again only five minutes after the pass ends', async () => {
    counts('1', '2', '3', '4')

    const { queueCounts } = await start()
    const first = queueCounts()
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1)
    const beforeInterval = queueCounts()
    await vi.advanceTimersByTimeAsync(1)

    expect([first?.pendingMessages, beforeInterval?.pendingMessages, queueCounts()?.pendingMessages]).toEqual([1, 1, 3])
  })

  describe('when a pass fails', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    it('says so, instead of reading as still counting', async () => {
      vi.mocked(query).mockRejectedValueOnce(new Error('connection reset'))

      const { queueCounts, queueCountsFailure } = await start()

      expect([queueCounts(), queueCountsFailure()?.message]).toEqual([null, 'connection reset'])
    })

    it('keeps the last good counts beside the failure', async () => {
      counts('1', '2')
      const { queueCounts, queueCountsFailure } = await start()
      vi.mocked(query).mockRejectedValueOnce(new Error('connection reset'))

      await nextPass()

      expect([queueCounts()?.pendingMessages, queueCountsFailure()?.message]).toEqual([1, 'connection reset'])
    })

    it('clears the failure once a later pass succeeds', async () => {
      vi.mocked(query).mockRejectedValueOnce(new Error('connection reset'))
      const { queueCounts, queueCountsFailure } = await start()
      counts('5', '6')

      await nextPass()

      expect([queueCounts()?.pendingMessages, queueCountsFailure()]).toEqual([5, null])
    })
  })
})
