import { describe, expect, it } from 'vitest'
import { appearsVerbatim, isNoAnswer, skillQueryIssues } from './strata.js'
import type { SkillCorpus, SkillQuery } from './types.js'

const corpus: SkillCorpus = {
  skills: [
    {
      id: 'postgres/SKILL.md',
      name: 'postgres',
      description: 'Inspect a Postgres database and run safe queries',
      body: 'psql connection handling',
      path: 'postgres/SKILL.md',
    },
    {
      id: 'imagegen/SKILL.md',
      name: 'imagegen',
      description: 'Generate images from a text prompt',
      body: '',
      path: 'imagegen/SKILL.md',
    },
  ],
}

const query = (overrides: Partial<SkillQuery>): SkillQuery => ({
  id: 'q',
  stratum: 'natural',
  text: '',
  goldSkillIds: [],
  sourceNote: '',
  ...overrides,
})

describe('appearsVerbatim', () => {
  it('matches a copied identifier as one run', () => {
    expect(appearsVerbatim('psql connection', 'psql connection handling')).toBe(true)
  })

  it('matches when every content word appears', () => {
    expect(appearsVerbatim('Generate images', 'imagegen Generate images from a prompt')).toBe(true)
  })

  it('is false when a content word is missing', () => {
    expect(appearsVerbatim('generate pictures', 'Generate images from a prompt')).toBe(false)
  })
})

describe('isNoAnswer', () => {
  it('is false when a description word is shared', () => {
    expect(isNoAnswer('postgres', corpus)).toBe(false)
  })

  it('is true for a topic absent from every skill', () => {
    expect(isNoAnswer('quantum knitting patterns', corpus)).toBe(true)
  })
})

describe('skillQueryIssues', () => {
  it('flags a paraphrase query that reuses a description word', () => {
    const issues = skillQueryIssues(
      query({ stratum: 'paraphrase', text: 'inspect a Postgres database', goldSkillIds: ['postgres/SKILL.md'] }),
      corpus
    )
    expect(issues).toHaveLength(1)
    expect(issues[0].reason).toMatch(/shares a description word/)
  })

  it('passes a paraphrase query with no shared stem', () => {
    const issues = skillQueryIssues(
      query({ stratum: 'paraphrase', text: 'query a relational store', goldSkillIds: ['postgres/SKILL.md'] }),
      corpus
    )
    expect(issues).toEqual([])
  })

  it('requires a keyword query to appear verbatim in the gold skill', () => {
    expect(
      skillQueryIssues(query({ stratum: 'keyword', text: 'Generate images', goldSkillIds: ['imagegen/SKILL.md'] }), corpus)
    ).toEqual([])
    expect(
      skillQueryIssues(
        query({ stratum: 'keyword', text: 'generate pictures', goldSkillIds: ['imagegen/SKILL.md'] }),
        corpus
      )
    ).toHaveLength(1)
  })

  it('rejects a noanswer query that matches, and accepts one that does not', () => {
    expect(skillQueryIssues(query({ stratum: 'noanswer', text: 'postgres' }), corpus)).toHaveLength(1)
    expect(skillQueryIssues(query({ stratum: 'noanswer', text: 'quantum knitting patterns' }), corpus)).toEqual([])
  })
})
