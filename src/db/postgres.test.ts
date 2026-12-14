import { describe, it, expect, vi, beforeEach } from 'vitest'

const { poolQuery, clientQuery, clientRelease, queriedPools } = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  clientQuery: vi.fn(),
  clientRelease: vi.fn(),
  queriedPools: [] as Record<string, unknown>[],
}))

vi.mock('pg', () => ({
  default: {
    Pool: class {
      options: Record<string, unknown>
      constructor(options: Record<string, unknown>) {
        this.options = options
      }
      query = (...args: unknown[]) => {
        queriedPools.push(this.options)
        return poolQuery(...args)
      }
      on() {}
      connect = async () => ({ query: clientQuery, release: clientRelease })
      end = async () => {}
    },
  },
}))

const { queries, transaction, closePool, query, onReadPath } = await import('./postgres.js')
const { config } = await import('../config.js')

beforeEach(() => {
  poolQuery.mockReset()
  clientQuery.mockReset()
  clientRelease.mockReset()
  poolQuery.mockResolvedValue({
    rows: [{ id: 1, name: 'huddle', data_class: 'meetings' }],
    rowCount: 1,
  })
  clientQuery.mockResolvedValue({ rows: [], rowCount: 0 })
})

const lastCall = () => poolQuery.mock.calls[poolQuery.mock.calls.length - 1]

describe('getOrCreateSource', () => {
  it('stamps a new source with the given class, defaulting to personal', async () => {
    await queries.getOrCreateSource('huddle', 'Slack Huddles', 'meetings')
    const [sql, params] = poolQuery.mock.calls[0]
    expect(sql).toContain(`COALESCE($3, 'personal')`)
    expect(params).toEqual(['huddle', 'Slack Huddles', 'meetings'])
  })

  it('passes null when no class is given, so the SQL default (personal) applies', async () => {
    await queries.getOrCreateSource('huddle')
    const [, params] = poolQuery.mock.calls[0]
    expect(params).toEqual(['huddle', 'huddle', null])
  })

  // /api/ingest is unauthenticated; if the upsert updated data_class on
  // conflict, one POST could reclassify android → coding and expose every
  // personal session to the default search.
  it('never updates data_class on conflict — ingest cannot reclassify an existing source', async () => {
    await queries.getOrCreateSource('android', undefined, 'coding')
    const [sql] = poolQuery.mock.calls[0]
    const updateClause = sql.slice(sql.indexOf('DO UPDATE SET'), sql.indexOf('RETURNING'))
    expect(updateClause).not.toContain('data_class')
  })
})

describe('source and project lookups', () => {
  it('getSourceByName returns the row or null', async () => {
    expect(await queries.getSourceByName('huddle')).toMatchObject({ name: 'huddle' })
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getSourceByName('nope')).toBeNull()
  })

  it('upsertProject strips NULs from text params and defaults machine to this host', async () => {
    await queries.upsertProject(1, 'ext\u0000id', '/p/x', 'proj')
    const [, params] = lastCall()
    expect(params[1]).toBe('extid')
    expect(typeof params[4]).toBe('string') // config.machine, not null
  })

  it('upsertProject passes null machine through so a known origin is preserved', async () => {
    await queries.upsertProject(1, 'ext', '/p/x', 'proj', null)
    const [sql, params] = lastCall()
    expect(params[4]).toBeNull()
    expect(sql).toContain('COALESCE($5, projects.machine)')
  })

  it('getProjectByExternalId returns null when absent', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getProjectByExternalId(1, 'x')).toBeNull()
  })
})

describe('session upserts and lookups', () => {
  // A re-sync must not be able to undo a flag (#177): the upsert never touches
  // is_automated, and classification happens once the messages have landed.
  it('upsertSession never writes the automated flag', async () => {
    poolQuery.mockResolvedValue({ rows: [{ id: 9 }], rowCount: 1 })
    await queries.upsertSession({ projectId: 1, externalId: 's1', title: 'You are a Slack monitoring assistant' })
    expect(lastCall()[0]).not.toContain('is_automated')
  })

  // Every subagent transcript already has a session row by the time linkage
  // ships (#48), so the linkage only ever arrives on the conflict path. An
  // INSERT-only parent_session_id would compute the parent, pass it, and
  // silently throw it away on every re-sync.
  it('upsertSession writes parent_session_id on the conflict path too', async () => {
    poolQuery.mockResolvedValue({ rows: [{ id: 9 }], rowCount: 1 })
    await queries.upsertSession({
      projectId: 1,
      externalId: 'agent-abc',
      isAgent: true,
      parentSessionId: 42,
    })
    const [sql, params] = lastCall()
    expect(params[4]).toBe(42)
    // COALESCE, not a bare assignment: a run that cannot resolve the parent
    // yet must never clear a link an earlier run established.
    expect(sql).toContain('parent_session_id = COALESCE($5, sessions.parent_session_id)')
  })

  // Review finding 2 asserted that COALESCE makes a link permanent once set.
  // It does not, and the argument order is the whole reason: COALESCE($5, old)
  // returns $5 whenever $5 is non-NULL, so an authoritative later resolution
  // overwrites an earlier one. Only a NULL leaves the existing link alone.
  // Pinned as a test because reversing these two arguments would silently make
  // the first value written permanent and unreachable by any code path.
  it('lets a later non-null parent correct an earlier one, and never clears on null', async () => {
    poolQuery.mockResolvedValue({ rows: [{ id: 9 }], rowCount: 1 })
    await queries.upsertSession({ projectId: 1, externalId: 'agent-abc', parentSessionId: 7 })
    const [sql] = lastCall()
    expect(sql).toContain('parent_session_id = COALESCE($5, sessions.parent_session_id)')
    expect(sql).not.toContain('COALESCE(sessions.parent_session_id, $5)')
  })

  // Parent resolution must not link a subagent to a soft-deleted conversation:
  // search excludes tombstones, so the link would be a dangling pointer into
  // deleted data (#48 review, finding 1).
  it('getLiveSessionByExternalId excludes soft-deleted rows', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await queries.getLiveSessionByExternalId(1, 'sess-1')
    const [sql, params] = lastCall()
    expect(sql).toContain('deleted_at IS NULL')
    expect(params).toEqual([1, 'sess-1'])
  })

  // ...but the plain lookup must KEEP seeing tombstones. It backs the
  // incremental skip check (src/sync/claude-code.ts) — hiding a soft-deleted
  // session there would make sync re-parse and re-upsert every deleted
  // transcript on every run, forever. The two lookups differ on purpose.
  it('getSessionByExternalId still sees soft-deleted rows, so incremental skip keeps working', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await queries.getSessionByExternalId(1, 'sess-1')
    expect(lastCall()[0]).not.toContain('deleted_at')
  })

  it('getSessionByExternalId / global variant return null when absent', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getSessionByExternalId(1, 'x')).toBeNull()
    expect(await queries.getSessionByExternalIdGlobal(1, 'x')).toBeNull()
  })

  it('getLatestFileModified unwraps the max or null', async () => {
    const when = new Date('2026-01-01T00:00:00Z')
    poolQuery.mockResolvedValue({ rows: [{ max_modified: when }], rowCount: 1 })
    expect(await queries.getLatestFileModified(1)).toEqual(when)
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getLatestFileModified(1)).toBeNull()
  })

  it('content-chars helpers read and write the running total', async () => {
    await queries.updateSessionContentChars(5)
    expect(lastCall()[1]).toEqual([5])
    poolQuery.mockResolvedValue({ rows: [{ content_chars: 42 }], rowCount: 1 })
    expect(await queries.getSessionContentChars(5)).toBe(42)
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getSessionContentChars(5)).toBe(0)
  })

  it('updateSessionStats delegates to the SQL function', async () => {
    await queries.updateSessionStats(5)
    expect(poolQuery).toHaveBeenCalledWith(expect.stringContaining('update_session_stats($1::integer)'), [5])
  })

  it('updateSessionStats flags the session once its opening text is in place', async () => {
    poolQuery.mockImplementation(async (sql: string) =>
      sql.includes('AS opening')
        ? { rows: [{ id: 5, source: 'claude_code', machine: null, stored: false, opening: 'You are a Slack monitoring assistant' }] }
        : { rows: [], rowCount: 1 })
    await queries.updateSessionStats(5)
    expect(poolQuery).toHaveBeenCalledWith(expect.stringContaining('SET is_automated = true'), [[5]])
  })
})

describe('insertMessage', () => {
  it('serialises JSON params with NUL repair and returns the new id', async () => {
    poolQuery.mockResolvedValue({ rows: [{ id: 77 }], rowCount: 1 })
    const id = await queries.insertMessage({
      sessionId: 1,
      externalId: 'm1',
      role: 'user',
      contentText: 'hi\u0000there',
      contentJson: { note: 'a\u0000b' },
      timestamp: new Date('2026-01-01T00:00:00Z'),
    })
    expect(id).toBe(77)
    const [, params] = lastCall()
    expect(params[4]).toBe('hithere')
    expect(JSON.parse(params[5] as string)).toEqual({ note: 'ab' })
  })

  it('returns null on conflict (DO NOTHING yields no row)', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    const id = await queries.insertMessage({
      sessionId: 1,
      externalId: 'm1',
      role: 'user',
      timestamp: new Date('2026-01-01T00:00:00Z'),
    })
    expect(id).toBeNull()
  })
})

describe('sync state and search helpers', () => {
  it('getSyncState returns null when the source has never synced', async () => {
    poolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await queries.getSyncState(1, 'sessions')).toBeNull()
  })

  it('updateSyncState cleans the error text', async () => {
    await queries.updateSyncState(1, 'sessions', 2, 10, 'boom\u0000!')
    expect(lastCall()[1][4]).toBe('boom!')
  })

  it('searchMessages passes the source filter through, defaulting to null', async () => {
    await queries.searchMessages('deploy', 5)
    expect(lastCall()[1]).toEqual(['deploy', 5, null])
    await queries.searchMessages('deploy', 5, 'claude_code')
    expect(lastCall()[1]).toEqual(['deploy', 5, 'claude_code'])
  })
})

describe('transaction', () => {
  it('commits and releases on success', async () => {
    const out = await transaction(async () => 'done')
    expect(out).toBe('done')
    const issued = clientQuery.mock.calls.map(([sql]) => sql)
    expect(issued).toContain('BEGIN')
    expect(issued).toContain('COMMIT')
    expect(clientRelease).toHaveBeenCalled()
  })

  it('rolls back and rethrows on failure', async () => {
    await expect(
      transaction(async () => {
        throw new Error('nope')
      })
    ).rejects.toThrow('nope')
    const issued = clientQuery.mock.calls.map(([sql]) => sql)
    expect(issued).toContain('ROLLBACK')
    expect(clientRelease).toHaveBeenCalled()
  })

  it('closePool tears the pool down', async () => {
    await expect(closePool()).resolves.toBeUndefined()
  })
})

// upsertProject decision paths (#33): canonicalization happens INSIDE the
// query layer ("don't make it a burden — do it automatically"), the raw-name
// fallback can never clobber a learned path, and a missing external_id adopts
// an equivalent existing row instead of inserting a twin. The same behavior
// is proven against a real Postgres in migration-019.test.ts when one is
// reachable; this suite pins the mechanics deterministically, CI included.
describe('upsertProject path decisions', () => {
  const arrange = (opts: {
    existing?: Array<{ id: number }>
    candidates?: Array<{ id: number; path: string | null }>
    upsertId?: number
  }) => {
    // Recorded calls are inspected by callMatching, so arranging a second
    // scenario inside one test must start from a clean slate.
    poolQuery.mockClear()
    return poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT id FROM projects WHERE source_id'))
        return { rows: opts.existing ?? [], rowCount: (opts.existing ?? []).length }
      if (sql.includes("path LIKE '%/%'"))
        return { rows: opts.candidates ?? [], rowCount: (opts.candidates ?? []).length }
      return { rows: [{ id: opts.upsertId ?? 42 }], rowCount: 1 }
    })
  }

  const callMatching = (fragment: string) =>
    poolQuery.mock.calls.find(([sql]) => (sql as string).includes(fragment))

  it('canonicalizes the path itself — callers send whatever their OS gave them', async () => {
    arrange({})
    const id = await queries.upsertProject(1, 'C--Users-u-stuff', 'C:\\Users\\u\\stuff\\', 'stuff')
    expect(id).toBe(42)
    const insert = callMatching('INSERT INTO projects')
    expect(insert).toBeDefined()
    expect((insert![1] as unknown[])[2]).toBe('C:/Users/u/stuff')
  })

  it('adopts an equivalent existing row instead of inserting a twin', async () => {
    // The WSL twin of an already-known Windows directory is being synced.
    arrange({ candidates: [{ id: 9, path: 'D:/tools/comfy' }] })
    const id = await queries.upsertProject(1, '-mnt-d-tools-comfy', '-mnt-d-tools-comfy', 'comfy')
    expect(id).toBe(9)
    expect(callMatching('INSERT INTO projects')).toBeUndefined()
    // Adoption still records that the project was seen.
    expect(callMatching('UPDATE projects SET machine')).toBeDefined()
  })

  // Operator directive on #33: "have the mcp send to the api automatically the
  // operating system there thread/message came from". Automatically means the
  // caller never passes it — the write layer stamps it, exactly like the path
  // normalization it sits next to.
  it('stamps the running host OS with no caller involvement', async () => {
    arrange({})
    await queries.upsertProject(1, 'D--x', 'D:/x', 'x')
    const insert = callMatching('INSERT INTO projects')
    const params = insert![1] as unknown[]
    expect(typeof params[5]).toBe('string')
    expect(params[5]).toBe(config.os)
    expect(insert![0]).toContain('COALESCE($6, projects.os)')
  })

  it('lets a relay report the sender OS, and null when it is unknown', async () => {
    arrange({})
    await queries.upsertProject(1, 'D--x', 'D:/x', 'x', 'other-host', 'darwin')
    expect((callMatching('INSERT INTO projects')![1] as unknown[])[5]).toBe('darwin')
    arrange({})
    await queries.upsertProject(1, 'D--x', 'D:/x', 'x', null, null)
    expect((callMatching('INSERT INTO projects')![1] as unknown[])[5]).toBeNull()
  })

  // This is what the OS field is FOR: /mnt/<letter> is a Windows drive under
  // WSL and an ordinary case-sensitive mount anywhere else, and adopting the
  // wrong row files a second project's sessions under the first permanently.
  it('uses the reported OS to decide whether a /mnt row is the same directory', async () => {
    arrange({ candidates: [{ id: 9, path: '/mnt/d/Data' }] })
    const linuxId = await queries.upsertProject(1, '-mnt-d-data', '/mnt/d/data', 'data', 'host', 'linux')
    expect(linuxId).toBe(42) // a new row: two directories on a Linux host
    expect(callMatching('INSERT INTO projects')).toBeDefined()

    arrange({ candidates: [{ id: 9, path: '/mnt/d/Data' }] })
    const wslId = await queries.upsertProject(1, '-mnt-d-data', '/mnt/d/data', 'data', 'host', 'wsl')
    expect(wslId).toBe(9) // one directory seen through drvfs
    expect(callMatching('INSERT INTO projects')).toBeUndefined()
  })

  it('skips the adoption lookup entirely when the row already exists', async () => {
    arrange({ existing: [{ id: 7 }], upsertId: 7 })
    const id = await queries.upsertProject(1, 'D--mechs-chat', 'D--mechs-chat', 'chat')
    expect(id).toBe(7)
    expect(callMatching("path LIKE '%/%'")).toBeUndefined()
    // The raw-name fallback reaches SQL, where the CASE guard keeps it from
    // overwriting a learned path (asserted against a real database in
    // migration-019.test.ts).
    const upsert = callMatching('ON CONFLICT (source_id, external_id)')
    expect(upsert).toBeDefined()
    expect(upsert![0]).toContain('THEN COALESCE(projects.path, $3) ELSE $3 END')
    expect((upsert![1] as unknown[])[2]).toBe('D--mechs-chat')
  })

  it('passes NULL through untouched — unknown stays unknown, not an empty string', async () => {
    arrange({})
    await queries.upsertProject(5, 'phone', null, 'phone', 'phone')
    const insert = callMatching('INSERT INTO projects')
    expect((insert![1] as unknown[])[2]).toBeNull()
  })
})

describe('upsertSession parameter mapping', () => {
  it('strips NUL bytes from text fields and stores cwd verbatim — it is evidence, not display', async () => {
    poolQuery.mockResolvedValue({ rows: [{ id: 5 }], rowCount: 1 })
    const id = await queries.upsertSession({
      projectId: 3,
      externalId: 'sess-1',
      title: 'Warmup \u0000ping',
      cwd: 'D:\\mechs\\chat',
    })
    expect(id).toBe(5)
    const [, params] = lastCall()
    expect(params[0]).toBe(3)
    expect(params[1]).toBe('sess-1')
    expect(params[2]).toBe('Warmup ping')
    expect(params[9]).toBe('D:\\mechs\\chat')
  })
})

describe('the read path', () => {
  describe('when a query runs inside onReadPath', () => {
    beforeEach(async () => {
      queriedPools.length = 0
      await onReadPath(() => query('SELECT 1'))
    })

    it('goes to a small pool whose statements time out', () => {
      expect(queriedPools[0]).toMatchObject({
        max: 8,
        statement_timeout: config.postgres.readStatementTimeoutMs,
      })
    })
  })

  describe('when a GET wakes the search log', () => {
    beforeEach(async () => {
      queriedPools.length = 0
      const { createSearchLog } = await import('../mcp/search-log.js')
      const log = createSearchLog({
        insert: async () => void (await query('INSERT INTO search_log DEFAULT VALUES')),
        capacity: 10,
        enabled: true,
      })
      onReadPath(() =>
        log.record({
          kind: 'follow-up',
          at: new Date(),
          caller: { key: 'rest:anon', transport: 'rest', client: 'test' },
          tool: 'getSession',
          request: { sessionId: 1 },
          target: { sessionId: 1 },
          list: null,
        })
      )
      await log.flushed()
    })

    it('writes its rows on the main pool', () => {
      expect(queriedPools.map(p => p.max)).toEqual([20])
    })
  })

  describe('when a GET flushes the log sink', () => {
    beforeEach(async () => {
      queriedPools.length = 0
      const sink = await import('../logging/db-sink.js')
      sink.startDbLogSink('mcp')
      sink.enqueue({ seq: 0, timestamp: '2026-12-14T00:00:00.000Z', level: 'log', message: 'hi' })
      await onReadPath(() => sink.flushLogs())
    })

    it('writes and prunes on the main pool', () => {
      expect(new Set(queriedPools.map(p => p.max))).toEqual(new Set([20]))
    })
  })

  describe('when a query runs outside it', () => {
    beforeEach(async () => {
      queriedPools.length = 0
      await query('SELECT 1')
    })

    it('goes to the main pool, with no statement timeout', () => {
      expect([queriedPools[0].max, queriedPools[0].statement_timeout]).toEqual([20, undefined])
    })
  })
})
