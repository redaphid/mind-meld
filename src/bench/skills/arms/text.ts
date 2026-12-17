import { contentWords } from '../../lexical.js'
import { routableTokens } from '../lexical.js'
import type { SkillCorpus, SkillResult, SkillSearchFn } from '../types.js'

// Okapi BM25 over name + description tokens. The session bench's text arm is
// Postgres full-text; skills have no database, and a corpus this small needs
// nothing heavier than the standard tf-idf saturation.
const K1 = 1.2
const B = 0.75

type Doc = { id: string; termFreq: Map<string, number>; length: number }

const termFreq = (tokens: string[]): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

const documents = (corpus: SkillCorpus): Doc[] =>
  corpus.skills.map((skill) => {
    const tokens = routableTokens(skill)
    return { id: skill.id, termFreq: termFreq(tokens), length: tokens.length }
  })

export const bm25Rank = (corpus: SkillCorpus, query: string, limit: number): SkillResult[] => {
  const terms = contentWords(query)
  if (terms.length === 0) return []
  const docs = documents(corpus)
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1)

  const documentFrequency = new Map<string, number>()
  for (const term of terms)
    documentFrequency.set(term, docs.filter((doc) => doc.termFreq.has(term)).length)

  const scored = docs
    .map((doc) => {
      let score = 0
      for (const term of terms) {
        const frequency = doc.termFreq.get(term)
        if (!frequency) continue
        const df = documentFrequency.get(term) ?? 0
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))
        score += (idf * (frequency * (K1 + 1))) / (frequency + K1 * (1 - B + (B * doc.length) / averageLength))
      }
      return { skill_id: doc.id, score }
    })
    .filter((result) => result.score > 0)

  scored.sort((a, b) => b.score - a.score || a.skill_id.localeCompare(b.skill_id))
  return scored.slice(0, limit)
}

export const searchWithDiagnostics: SkillSearchFn = async ({ query, limit, corpus }) => ({
  results: bm25Rank(corpus, query, limit),
  degraded: null,
})
