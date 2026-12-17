import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseFrontmatter } from '../../parsers/claude-memory.js'
import type { Skill, SkillCorpus } from './types.js'

const SKILL_FILE = 'skill.md'

// Parse one SKILL.md. A missing or unreadable frontmatter is not fatal: the
// directory name stands in for the name and an empty description still indexes
// the body, so a malformed skill shows up as a poor result rather than
// vanishing from the shelf. This is the boundary where disk bytes become a
// typed Skill; everything downstream trusts it.
export const parseSkill = (relativePath: string, raw: string): Skill => {
  const { fields, body } = parseFrontmatter(raw)
  const directory = path.posix.dirname(toPosix(relativePath))
  const fallback = directory === '.' ? path.posix.basename(toPosix(relativePath), '.md') : path.posix.basename(directory)
  return {
    id: toPosix(relativePath),
    name: fields.name ?? fallback,
    description: fields.description ?? '',
    body,
    path: relativePath,
  }
}

const toPosix = (file: string): string => file.split(path.sep).join('/')

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist'])

const walk = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      files.push(...(await walk(full)))
    } else if (entry.isFile() && entry.name.toLowerCase() === SKILL_FILE) {
      files.push(full)
    }
  }
  return files
}

// Load every SKILL.md under `dir`, sorted by relative path so ids and reports
// are deterministic run to run.
export const loadSkillCorpus = async (dir: string): Promise<SkillCorpus> => {
  const files = (await walk(dir)).sort()
  const skills = await Promise.all(
    files.map(async (file) => parseSkill(toPosix(path.relative(dir, file)), await readFile(file, 'utf8')))
  )
  return { skills }
}
