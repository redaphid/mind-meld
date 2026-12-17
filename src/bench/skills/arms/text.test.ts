import { describe, expect, it } from 'vitest'
import { bm25Rank } from './text.js'
import type { SkillCorpus } from '../types.js'

const corpus: SkillCorpus = {
  skills: [
    {
      id: 'postgres/SKILL.md',
      name: 'postgres',
      description: 'Inspect a Postgres database and run safe queries',
      body: 'psql',
      path: 'postgres/SKILL.md',
    },
    { id: 'imagegen/SKILL.md', name: 'imagegen', description: 'Generate images from a text prompt', body: '', path: 'imagegen/SKILL.md' },
    { id: 'slides/SKILL.md', name: 'slides', description: 'Build a slide deck', body: '', path: 'slides/SKILL.md' },
  ],
}

describe('bm25Rank', () => {
  it('ranks the skill whose name and description match the query terms', () => {
    const ranked = bm25Rank(corpus, 'postgres database queries', 10)
    expect(ranked[0].skill_id).toBe('postgres/SKILL.md')
    expect(ranked[0].score).toBeGreaterThan(0)
  })

  it('returns nothing for an empty query', () => {
    expect(bm25Rank(corpus, '', 10)).toEqual([])
  })

  it('returns nothing when no term matches', () => {
    expect(bm25Rank(corpus, 'quantum knitting', 10)).toEqual([])
  })

  it('respects the limit', () => {
    expect(bm25Rank(corpus, 'postgres imagegen slides', 1)).toHaveLength(1)
  })
})
