import { describe, expect, it } from 'vitest'
import { createEmbedSearch, type Embedder } from './embed.js'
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

// A deterministic stand-in for bge-m3: a two-axis vector where the query's
// vocabulary decides the nearest skill.
const fakeEmbed: Embedder = async (texts) =>
  texts.map((text) => {
    const lower = text.toLowerCase()
    if (lower.includes('postgres') || lower.includes('database')) return [1, 0]
    if (lower.includes('image') || lower.includes('picture')) return [0, 1]
    return [0.3, 0.3]
  })

describe('createEmbedSearch', () => {
  it('ranks the skill nearest the query vector', async () => {
    const search = createEmbedSearch(fakeEmbed)
    const database = await search({ query: 'database queries', limit: 10, corpus })
    expect(database.results[0].skill_id).toBe('postgres/SKILL.md')

    const picture = await search({ query: 'draw a picture', limit: 10, corpus })
    expect(picture.results[0].skill_id).toBe('imagegen/SKILL.md')
  })

  it('embeds the corpus once and the query per search', async () => {
    let embedded = 0
    const counting: Embedder = async (texts) => {
      embedded += texts.length
      return texts.map(() => [1, 0])
    }
    const search = createEmbedSearch(counting)
    await search({ query: 'first', limit: 10, corpus })
    const afterFirst = embedded
    await search({ query: 'second', limit: 10, corpus })
    expect(afterFirst).toBe(corpus.skills.length + 1)
    expect(embedded).toBe(afterFirst + 1)
  })

  it('degrades rather than throwing when a query vector comes back null', async () => {
    const search = createEmbedSearch(async (texts) => texts.map(() => null))
    const outcome = await search({ query: 'anything', limit: 10, corpus })
    expect(outcome.results).toEqual([])
    expect(outcome.degraded?.reason).toMatch(/null/)
  })

  it('degrades when the embedder rejects', async () => {
    const search = createEmbedSearch(async () => {
      throw new Error('ollama down')
    })
    const outcome = await search({ query: 'anything', limit: 10, corpus })
    expect(outcome.results).toEqual([])
    expect(outcome.degraded?.reason).toBe('ollama down')
  })

  it('returns nothing for an empty query without embedding', async () => {
    const search = createEmbedSearch(async () => {
      throw new Error('should not be called')
    })
    expect(await search({ query: '   ', limit: 10, corpus })).toEqual({ results: [], degraded: null })
  })
})
