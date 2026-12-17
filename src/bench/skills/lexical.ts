import { sharedContentWords, tokenize } from '../lexical.js'
import type { Skill } from './types.js'

// What routing sees for a skill: the name and the description. The name is
// repeated once because it is the skill's own identifier — "imagegen" and
// "postgres" are what a task phrasing is most likely to echo — and BM25 counts
// it as a second occurrence rather than needing a field-weight knob this slice
// does not yet tune.
export const routableText = (skill: Skill): string => `${skill.name} ${skill.name} ${skill.description}`

export const routableTokens = (skill: Skill): string[] => tokenize(routableText(skill))

// A `paraphrase` query must not reuse the description's words, or it would be
// a keyword query wearing a natural-language coat. Reuses the session bench's
// generous 5-letter-prefix stem so "migrating" and "migration" count as shared.
export const sharesDescriptionWord = (query: string, skill: Skill): boolean =>
  sharedContentWords(query, skill.description).length > 0
