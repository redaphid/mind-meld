import { generateEmbeddings } from '../../../embeddings/ollama.js'
import { routableText } from '../lexical.js'
import type { SkillCorpus, SkillResult, SkillSearchFn } from '../types.js'

// The one thing the embed arm needs from outside: a batch embedder. Injected so
// the ranking is testable without Ollama, and defaulted to mind-meld's client
// so a real run reuses the same bge-m3 path search does.
export type Embedder = (texts: string[]) => Promise<(number[] | null)[]>

const cosine = (a: number[] | null | undefined, b: number[] | null | undefined): number => {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denominator = Math.sqrt(normA) * Math.sqrt(normB)
  return denominator === 0 ? 0 : dot / denominator
}

const embedSkills = async (corpus: SkillCorpus, embed: Embedder): Promise<Map<string, number[]>> => {
  const vectors = await embed(corpus.skills.map((skill) => routableText(skill) || skill.id))
  const byId = new Map<string, number[]>()
  corpus.skills.forEach((skill, i) => {
    const vector = vectors[i]
    if (vector) byId.set(skill.id, vector)
  })
  return byId
}

// The corpus vectors are computed once per corpus object and reused across the
// run's queries. A null vector (Ollama refused the text) simply scores 0 for
// that skill rather than failing the search.
export const createEmbedSearch = (embed: Embedder): SkillSearchFn => {
  let cachedCorpus: SkillCorpus | null = null
  let cachedVectors = new Map<string, number[]>()

  return async ({ query, limit, corpus }) => {
    if (!query.trim()) return { results: [], degraded: null }
    try {
      if (corpus !== cachedCorpus) {
        cachedVectors = await embedSkills(corpus, embed)
        cachedCorpus = corpus
      }
      const [queryVector] = await embed([query])
      if (!queryVector) {
        return { results: [], degraded: { cause: 'unavailable', reason: 'query embedding came back null' } }
      }
      const scored: SkillResult[] = corpus.skills.map((skill) => ({
        skill_id: skill.id,
        score: cosine(queryVector, cachedVectors.get(skill.id)),
      }))
      scored.sort((a, b) => b.score - a.score || a.skill_id.localeCompare(b.skill_id))
      return { results: scored.slice(0, limit), degraded: null }
    } catch (error) {
      return {
        results: [],
        degraded: { cause: 'unavailable', reason: error instanceof Error ? error.message : String(error) },
      }
    }
  }
}

export const searchWithDiagnostics = createEmbedSearch(generateEmbeddings)
