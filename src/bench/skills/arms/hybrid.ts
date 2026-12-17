import { fuseRanks } from '../../../mcp/rrf.js'
import { generateEmbeddings } from '../../../embeddings/ollama.js'
import { bm25Rank } from './text.js'
import { createEmbedSearch, type Embedder } from './embed.js'
import type { SkillCorpus, SkillResult, SkillSearchFn } from '../types.js'

// Reciprocal rank fusion over the text and embed arms. RRF wants numeric ids,
// so each ranked skill id maps to its corpus index; the corpus array is the
// stable id space for the life of a run.
export const rrfFuse = (corpus: SkillCorpus, lists: string[][], limit: number): SkillResult[] => {
  const indexOf = new Map(corpus.skills.map((skill, i) => [skill.id, i]))
  const ranked = lists.map((list) =>
    list.map((id) => indexOf.get(id)).filter((index): index is number => index !== undefined)
  )
  return [...fuseRanks(ranked).entries()]
    .map(([index, score]) => ({ skill_id: corpus.skills[index].id, score }))
    .sort((a, b) => b.score - a.score || a.skill_id.localeCompare(b.skill_id))
    .slice(0, limit)
}

// A degraded embed arm leaves full text behind rather than failing the search,
// exactly as a hybrid session search falls back to full text. The degradation
// propagates so the run counts it instead of silently scoring a text-only
// result as a semantic one.
export const createHybridSearch = (embed: Embedder): SkillSearchFn => {
  const embedSearch = createEmbedSearch(embed)
  return async (params) => {
    const [textResults, embedOutcome] = await Promise.all([
      Promise.resolve(bm25Rank(params.corpus, params.query, params.limit)),
      embedSearch(params),
    ])
    const results = rrfFuse(
      params.corpus,
      [textResults.map((result) => result.skill_id), embedOutcome.results.map((result) => result.skill_id)],
      params.limit
    )
    return { results, degraded: embedOutcome.degraded }
  }
}

export const searchWithDiagnostics = createHybridSearch(generateEmbeddings)
