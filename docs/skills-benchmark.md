# Skill-routing benchmark

The session bench in [retrieval-benchmark.md](retrieval-benchmark.md) measures
whether search finds the right conversation. This one measures a different
question: given a task phrasing, which skill should load?

The corpus is a directory of `SKILL.md` files. Routing sees the `name` and
`description` frontmatter; the body is carried for a later digest and is never
scored. The code lives in `src/bench/skills/` and is pure. A caller passes the
corpus and the queries in, so a run never reads a personal directory on its own.

## What it measures

Each query belongs to one stratum:

| Stratum | Query | Gold |
|---|---|---|
| `natural` | written by a person from a task, as they would type it | the skill for that task |
| `paraphrase` | the same, sharing no stemmed content word with the description (checked in code) | the skill |
| `keyword` | an identifier, error string or file name copied verbatim from the skill (checked in code) | the skill |
| `noanswer` | gibberish, or a plausible topic verified absent | none |
| `real` | a search an agent actually ran, recovered from transcripts | the skills it opened |

`paraphrase` is biased against full-text search by construction, so reports
label it `biasedAgainst: "text"` and the `headline` group leaves it out along
with `noanswer`.

Per stratum, over queries: nDCG@10, gold MRR, gold recall@10, mean grade of the
top 5, junk@5 (share of the top 5 graded 0), latency p50/p90, and the
no-answer false-positive rate (any result on a `noanswer` query). Gold is grade
3 unless a judgment says otherwise; a result nobody judged is grade 0.

The invariants in `strata.ts` are checked with `skillQueryIssues`. A generated
query set should run through them before it is frozen.

## Systems

A system is any file exporting `searchWithDiagnostics`, the same shape the
session bench loads, and the runner loads one file per arm:

```ts
type SkillSearchFn = (params: {
  query: string
  limit: number
  corpus: SkillCorpus
  params?: Record<string, unknown>
}) => Promise<{ results: { skill_id: string; score: number }[]; degraded: SkillDegradation | null }>
```

Built-in arms:

| Arm | Ranking |
|---|---|
| `text` | Okapi BM25 over name and description tokens |
| `embed` | cosine against bge-m3 vectors from mind-meld's Ollama client |
| `hybrid` | reciprocal rank fusion of the two, via `src/mcp/rrf.ts` |

A config file merges over the built-ins, so an arm can live in another checkout
or worktree without a code change here:

```json
{
  "systems": {
    "hybrid-from-other-checkout": { "module": "../other-worktree/src/.../hybrid.ts" },
    "text-limit-20": { "params": { "limit": 20 } }
  }
}
```

The embed arm caches corpus vectors per corpus object and embeds only the query
per search. A failed embed degrades to full text and the run counts it, the way
a hybrid session search falls back to Postgres full-text.

## What is not here yet

This is the first slice, and the harness is the modules plus their tests. Left
for the next change:

- A query builder and the Haiku judge the session bench uses, to turn a corpus
  into a frozen query set with graded judgments.
- A CLI entry point and a `pnpm run skills-bench` script over the module API.
- A manifest/freeze check, so a scored set cannot move under a run.
- The `real` stratum is modeled and reported but cannot yet honor search time,
  because the corpus carries no per-skill timestamp.
