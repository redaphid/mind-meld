import { query } from '../db/postgres.js'
import { pendingMessagesCount, vectorisedMessagesCount } from '../embeddings/pending.js'
import { getIndexTotals } from '../sync/orchestrator.js'

// The counts that scan `messages`, served from memory.
//
// Pending and vectorised are parallel seq scans of every message (~7s apiece on
// 6.4M rows, minutes under load) and the index totals walk every message index
// entry (1-2.5s). /status ran all three on every 10-second poll, and
// /api/throughput ran pending again every 15 seconds. The scans outlasted the UI
// proxy's 30s timeout, so the overview answered 504 and never loaded. An exact
// count over millions of rows cannot be made cheap at that cadence, so it is
// taken in the background on an interval and the routes read the last result.
//
// The cost is staleness: a number is up to one interval old, and `countsAsOf`
// says how old. Until the first refresh lands there is nothing to report, and
// the routes return null rather than a 0 that would read as "caught up".

const REFRESH_INTERVAL_MS = 5 * 60 * 1000

type QueueCounts = {
  totals: Awaited<ReturnType<typeof getIndexTotals>>
  pendingMessages: number
  vectorisedMessages: number
  countsAsOf: string
}

let latest: QueueCounts | null = null
// The last pass that failed, cleared by the next that succeeds. Without it a
// counter that never succeeds reads as "counting…" forever, the same as a
// first pass that is merely slow.
let failure: { at: string; message: string } | null = null

const countRows = async (q: { sql: string; params: unknown[] }) => {
  const { rows } = await query<{ count: string }>(q.sql, q.params)
  return parseInt(rows[0]?.count ?? '0', 10)
}

// One after another, not in parallel: each is already a parallel scan, and
// all at once is the I/O spike this cache exists to stop.
const refresh = async () => {
  const startedAt = new Date().toISOString()
  try {
    const pendingMessages = await countRows(pendingMessagesCount())
    const vectorisedMessages = await countRows(vectorisedMessagesCount())
    const totals = await getIndexTotals()
    latest = { totals, pendingMessages, vectorisedMessages, countsAsOf: startedAt }
    failure = null
  } catch (e) {
    failure = { at: new Date().toISOString(), message: e instanceof Error ? e.message : String(e) }
    console.error('[queue-counts] refresh failed:', e)
  }
}

export const queueCounts = (): QueueCounts | null => latest

export const queueCountsFailure = () => failure

// The interval runs from the end of one pass to the start of the next, so a
// pass slowed by a busy database never leads straight into another, and two
// passes never overlap.
export const startQueueCounts = () => {
  const loop = async () => {
    await refresh()
    setTimeout(loop, REFRESH_INTERVAL_MS).unref()
  }
  void loop()
}
