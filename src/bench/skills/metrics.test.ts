import { describe, expect, it } from 'vitest'
import { gradeFor, indexSkillJudgments, scoreSkillQuery, summarizeSkillScores } from './metrics.js'
import type { SkillQuery, SkillRunResult } from './types.js'

const query = (overrides: Partial<SkillQuery>): SkillQuery => ({
  id: 'q1',
  stratum: 'natural',
  text: 'find the thing',
  goldSkillIds: ['gold'],
  sourceNote: '',
  ...overrides,
})

const hit = (skillId: string, rank: number): SkillRunResult => ({ skillId, rank, score: 1 / rank })

describe('gradeFor', () => {
  it('grades gold 3 and everything else 0 without judgments', () => {
    const index = indexSkillJudgments([])
    expect(gradeFor(query({}), 'gold', index)).toBe(3)
    expect(gradeFor(query({}), 'other', index)).toBe(0)
  })

  it('lets an explicit judgment override the gold default', () => {
    const index = indexSkillJudgments([{ queryId: 'q1', skillId: 'gold', grade: 1 }])
    expect(gradeFor(query({}), 'gold', index)).toBe(1)
  })
})

describe('scoreSkillQuery', () => {
  it('gives MRR, recall and nDCG of 1 when gold is first', () => {
    const score = scoreSkillQuery(query({}), [hit('gold', 1)], indexSkillJudgments([]), 5, false)
    expect(score.mrr).toBe(1)
    expect(score.recall10).toBe(1)
    expect(score.ndcg10).toBeCloseTo(1, 10)
    expect(score.junk5).toBe(0)
  })

  it('counts a missed gold against MRR and recall', () => {
    const results = [hit('junk', 1), hit('a', 2)]
    const score = scoreSkillQuery(query({ goldSkillIds: ['a', 'b'] }), results, indexSkillJudgments([]), 5, false)
    expect(score.mrr).toBe(0.5)
    expect(score.recall10).toBe(0.5)
  })

  it('junk@5 counts unjudged and explicitly-zero results', () => {
    const index = indexSkillJudgments([{ queryId: 'q1', skillId: 'junk', grade: 0 }])
    const score = scoreSkillQuery(query({}), [hit('gold', 1), hit('junk', 2)], index, 5, false)
    expect(score.junk5).toBe(0.5)
  })

  it('marks a noanswer query that returned anything as a false positive', () => {
    const score = scoreSkillQuery(
      query({ stratum: 'noanswer', goldSkillIds: [] }),
      [hit('anything', 1)],
      indexSkillJudgments([]),
      5,
      false
    )
    expect(score.falsePositive).toBe(1)
    expect(score.ndcg10).toBeNull()
  })

  it('correctly reports a silent noanswer query', () => {
    const score = scoreSkillQuery(query({ stratum: 'noanswer', goldSkillIds: [] }), [], indexSkillJudgments([]), 5, false)
    expect(score.falsePositive).toBe(0)
  })
})

describe('summarizeSkillScores', () => {
  it('reports each stratum present plus a headline group', () => {
    const scores = [
      scoreSkillQuery(query({ id: 'n1', stratum: 'natural' }), [hit('gold', 1)], indexSkillJudgments([]), 1, false),
      scoreSkillQuery(
        query({ id: 'p1', stratum: 'paraphrase' }),
        [hit('gold', 2)],
        indexSkillJudgments([]),
        1,
        false
      ),
      scoreSkillQuery(query({ id: 'x1', stratum: 'noanswer', goldSkillIds: [] }), [], indexSkillJudgments([]), 1, false),
    ]
    const reports = summarizeSkillScores('text', scores)
    expect(reports.map((report) => report.stratum)).toEqual(['natural', 'paraphrase', 'noanswer', 'headline'])
    expect(reports.find((report) => report.stratum === 'paraphrase')!.biasedAgainst).toBe('text')
    expect(reports.find((report) => report.stratum === 'headline')!.n).toBe(1)
    expect(reports.find((report) => report.stratum === 'noanswer')!.noAnswerFalsePositiveRate!.mean).toBe(0)
  })
})
