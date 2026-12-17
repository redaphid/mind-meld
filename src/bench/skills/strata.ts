import { contentWords } from '../lexical.js'
import { sharesDescriptionWord } from './lexical.js'
import type { Skill, SkillCorpus, SkillQuery, SkillStratum } from './types.js'

// Does the query text appear, case-insensitively, in the shown text — as one
// run or as every content word? Keyword queries are identifiers, error strings
// and file names copied verbatim, so substring is the right test where the
// paraphrase check wants token overlap.
export const appearsVerbatim = (query: string, shown: string): boolean => {
  const q = query.trim().toLowerCase()
  if (!q) return false
  const haystack = shown.toLowerCase()
  if (haystack.includes(q)) return true
  const words = contentWords(query)
  return words.length > 0 && words.every((word) => haystack.includes(word))
}

const shownOf = (skill: Skill): string => `${skill.name} ${skill.description} ${skill.body}`

// A noanswer query must match nothing: any description word shared, or any
// verbatim run, means a full-text arm can legitimately return a skill and the
// item is not a no-answer case.
export const isNoAnswer = (query: string, corpus: SkillCorpus): boolean =>
  corpus.skills.every((skill) => !sharesDescriptionWord(query, skill) && !appearsVerbatim(query, shownOf(skill)))

export type SkillQueryIssue = {
  queryId: string
  stratum: SkillStratum
  reason: string
}

// Check the invariants a stratum's construction promises. `natural` and `real`
// carry none that code can see — natural is human phrasing and real is a
// recovered search — so they pass. `paraphrase` must not reuse a description
// word, `keyword` must appear verbatim, and `noanswer` must match nothing.
export const skillQueryIssues = (query: SkillQuery, corpus: SkillCorpus): SkillQueryIssue[] => {
  const byId = new Map(corpus.skills.map((skill) => [skill.id, skill]))
  const gold = query.goldSkillIds.map((id) => byId.get(id)).filter((skill): skill is Skill => skill !== undefined)
  const issue = (reason: string): SkillQueryIssue[] => [{ queryId: query.id, stratum: query.stratum, reason }]

  switch (query.stratum) {
    case 'paraphrase': {
      const shared = gold.filter((skill) => sharesDescriptionWord(query.text, skill))
      return shared.length === 0
        ? []
        : issue(`shares a description word with ${shared.map((skill) => skill.id).join(', ')}`)
    }
    case 'keyword': {
      if (gold.length === 0) return issue('keyword query has no gold skill in the corpus')
      const missing = gold.filter((skill) => !appearsVerbatim(query.text, shownOf(skill)))
      return missing.length === 0
        ? []
        : issue(`not found verbatim in ${missing.map((skill) => skill.id).join(', ')}`)
    }
    case 'noanswer':
      return isNoAnswer(query.text, corpus) ? [] : issue('matches a skill by term or substring')
    case 'natural':
    case 'real':
      return []
  }
}
