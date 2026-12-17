import { bootstrapMean, junkAt, meanGradeAt, ndcgAt, percentile } from '../metrics.js'
import type { Interval } from '../types.js'
import {
  SKILL_HEADLINE_STRATA,
  SKILL_STRATA,
  type Grade,
  type SkillJudgment,
  type SkillQuery,
  type SkillRunResult,
  type SkillStratum,
  type SkillStratumReport,
} from './types.js'

export const K = 10

export type SkillGradeIndex = Map<string, Map<string, Grade>>

export const indexSkillJudgments = (judgments: SkillJudgment[]): SkillGradeIndex => {
  const index: SkillGradeIndex = new Map()
  for (const judgment of judgments) {
    const bySkill = index.get(judgment.queryId) ?? new Map<string, Grade>()
    if (!bySkill.has(judgment.skillId)) bySkill.set(judgment.skillId, judgment.grade)
    index.set(judgment.queryId, bySkill)
  }
  return index
}

// A result nobody judged is scored by the gold contract: gold is grade 3,
// everything else 0. An explicit judgment wins, so a graded pool can call a
// near-miss a 1 without turning the gold into a contradiction.
export const gradeFor = (query: SkillQuery, skillId: string, index: SkillGradeIndex): Grade => {
  const explicit = index.get(query.id)?.get(skillId)
  if (explicit !== undefined) return explicit
  return query.goldSkillIds.includes(skillId) ? 3 : 0
}

const idealGrades = (query: SkillQuery, index: SkillGradeIndex): number[] => {
  const explicit = index.get(query.id) ?? new Map<string, Grade>()
  const grades: number[] = [...explicit.values()]
  for (const id of query.goldSkillIds) if (!explicit.has(id)) grades.push(3)
  return grades
}

const mrrOf = (ids: string[], gold: string[]): number | null => {
  if (gold.length === 0) return null
  const rank = ids.findIndex((id) => gold.includes(id))
  return rank === -1 ? 0 : 1 / (rank + 1)
}

const recallOf = (ids: string[], gold: string[], k: number): number | null => {
  if (gold.length === 0) return null
  const top = ids.slice(0, k)
  return gold.filter((id) => top.includes(id)).length / gold.length
}

export type SkillQueryScore = {
  queryId: string
  stratum: SkillStratum
  ndcg10: number | null
  mrr: number | null
  recall10: number | null
  meanGrade5: number | null
  junk5: number | null
  // Only a noanswer query has one: 1 when the system returned anything, 0 when
  // it correctly stayed silent. Undefined elsewhere.
  falsePositive: number | null
  latencyMs: number
  degraded: boolean
}

export const scoreSkillQuery = (
  query: SkillQuery,
  results: SkillRunResult[],
  index: SkillGradeIndex,
  latencyMs: number,
  degraded: boolean
): SkillQueryScore => {
  const ids = results.map((result) => result.skillId)
  const grades = ids.map((id) => gradeFor(query, id, index))
  const noAnswer = query.stratum === 'noanswer'
  return {
    queryId: query.id,
    stratum: query.stratum,
    ndcg10: noAnswer ? null : ndcgAt(grades, idealGrades(query, index), K),
    mrr: noAnswer ? null : mrrOf(ids, query.goldSkillIds),
    recall10: noAnswer ? null : recallOf(ids, query.goldSkillIds, K),
    meanGrade5: noAnswer ? null : meanGradeAt(grades, 5),
    junk5: junkAt(grades, 5),
    falsePositive: noAnswer ? (ids.length > 0 ? 1 : 0) : null,
    latencyMs,
    degraded,
  }
}

const numbers = (values: (number | null)[]): number[] => values.filter((value): value is number => value !== null)

const report = (
  system: string,
  stratum: SkillStratum | 'headline',
  scores: SkillQueryScore[]
): SkillStratumReport => {
  const interval = (pick: (score: SkillQueryScore) => number | null) => bootstrapMean(numbers(scores.map(pick)))
  const latencies = scores.filter((score) => !score.degraded).map((score) => score.latencyMs)
  return {
    system,
    stratum,
    biasedAgainst: stratum === 'paraphrase' ? 'text' : null,
    n: scores.length,
    ndcg10: interval((score) => score.ndcg10),
    mrr: interval((score) => score.mrr),
    recall10: interval((score) => score.recall10),
    meanGrade5: interval((score) => score.meanGrade5),
    junk5: interval((score) => score.junk5),
    noAnswerFalsePositiveRate: interval((score) => score.falsePositive),
    latencyP50: percentile(latencies, 0.5),
    latencyP90: percentile(latencies, 0.9),
    degraded: scores.filter((score) => score.degraded).length,
  }
}

// One report per stratum present, plus the headline group. A stratum with no
// queries is omitted rather than reported as n=0.
export const summarizeSkillScores = (system: string, scores: SkillQueryScore[]): SkillStratumReport[] => {
  const present = SKILL_STRATA.filter((stratum) => scores.some((score) => score.stratum === stratum))
  const reports = present.map((stratum) => report(system, stratum, scores.filter((score) => score.stratum === stratum)))
  const headline = scores.filter((score) => SKILL_HEADLINE_STRATA.includes(score.stratum))
  if (headline.length > 0) reports.push(report(system, 'headline', headline))
  return reports
}

export type { Interval }
