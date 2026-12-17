import type { Interval } from '../types.js'

// A skill corpus is a directory of SKILL.md files: `name` and `description`
// frontmatter plus a body. Routing asks which skill should load for a task
// phrasing, so the searchable text is the name and description; the body is
// carried for a downstream digest and is never scored.

export const SKILL_STRATA = ['natural', 'paraphrase', 'keyword', 'noanswer', 'real'] as const
export type SkillStratum = (typeof SKILL_STRATA)[number]

// natural + keyword + real. Paraphrase is built against full text by
// construction and noanswer has nothing to rank, so neither enters the
// headline average; reports still carry them.
export const SKILL_HEADLINE_STRATA: SkillStratum[] = ['natural', 'keyword', 'real']

export type Grade = 0 | 1 | 2 | 3

export type Skill = {
  // Repository-relative posix path of the SKILL.md. Stable across machines and
  // the join key between a run and its gold.
  id: string
  name: string
  description: string
  body: string
  path: string
}

export type SkillCorpus = {
  skills: Skill[]
}

export type SkillQuery = {
  id: string
  stratum: SkillStratum
  text: string
  goldSkillIds: string[]
  sourceNote: string
}

export type SkillJudgment = {
  queryId: string
  skillId: string
  // 0 junk, 3 exactly the skill the task needs. Gold is 3 unless a judgment
  // says otherwise.
  grade: Grade
}

// The row a searchWithDiagnostics module returns. snake_case mirrors the MCP
// result rows the session bench consumes, so the two harnesses read alike.
export type SkillResult = {
  skill_id: string
  score: number
}

export type SkillDegradation = {
  cause: string
  reason: string
}

export type SkillSearchParams = {
  query: string
  limit: number
  corpus: SkillCorpus
  // Free-form arm parameters merged from the system config.
  params?: Record<string, unknown>
}

export type SkillSearchOutcome = {
  results: SkillResult[]
  degraded: SkillDegradation | null
}

// The contract a system module exports, the skill-side counterpart of the
// session bench's `searchWithDiagnostics`.
export type SkillSearchFn = (params: SkillSearchParams) => Promise<SkillSearchOutcome>

export type SkillSystemSpec = {
  // Any file exporting `searchWithDiagnostics`. Absent means the built-in arm
  // of the same name.
  module?: string
  params?: Record<string, unknown>
}

export type SkillRunResult = {
  skillId: string
  rank: number
  score: number
}

export type SkillRun = {
  system: string
  queryId: string
  results: SkillRunResult[]
  latencyMs: number
  degraded: string | null
}

export type SkillStratumReport = {
  system: string
  stratum: SkillStratum | 'headline'
  // Set on strata built to favour one mode, so no reader averages them blind.
  biasedAgainst: string | null
  n: number
  ndcg10: Interval | null
  mrr: Interval | null
  recall10: Interval | null
  meanGrade5: Interval | null
  junk5: Interval | null
  noAnswerFalsePositiveRate: Interval | null
  latencyP50: number | null
  latencyP90: number | null
  degraded: number
}
