import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { loadSkillCorpus, parseSkill } from './loader.js'

const root = mkdtempSync(path.join(os.tmpdir(), 'skills-bench-loader-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const write = (relative: string, content: string) => {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

describe('parseSkill', () => {
  it('reads name and description frontmatter and keeps the body', () => {
    const skill = parseSkill(
      'imagegen/SKILL.md',
      '---\nname: imagegen\ndescription: Generate images from text\n---\n# Imagegen\nbody text\n'
    )
    expect(skill).toMatchObject({
      id: 'imagegen/SKILL.md',
      name: 'imagegen',
      description: 'Generate images from text',
    })
    expect(skill.body).toContain('# Imagegen')
  })

  it('falls back to the directory name and an empty description when frontmatter is missing', () => {
    const skill = parseSkill('postgres/SKILL.md', 'no frontmatter here')
    expect(skill.name).toBe('postgres')
    expect(skill.description).toBe('')
    expect(skill.body).toBe('no frontmatter here')
  })
})

describe('loadSkillCorpus', () => {
  it('finds nested SKILL.md files, ignores other files, and sorts by id', async () => {
    write('b/SKILL.md', '---\nname: beta\ndescription: second\n---\nb\n')
    write('a/SKILL.md', '---\nname: alpha\ndescription: first\n---\na\n')
    write('a/notes.md', 'not a skill')
    write('a/reference.md', 'also not a skill')
    const corpus = await loadSkillCorpus(root)
    expect(corpus.skills.map((skill) => skill.id)).toEqual(['a/SKILL.md', 'b/SKILL.md'])
    expect(corpus.skills.map((skill) => skill.name)).toEqual(['alpha', 'beta'])
  })
})
