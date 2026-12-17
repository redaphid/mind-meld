import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJson } from '../store.js'
import { searchWithDiagnostics as textSearch } from './arms/text.js'
import { searchWithDiagnostics as embedSearch } from './arms/embed.js'
import { searchWithDiagnostics as hybridSearch } from './arms/hybrid.js'
import { K, indexSkillJudgments, scoreSkillQuery, summarizeSkillScores } from './metrics.js'
import type {
  SkillCorpus,
  SkillJudgment,
  SkillQuery,
  SkillRun,
  SkillSearchFn,
  SkillStratumReport,
  SkillSystemSpec,
} from './types.js'

export const BUILTIN_SKILL_SYSTEMS: Record<string, SkillSystemSpec> = {
  text: {},
  embed: {},
  hybrid: {},
}

const BUILTIN_SEARCH: Record<string, SkillSearchFn> = {
  text: textSearch,
  embed: embedSearch,
  hybrid: hybridSearch,
}

// Same merge the session bench uses: a config file adds or overrides systems
// without touching the frozen query set. A spec with no `module` names a
// built-in arm.
export const resolveSkillSystems = (names: string[], configFile?: string): Map<string, SkillSystemSpec> => {
  const configured = configFile
    ? (readJson<{ systems?: Record<string, SkillSystemSpec> }>(configFile).systems ?? {})
    : {}
  const all = { ...BUILTIN_SKILL_SYSTEMS, ...configured }
  return new Map(
    names.map((name) => {
      const spec = all[name]
      if (!spec) throw new Error(`unknown skill system ${name}; known: ${Object.keys(all).join(', ')}`)
      return [name, spec]
    })
  )
}

// A module is any file exporting `searchWithDiagnostics`; that is the only
// contract an arm has to meet, and the reason a config can point one system at
// another checkout without a code change here.
const loadSkillSearch = async (name: string, spec: SkillSystemSpec, configDir: string): Promise<SkillSearchFn> => {
  if (spec.module) {
    const loaded = (await import(pathToFileURL(path.resolve(configDir, spec.module)).href)) as {
      searchWithDiagnostics?: SkillSearchFn
    }
    if (typeof loaded.searchWithDiagnostics !== 'function')
      throw new Error(`${spec.module} does not export searchWithDiagnostics`)
    return loaded.searchWithDiagnostics
  }
  const builtin = BUILTIN_SEARCH[name]
  if (!builtin) throw new Error(`unknown skill system ${name}; known: ${Object.keys(BUILTIN_SEARCH).join(', ')}`)
  return builtin
}

export type SkillRunOptions = {
  corpus: SkillCorpus
  queries: SkillQuery[]
  systems: string[]
  config?: string
  judgments?: SkillJudgment[]
  limit?: number
  log?: (line: string) => void
}

export type SkillBenchResult = {
  runs: SkillRun[]
  reports: SkillStratumReport[]
}

// Runs every named system over every query, interleaved by query with the
// first system rotating, so latency and warm caches favour none of them. Pure
// except for the injected logger: the corpus is passed in, never read from
// disk here.
export const runSkillBench = async (options: SkillRunOptions): Promise<SkillBenchResult> => {
  const limit = options.limit ?? K
  const specs = resolveSkillSystems(options.systems, options.config)
  const configDir = options.config ? path.dirname(path.resolve(options.config)) : process.cwd()
  const searchers = new Map(
    await Promise.all(
      [...specs].map(async ([name, spec]) => [name, await loadSkillSearch(name, spec, configDir)] as const)
    )
  )
  const gradeIndex = indexSkillJudgments(options.judgments ?? [])
  const systems = [...searchers.keys()]
  const runs: SkillRun[] = []

  for (const [position, query] of options.queries.entries()) {
    const order = systems.map((_, i) => systems[(i + position) % systems.length])
    for (const system of order) {
      const started = performance.now()
      const outcome = await searchers.get(system)!({
        query: query.text,
        limit,
        corpus: options.corpus,
        params: specs.get(system)?.params,
      })
      runs.push({
        system,
        queryId: query.id,
        latencyMs: performance.now() - started,
        degraded: outcome.degraded?.reason ?? null,
        results: outcome.results.map((result, i) => ({ skillId: result.skill_id, rank: i + 1, score: result.score })),
      })
    }
    options.log?.(`routed ${position + 1}/${options.queries.length}`)
  }

  const byQuery = new Map(options.queries.map((query) => [query.id, query]))
  const reports = systems.flatMap((system) =>
    summarizeSkillScores(
      system,
      runs
        .filter((run) => run.system === system)
        .map((run) =>
          scoreSkillQuery(byQuery.get(run.queryId)!, run.results, gradeIndex, run.latencyMs, run.degraded !== null)
        )
    )
  )
  return { runs, reports }
}
