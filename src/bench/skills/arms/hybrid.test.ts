import { describe, expect, it } from 'vitest'
import { createHybridSearch, rrfFuse } from './hybrid.js'
import type { Embedder } from './embed.js'
import type { SkillCorpus } from '../types.js'

const corpus: SkillCorpus = {
  skills: [
    {
      id: 'postgres/SKILL.md',
      name: 'postgres',
      description: 'Inspect a Postgres database and run safe queries',
      body: '',
      path: 'postgres/SKILL.md',
    },
    { id: 'imagegen/SKILL.md', name: 'imagegen', description: 'Generate images from a text prompt', body: '', path: 'imagegen/SKILL.md' },
    { id: 'slides/SKILL.md', name: 'slides', description: 'Build a slide deck', body: '', path: 'slides/SKILL.md' },
  ],
}

const fakeEmbed: Embedder = async (texts) =>
  texts.map((text) => {
    const lower = text.toLowerCase()
    if (lower.includes('postgres') || lower.includes('database')) return [1, 0]
    if (lower.includes('image')) return [0, 1]
    return [0.3, 0.3]
  })

describe('rrfFuse', () => {
  it('ranks a skill both lists put first above either list favourite', () => {
    const fused = rrfFuse(
      corpus,
      [
        ['imagegen/SKILL.md', 'postgres/SKILL.md'],
        ['imagegen/SKILL.md', 'slides/SKILL.md'],
      ],
      10
    )
    expect(fused[0].skill_id).toBe('imagegen/SKILL.md')
  })
})

describe('createHybridSearch', () => {
  it('fuses text and embed ranks', async () => {
    const search = createHybridSearch(fakeEmbed)
    const outcome = await search({ query: 'postgres database', limit: 10, corpus })
    expect(outcome.results[0].skill_id).toBe('postgres/SKILL.md')
    expect(outcome.degraded).toBeNull()
  })

  it('falls back to text results and reports degraded when embedding fails', async () => {
    const search = createHybridSearch(async () => {
      throw new Error('ollama down')
    })
    const outcome = await search({ query: 'postgres database', limit: 10, corpus })
    expect(outcome.degraded?.reason).toBe('ollama down')
    expect(outcome.results[0].skill_id).toBe('postgres/SKILL.md')
  })
})
