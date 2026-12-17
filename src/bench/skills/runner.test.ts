import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resolveSkillSystems, runSkillBench } from './runner.js'
import type { SkillCorpus, SkillQuery } from './types.js'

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
  ],
}

const queries: SkillQuery[] = [
  {
    id: 'n1',
    stratum: 'natural',
    text: 'how do I query the database safely',
    goldSkillIds: ['postgres/SKILL.md'],
    sourceNote: 'fixture',
  },
  { id: 'k1', stratum: 'keyword', text: 'imagegen', goldSkillIds: ['imagegen/SKILL.md'], sourceNote: 'fixture' },
  { id: 'x1', stratum: 'noanswer', text: 'quantum knitting patterns', goldSkillIds: [], sourceNote: 'fixture' },
]

const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'skills-bench-runner-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('resolveSkillSystems', () => {
  it('rejects a name it does not know', () => {
    expect(() => resolveSkillSystems(['nope'])).toThrow(/unknown skill system nope/)
  })
})

describe('runSkillBench', () => {
  it('runs a builtin arm and reports per-stratum metrics', async () => {
    const { runs, reports } = await runSkillBench({ corpus, queries, systems: ['text'] })
    expect(runs).toHaveLength(3)
    expect(reports.map((report) => report.stratum)).toEqual(['natural', 'keyword', 'noanswer', 'headline'])
    const natural = reports.find((report) => report.stratum === 'natural')!
    expect(natural.n).toBe(1)
    expect(natural.mrr!.mean).toBe(1)
    expect(reports.find((report) => report.stratum === 'noanswer')!.noAnswerFalsePositiveRate!.mean).toBe(0)
  })

  it('loads a system from a module named relative to the config file', async () => {
    writeFileSync(
      path.join(dir, 'fixed.mjs'),
      `export const searchWithDiagnostics = async ({ limit }) => ({\n` +
        `  results: [\n` +
        `    { skill_id: 'imagegen/SKILL.md', score: 9 },\n` +
        `    { skill_id: 'postgres/SKILL.md', score: 1 },\n` +
        `  ].slice(0, limit),\n` +
        `  degraded: null,\n` +
        `})\n`
    )
    writeFileSync(path.join(dir, 'systems.json'), JSON.stringify({ systems: { fixed: { module: './fixed.mjs' } } }))
    const config = path.join(dir, 'systems.json')

    const { reports } = await runSkillBench({ corpus, queries, systems: ['fixed'], config })
    // The fixed arm puts postgres second, so the natural query scores MRR 0.5
    // even though gold is recallable.
    const natural = reports.find((report) => report.stratum === 'natural')!
    expect(natural.mrr!.mean).toBe(0.5)
    expect(natural.recall10!.mean).toBe(1)
  })
})
