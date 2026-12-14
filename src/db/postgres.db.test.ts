// The read path against real PostgreSQL: dashboard reads must not be able to
// take the connections ingestion needs. On 2026-12-14, 33 abandoned dashboard
// counts held every connection and POST /api/sync failed in 2s with "timeout
// exceeded when trying to connect".
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { dbAvailable } from '../__tests__/scratch-database.js'

const load = async (env: Record<string, string>) => {
  vi.resetModules()
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  return import('./postgres.js')
}

const settle = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: Error) => e.message,
  )

describe.skipIf(!dbAvailable)('read path', () => {
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  // More stuck reads than the whole main pool holds (20): without a pool of
  // their own they would take every connection ingestion could get.
  describe('when more dashboard reads are stuck than the main pool holds', () => {
    let db: Awaited<ReturnType<typeof load>>
    let reads: Promise<string>[]
    let ingestion: string

    beforeAll(async () => {
      db = await load({})
      reads = Array.from({ length: 24 }, () =>
        settle(db.onReadPath(() => db.query('SELECT pg_sleep(5)'))),
      )
      await new Promise((resolve) => setTimeout(resolve, 500))

      ingestion = await settle(db.query('SELECT 1'))
    }, 30_000)

    afterAll(async () => {
      await Promise.all(reads)
      await db.closePool()
    }, 30_000)

    it('still gets ingestion a connection', () => {
      expect(ingestion).toBe('ok')
    })
  })

  describe('when a dashboard read outlives the read statement timeout', () => {
    let db: Awaited<ReturnType<typeof load>>
    let read: string
    let ingestion: string

    beforeAll(async () => {
      db = await load({ MINDMELD_READ_STATEMENT_TIMEOUT_MS: '500' })

      ;[read, ingestion] = await Promise.all([
        settle(db.onReadPath(() => db.query('SELECT pg_sleep(3)'))),
        settle(db.query('SELECT pg_sleep(1)')),
      ])
    }, 30_000)

    afterAll(async () => {
      await db.closePool()
    })

    it('cancels the read', () => {
      expect(read).toMatch(/statement timeout/)
    })

    it('leaves ingestion queries untimed', () => {
      expect(ingestion).toBe('ok')
    })
  })
})
