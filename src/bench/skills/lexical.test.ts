import { describe, expect, it } from 'vitest'
import { routableText, routableTokens, sharesDescriptionWord } from './lexical.js'
import type { Skill } from './types.js'

const skill = (overrides: Partial<Skill>): Skill => ({
  id: 'x/SKILL.md',
  name: 'x',
  description: '',
  body: '',
  path: 'x/SKILL.md',
  ...overrides,
})

describe('routableText', () => {
  it('repeats the name and includes the description', () => {
    expect(routableText(skill({ name: 'imagegen', description: 'Generate images' }))).toBe(
      'imagegen imagegen Generate images'
    )
  })

  it('tokenizes the name and description, dropping stopwords', () => {
    expect(routableTokens(skill({ name: 'postgres', description: 'Inspect a database' }))).toEqual([
      'postgres',
      'postgres',
      'inspect',
      'database',
    ])
  })
})

describe('sharesDescriptionWord', () => {
  it('counts a shared 5-letter stem as reuse', () => {
    expect(sharesDescriptionWord('database migrations', skill({ description: 'Running a migration safely' }))).toBe(true)
  })

  it('is false when the query shares no description word', () => {
    expect(sharesDescriptionWord('draw a picture', skill({ description: 'Running a migration safely' }))).toBe(false)
  })

  it('reads the description, not the name', () => {
    expect(sharesDescriptionWord('postgres', skill({ name: 'postgres', description: 'query a relational store' }))).toBe(
      false
    )
  })
})
