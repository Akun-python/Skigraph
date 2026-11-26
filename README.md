<p align="center">
  <img src="logo.png" alt="SkillGraph logo" width="360">
</p>

<h1 align="center">SkillGraph</h1>

<p align="center">
  <strong>Contract-checked orchestration for agent skills, scientific workflows, and reproducible outputs.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-2563eb?style=for-the-badge" alt="License: Apache 2.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Requires Node.js 22 or newer"></a>
  <a href="tsconfig.json"><img src="https://img.shields.io/badge/Built%20with-TypeScript-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="Built with TypeScript"></a>
  <a href="src/adapters/mcp"><img src="https://img.shields.io/badge/Interface-CLI%20%2B%20MCP-7c3aed?style=for-the-badge" alt="CLI and MCP interfaces"></a>
</p>

<p align="center">
  <a href="skills/README.md"><img src="https://img.shields.io/badge/Bundled%20skills-31-0d9488?style=flat-square" alt="31 bundled workflow skills"></a>
  <a href=".skill-workflows/workflows"><img src="https://img.shields.io/badge/Paper%20workflows-5-0284c7?style=flat-square" alt="5 scientific paper workflow families"></a>
  <a href="https://github.com/Akun-python/Skigraph/stargazers"><img src="https://img.shields.io/github/stars/Akun-python/Skigraph?style=flat-square&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/Akun-python/Skigraph/issues"><img src="https://img.shields.io/github/issues/Akun-python/Skigraph?style=flat-square" alt="GitHub issues"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href=".skill-workflows/README.md">Workflow guide</a> ·
  <a href="skills/README.md">Skill library</a> ·
  <a href="#mcp-adapter">MCP integration</a> ·
  <a href="https://github.com/Akun-python/Skigraph/issues">Report an issue</a>
</p>

<p align="center">
  <b>Languages:</b>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a>
</p>

---

## ✨ Why SkillGraph?

### The story: a folder full of skills is not a workflow

A team starts with twenty `SKILL.md` packages. The agent looks magical: it can
search literature, design experiments, run statistics, draw figures and draft a
paper. Six months later the repository has three hundred skills, contributed by
different teams, in different styles, with overlapping names.

The magic turns into skill roulette.

The agent is asked to "write a rigorous paper". It sees hundreds of plausible
instructions at once and has to guess which ones apply, in what order, with which
inputs, and whether the previous step actually produced what the next one needs.
Symptoms appear one by one:

- **Selection by vibes.** The right skill exists, but the agent picks a similar
  one, or loads ten that contradict each other.
- **Context bloat.** Every skill competes for the context window, leaving less
  room for the actual data and reasoning.
- **Broken hand-offs.** Stage B assumes a file that stage A never wrote; nobody
  notices until the final output is wrong.
- **No provenance.** It is impossible to say which skill version produced which
  claim, figure or dataset.
- **No recovery.** One failed step restarts a forty-minute conversation instead
  of resuming one visit.
- **Fake teamwork.** "Multiple agents" means chat roles. There is no join
  barrier, no shared artifact contract and no deterministic hand-off.
- **Harness lock-in.** The workflow lives inside one vendor's runtime and cannot
  move to another agent harness.

At that point the bottleneck is no longer **skill quality**. It is
**orchestration**: which skills run, in what order, with which artifacts, under
which budget, and who is allowed to say "done".

### The shift: from skill search to graph execution

SkillGraph turns the library into an executable graph. A workflow declares
stages, not a giant prompt. Each stage activates only the skills it needs,
receives resolved artifact paths, and must satisfy an output contract before the
graph advances.

```text
300 available skills
        │
        ▼
  ┌───────────────┐   activate 1–3 skills   ┌────────────────┐
  │ Graph router  │ ──────────────────────▶ │ Focused stage  │
  │ edge + budget │                         │ skill + inputs │
  └───────────────┘                         └───────┬────────┘
                                                    │ artifacts + result
                                                    ▼
                                          contract check → next stage
```

> In a large skill library, SkillGraph is the difference between
> **“a model with 300 tools”** and **“a workflow that knows which 3 tools matter
> right now — and can prove what they produced.”**

### Why it matters as the skill library grows

| Challenge at scale | Without a graph | With SkillGraph |
|---|---|---|
| **Skill selection** | The model guesses from hundreds of descriptions | Edges and contracts choose the stage's active skills |
| **Context budget** | All skills compete for one window | Only the current stage's `SKILL.md` files are loaded |
| **Correct hand-offs** | Missing artifacts surface at the end | Required inputs and outputs are checked at every visit |
| **Parallel specialists** | "Roles" in one conversation | Real fan-out, persisted frontier and `join: all` barriers |
| **Failure recovery** | Restart the conversation | Resume the exact visit, artifact and loop frame |
| **Governance** | No one knows which skill version ran | Skill pins, SHA-256 artifact hashes, schemas and event logs |
| **Reuse** | Copy prompts between projects | Compose workflows, subgraphs and multi-skill stages |
| **Harness freedom** | Tied to one agent runtime | Same graph runs via CLI, MCP or a harness adapter |

### What you get

| 🧩 Compose | 🔒 Validate | 🔄 Recover |
|:---|:---|:---|
| Combine one or more `SKILL.md` packages in each YAML stage. | Check declared artifacts, path boundaries, hashes, and optional JSON Schemas. | Persist visits and checkpoints; pause, resume, retry, and loop within budgets. |
| **🔬 Research workflows** | **🔌 Agent integration** | **📦 Clone and build** |
| Five paper workflow families covering empirical research, ML, medicine, bioinformatics, and surveys. | Use the CLI, MCP stdio server, or a custom host agent. | All 31 registered skills are bundled in `skills/`; no separate `.vendor` checkout needed. |

> [!IMPORTANT]
> SkillGraph is an orchestration engine, not a scientific certification service or an OS sandbox. Artifact checks, passing tests, and a compiled PDF do **not** establish scientific validity, ethics approval, or publication readiness. Host tools retain their own permissions; external models, data, Python packages, and TeX tooling must be configured separately.

<details>
<summary><strong>📚 Explore the documentation</strong></summary>

- [Quick start](#quick-start) · [Agent driver](#real-agent-driver)
- [How it works](#how-the-mechanism-works) · [Core concepts](#core-concepts)
- [Scientific workflows](#scientific-paper-workflows) · [Bundled skills](skills/README.md)
- [Workflow contract](#workflow-contract) · [CLI commands](#cli-commands) · [MCP adapter](#mcp-adapter)
- [Quality checks](#validation-and-quality-gates) · [Security](#security-and-stability)
- [Contributing](#contributing) · [License](#license)

</details>

## What SkillGraph Means

SkillGraph is an orchestration layer between an AI agent and the skills that the
agent uses.

An agent is good at reasoning and making decisions, but a long task becomes
fragile when every step is only an informal prompt. SkillGraph turns those steps
into a **typed, bounded, resumable graph**:

```text
User prompt
    │
    ▼
┌──────────────┐      ┌──────────────┐      ┌──────────────┐
│ Agent stage  │ ───▶ │ Skill stage  │ ───▶ │ Artifact     │
│ task + input │      │ SKILL.md     │      │ contract     │
└──────────────┘      └──────────────┘      └──────────────┘
                                                  │
                                                  ▼
                                           Next stage / loop
```

The graph is the source of truth for **what happens next**, while the host agent
remains responsible for the actual scientific or engineering work. This makes a
workflow portable across Pi, an MCP client, a CLI agent, or a custom runtime.

## How the Mechanism Works

```mermaid
flowchart LR
    A["YAML workflow"] --> B["Resolve inputs + skills"]
    B --> C["Host agent + tools"]
    C --> D["Files + node_result.json"]
    D --> E{"Contract checks"}
    E -->|accepted| F["Persist state + route"]
    E -->|invalid| G["Reject submission"]
    F --> H["Next stage / bounded repair"]
    H --> B
```

The host agent executes tools; the engine validates submissions and routes the graph.

SkillGraph does not ask an agent to complete a long task in one unstructured
conversation. It turns the task into a sequence of explicit state transitions.
Each transition has four parts:

1. **Stage definition** — a YAML node declares the task, active skill bundle,
   inputs, required outputs, visit limit and optional decision fields.
2. **Context resolution** — before activation, the engine resolves input and
   artifact references to the exact files produced by earlier visits. Missing
   required inputs stop the run; branch-specific inputs can be marked optional.
3. **Agent execution** — the host agent loads the active `SKILL.md` files,
   performs the stage using its tools, and writes files into the stage output
   directory.
4. **Contracted commit** — the agent submits `node_result.json`; the engine
   verifies the declared files, hashes them, records them in run state, evaluates
   the next edge, and only then activates the next stage.

```text
YAML node
  → resolve inputs and skill pins
  → load one or more SKILL.md contracts
  → agent writes declared files
  → node_result.json
  → artifact/path/schema/hash validation
  → deterministic edge selection
  → next node or bounded loop
```

This separation is the central design principle: **the agent produces content;
the graph decides whether that content is admissible and what happens next**.

### State, provenance, and reproducibility

Every run records a manifest containing the workflow version, graph hash, active
skill hashes, session, inputs and timestamps. Every stage receives a unique
`visit_id`. Every accepted artifact records its producing node, visit, relative
path, byte size, SHA-256 hash and validation time.

As a result, a downstream stage does not receive an ambiguous label such as
"the latest manuscript". It receives a concrete path such as:

```text
runs/<run>/stages/review/visits/<visit>/outputs/manuscript_under_review.md
```

A graph or skill change invalidates the corresponding run instead of silently
mixing old and new instructions.

### Contracts instead of prompt conventions

A prompt can ask for a paper, but it cannot reliably prove that the paper
contains a methods section, that a figure exists, or that a number came from an
experiment. SkillGraph makes those expectations explicit:

- `inputs` define what a stage is allowed to consume;
- `outputs` define which files it must produce;
- artifact validation checks path boundaries, file existence, size and schemas;
- `decision` fields drive declared branches;
- `priority` resolves competing edges deterministically;
- loop edges impose iteration limits and require changing inputs;
- terminal release gates can validate PDF pages, figures, references and
  reproducibility before completion.

### Multiple skills in one stage

Some tasks need a coordinated set of methods. A node can expose a primary skill
and additional complementary skills:

```yaml
- id: methods
  type: agent
  skill: experimental-design
  skills:
    - experimental-design
    - statistical-power
```

The runner loads every listed `SKILL.md` into the stage context. This allows a
single stage to combine, for example, experimental design with power analysis,
or scientific writing with diagram construction, without merging unrelated
instructions into one oversized skill.

### Branches, loops, and quality feedback

Branches represent real alternatives, not prose instructions. A medical workflow
can select clinical-cohort analysis or meta-analysis; a bioinformatics workflow
can select bulk RNA-seq, single-cell, or microbiome analysis. Each branch
produces its own artifacts and converges through explicitly bound inputs.

Loops declare feedback paths with provenance. Paper release workflows distinguish
figure, citation, formatting, and substantive manuscript repairs, rather than
sending every failure back to drafting. Revision bindings and downstream content
inheritance still require end-to-end validation; a completed stage alone does not
prove that every later consumer used the revised manuscript.

## Core Concepts

### 1. Skill contracts

A skill is a bounded instruction package whose entry point is `SKILL.md`.
SkillGraph pins the skill file with SHA-256 at run start. If the skill changes
while a run is paused, the run refuses to continue silently.

```yaml
skills:
  - id: literature-review
    version: 1
    path: skills/literature-review
    produces: [literature-review]
```

A stage can use one skill or a coordinated skill bundle:

```yaml
- id: methods
  type: agent
  skill: experimental-design
  skills:
    - experimental-design
    - statistical-power
```

The primary `skill` field remains backward-compatible; `skills` declares all
active skill contracts for the stage.

### 2. Artifact contracts

Stages do not merely return text. They declare files that must exist in the
stage output directory:

```yaml
outputs:
  - name: methods
    required: true
  - name: figures
    required: false
```

The engine checks file boundaries, relative paths, size limits, SHA-256 hashes,
and optional JSON Schemas before accepting the stage.

### 3. Explicit data flow

A downstream stage receives a path to a validated upstream artifact:

```yaml
inputs:
  research_plan: "{{artifact:scope:research_plan}}"
  dataset:
    value: "{{artifact:eda:dataset.csv}}"
    required: false
```

`required: false` is important for branch-specific artifacts. For example, a
bioinformatics draft can receive differential-expression results on a bulk
RNA-seq path and cell-marker results on a single-cell path without making either
branch pretend the other artifact exists.

### 4. Deterministic routing

Edges use explicit conditions and priorities:

```yaml
- from: methods
  to: eda
  when: 'result.decision == "quantitative"'
  priority: 20

- from: methods
  to: draft
  when: 'result.decision != "quantitative"'
  priority: 10
```

Ambiguous routes, missing routes, and invalid references are rejected before or
during execution. A plain back-edge is accepted only when its target declares
`max_visits`; the loader then materializes a bounded loop frame instead of
allowing an unbounded cycle.

### 5. Loops and quality gates

A review loop is a real graph loop, not a vague instruction:

```yaml
- from: revise
  to: review
  bind:
    manuscript: "{{artifact:revise:revised_manuscript}}"
  loop:
    id: revision-cycle
    max_iterations: 3
```

This declares that the revised manuscript should be used by the next review;
it is not proof of end-to-end manuscript inheritance. Scientific workflows also
declare release checks for native LaTeX/PDF compilation, venue-specific formatting,
figures, references, and reproducibility. Missing scientific evidence or human
approval must remain unresolved, not be closed by repeated rewriting.

### 6. Parallel frontiers and join barriers

Routing is single-token by default. Set `route: all` to fan out over every
matching edge, and declare `join` on the convergence node:

```yaml
nodes:
  - id: split
    type: agent
    route: all
    # ...
  - id: merge
    type: agent
    join: all          # wait for every non-loop predecessor
    # join: any        # default: wake on the first arrival, then deduplicate
```

`SubmitResult.nextStages` lists every stage activated by one submit, while
`activeStages` is the complete frontier. Join state is persisted, so a crash
cannot silently treat a half-arrived barrier as complete. A loop iteration
starts a fresh join epoch for nodes inside that cycle.

A conditional branch artifact can remain a *required* input by guarding it:

```yaml
inputs:
  cohort:
    value: "{{artifact:cohort:cohort.csv}}"
    when: 'completed("cohort")'
```

The guard is evaluated before the artifact lookup, so an untaken branch is
skipped rather than turning the merge into a missing-artifact failure.
`required: false` remains the right choice when the input is genuinely optional
independent of routing.

### 7. Executor types and subgraphs

```yaml
nodes:
  - id: prepare
    type: cli
    run:
      command: [python, scripts/prepare.py]
      env: { MODE: fast }
    timeout_ms: 120000
    outputs:
      - name: dataset.json

  - id: literature
    type: subgraph
    workflow: literature-child
    inputs:
      topic: "{{input:topic}}"
```

`cli` nodes execute automatically until the next agent stage. `subgraph` nodes
are expanded at load time into prefixed flat nodes, so scheduling, persistence,
and loop semantics stay identical to hand-written graphs. `timeout_ms` and
`retry: { max_attempts, backoff_ms }` apply per node.

### 8. Expression helpers

Route expressions keep the deterministic `result.*` / `loop.*` core and add
read-only helpers:

```text
completed("review") && visits("review") >= 2
hasArtifact("review:review.md")
matches(result.decision, "^(pass|accept)$")
coalesce(result.reason, "unspecified")
```

Supported helpers include `len`, `contains`, `startsWith`, `endsWith`,
`matches`, `coalesce`, `lower`, `upper`, `trim`, `completed`, `visits`,
`nodeStatus`, `hasArtifact`, `result`, `input`, `loopIterations`, and
`loopLimit`. They cannot access the host process, filesystem, or environment.

## What This Provides

- YAML workflow graphs with deterministic routing and bounded execution.
- One or multiple active `SKILL.md` contracts per stage.
- SHA-256 skill pinning so a run cannot silently continue after a skill changes.
- Required and optional artifact contracts with path and size validation.
- JSON Schema checks for machine-readable artifacts.
- Atomic state writes, per-run file locks, manifests, and event logs.
- Parallel fan-out, join barriers, subgraph expansion, and automatic CLI nodes.
- Per-node timeout/retry policies, checkpointing, pause, resume, and bounded loops.
- CLI and MCP stdio adapters.
- A structured question protocol for missing or ambiguous user input.
- Scientific workflow bundles for algorithms, medical research, bioinformatics,
  surveys, experiments, LaTeX papers, figures, and PDF release gates.

<a id="scientific-paper-workflows"></a>

## 🔬 Scientific Paper Workflows

The repository includes five workflow families under
`.skill-workflows/workflows/`:

| Workflow | Purpose | Main stages |
|---|---|---|
| `paper` | General empirical research | question → literature → methods → data → statistics → figures → paper → review → LaTeX/PDF gate |
| `paper-algo` | Algorithm and ML innovation | problem → related work → method → protocol → implementation → ablation → statistics → paper |
| `paper-medical` | Clinical and evidence-synthesis studies | PICO → literature → clinical/meta branch → cohort/statistics/survival → paper |
| `paper-bioinfo` | Omics and computational biology | assay design → bulk/single-cell/microbiome branch → enrichment → figures → paper |
| `paper-survey` | Literature surveys | scope → corpus → evidence → taxonomy → synthesis → paper |

Each family is assembled from specialized skills such as:

- `hypothesis-generation`
- `literature-review`
- `experimental-design`
- `statistical-power`
- `exploratory-data-analysis`
- `statistical-analysis`
- `scientific-visualization`
- `scientific-writing`
- `peer-review`
- `citation-management`
- `venue-templates`
- `scanpy`, `scvi-tools`, `pydeseq2`, `bulk-rnaseq`
- `clinical-decision-support`, `pyhealth`, `scikit-survival`

The paper release path is designed to produce:

```text
real data / code
    → measured analysis
    → scientific figures and captions
    → long-form manuscript
    → peer review and revision loop
    → bibliography audit
    → final_paper.tex
    → Tectonic-compiled final_paper.pdf
    → release manifest
```

<a id="quick-start"></a>

## 🚀 Quick Start

Requires **Node.js 22+** and npm. Clone the repository to include both workflows
and their bundled skills:

```bash
git clone https://github.com/Akun-python/Skigraph.git
cd Skigraph
npm install
npm run build
```

List available workflows:

```bash
node dist/cli.js list --cwd /path/to/project
```

Start a workflow and pass the returned stage context to an agent:

```bash
node dist/cli.js run research '{"topic":"agent reliability"}' --cwd /path/to/project
```

For the included scientific workflows:

```bash
node dist/cli.js run paper-algo \
  '{"prompt":"A reproducible algorithmic study of streaming heavy hitters"}'
```

The agent then:

1. loads the active skill bundle from the returned `StageContext`;
2. reads upstream artifact paths from `inputs`;
3. performs the stage work and writes declared files;
4. writes `node_result.json`;
5. submits the stage without guessing or fabricating missing outputs.

Submit a completed stage:

```bash
node dist/cli.js submit <run-id> <node-id> <visit-id>
```

Do not pass a result path from another visit. The current visit's
`node_result.json` is the canonical submission.

<a id="real-agent-driver"></a>

## 🤖 Real Agent Driver

For the included scientific workflows, `scripts/agent-run.mjs` connects the
stage graph to an OpenAI-compatible model configured in
`~/.pi/agent/models.json`:

```bash
node scripts/agent-run.mjs \
  --plan paper \
  --model glm-5.3 \
  --prompt "Does temperature scaling reduce overconfidence in small neural networks?"
```

The driver loads every active `SKILL.md`, exposes bounded file and shell tools,
requires real artifacts, and routes the graph stage by stage. It never accepts
undeclared artifacts.

<a id="harness-adapters"></a>

## 🧰 Running On Your Harness

SkillGraph is the **control plane**, not the agent runtime. Models, tools,
permissions, subagents, context windows and sandboxing belong to the harness.
A workflow only names a harness profile when different stages should run on
different runtimes:

```yaml
- id: review
  type: agent
  harness: reviewer    # routing label only; no model/tool details here
  skill: peer-review
```

The host registers adapters and drives the frontier:

```ts
import { SkillGraphEngine, SkillGraphHarnessRunner, createProcessHarness } from "@akun-python/skill-graph";

const engine = new SkillGraphEngine({ cwd, sessionId: "run-1" });
const runner = new SkillGraphHarnessRunner({
  engine,
  adapters: {
    worker: createProcessHarness({ id: "worker", cwd, command: ["my-agent", "run", "--prompt-file", "{promptFile}"] }),
    reviewer: createProcessHarness({ id: "reviewer", cwd, command: ["my-review-agent", "--stage", "{stageFile}"] }),
  },
  defaultAdapter: "worker",
  concurrency: 4,
});
const report = await runner.run("paper", { prompt: "..." });
```

The runner:

- dispatches `nextStages` to adapters with bounded concurrency;
- writes `node_result.json` from the adapter's typed outcome;
- submits through the engine so artifacts, budgets, loops and joins stay authoritative;
- lets each harness choose its own models, tools and permissions.

For pull-based hosts, skip the runner and expose the engine through MCP
(`workflow_execute`, `workflow_contexts`, `workflow_submit_stage`). Both modes
share the same durable run state. See `examples/harness/README.md`.

## LaTeX and PDF Compilation

Tectonic is the lightweight LaTeX engine used by the paper release path:

```bash
export PATH="$HOME/.local/bin:$PATH"
npm run compile-paper -- path/to/final_paper.tex
```

The compiler:

- downloads only the TeX resources required by the document;
- compiles the `.tex` source;
- emits a PDF and compilation log;
- reads the page count with `pdfinfo`;
- fails if the long-form paper is below the configured page threshold.

The final release gate also checks word count, scientific figure count, verified
references, methods/results/limitations sections, data/code availability, and
whether the page count was padded with duplicated text.

## Project Layout

```text
.skill-workflows/
  graph/skills.yaml       # skill contracts, versions, and paths
  workflows/*.yaml        # graph definitions
  README.md               # scientific workflow documentation
  runs/                    # generated state and artifacts, ignored by git

scripts/
  agent-run.mjs            # real model-driven stage runner
  audit-workflows.mjs      # static contract audit
  compile-paper.mjs        # Tectonic + PDF page gate
  smoke-paper.mjs          # content-aware graph smoke test
  validate-workflows.cjs   # routing/branch/loop validation

src/
  core/                    # graph engine, loader, state, artifacts, expressions
  adapters/                # MCP and host-agent adapters
  tests/                   # regression and workflow-contract tests

skills/
  <id>/SKILL.md            # bundled workflow skill contracts

.vendor/
  scientific-agent-skills/ # optional upstream checkout, git-ignored
```

The loader also accepts `.skill-graph` as a project root. Configure roots with:

```text
SKILL_GRAPH_PROJECT_ROOTS=path1:path2
SKILL_GRAPH_USER_ROOTS=path1:path2
SKILL_GRAPH_HOME=path
SKILL_GRAPH_SKILL_PATHS=path1:path2
```

On Windows, use `;` instead of `:` in multi-path variables.

## Workflow Contract

```yaml
schema_version: 1
id: research
version: 1
mode: agent
required_inputs: [topic]
entry: topic_selection
nodes:
  - id: topic_selection
    type: agent
    skill: topic-selection
    task: Create a focused research topic plan.
    inputs:
      topic: "{{input:topic}}"
    outputs:
      - name: topic_plan
        required: true
    route: first          # first (default) | all
    join: any             # any (default) | all
    timeout_ms: 600000
    retry: { max_attempts: 2, backoff_ms: 0 }
    terminal: true
```

Node `type` is `agent` or `cli`; `subgraph` nodes are accepted in source YAML
and expanded before validation. Convergence nodes that must wait for every
branch declare `join: all`. Inputs from branches that may not run must remain
`required: false`.

A stage result follows one stable shape:

```json
{
  "schema_version": 1,
  "node_id": "topic_selection",
  "visit_id": "v-123",
  "status": "success",
  "summary": "Created the research plan",
  "artifacts": [{ "name": "topic_plan", "path": "topic-plan.md" }],
  "issues": []
}
```

## CLI Commands

```text
skill-graph list
skill-graph run <workflow-id> <json-input>
skill-graph context <run-id>
skill-graph contexts <run-id>
skill-graph submit <run-id> <node-id> <visit-id> [result-path]
skill-graph resume <run-id>
```

<a id="mcp-adapter"></a>

## 🔌 MCP Adapter

Build the package and configure an MCP client to run the stdio server:

```json
{
  "mcpServers": {
    "skill-graph": {
      "command": "node",
      "args": ["/path/to/skill-graph/dist/adapters/mcp/server.js"],
      "env": {
        "SKILL_GRAPH_CWD": "/path/to/your-project",
        "SKILL_GRAPH_PROJECT_ROOTS": "/path/to/your-project/.skill-workflows",
        "SKILL_GRAPH_USER_ROOTS": "/home/you/.skill-graph"
      }
    }
  }
}
```

The MCP server exposes:

- `workflow_list` — discover workflows
- `workflow_execute` — start a run and get the first agent stage
- `workflow_contexts` — fetch every stage in the parallel frontier
- `workflow_submit_stage` — submit one stage; returns `nextStages` + `activeStages`
- `workflow_resume` — recover a paused/blocked/failed run
- `workflow_pause` — stop dispatching new stages safely
- `workflow_status` — inspect durable state without advancing
- `workflow_events` — read the run event log
- `workflow_artifacts` — list verified artifacts with absolute paths
- `question` — structured user-question protocol

Both stdio and in-memory transports use the same exported
`createSkillGraphMcpServer()` factory, covered by `src/tests/mcp-server.test.ts`.
Set `SKILL_GRAPH_SESSION_ID` per client if multiple MCP clients share one
project so stale-stage checks remain meaningful.

Typical MCP-driven loop:

```text
workflow_execute
  -> for each stage in workflow_contexts
       read skill + inputs, write artifacts + node_result.json
       workflow_submit_stage
  -> consume nextStages / activeStages
  -> repeat until workflow_status reports completed
```

The host agent remains responsible for reading the active skill bundle, doing
the work, writing artifacts, and submitting the result. The graph engine never
pretends to execute an LLM stage itself.

<a id="validation-and-quality-gates"></a>

## ✅ Validation and Quality Gates

Build first, then run the static and graph checks (tests execute built files):

```bash
npm run build
npm run qa
```

This performs:

```text
TypeScript check
→ unit tests
→ skill/workflow contract audit
→ branch and loop validation
```

Additional commands:

```bash
npm run audit
npm run smoke
npm test
```

The smoke harness validates routing and artifact data flow. It is not a
substitute for a real scientific run. A real paper must pass the release gate
with real data, real figures, real references, a complete LaTeX source, and a
compiled PDF.

## Security and Stability

- Workflow and skill paths are bounded to configured roots.
- A run records the graph hash and every active skill hash.
- Changed graphs or skills refuse to resume an existing run.
- Run state updates use atomic files and per-run locks.
- Budgets cap visits, agent turns, loops, stage time, and model/tool activity.
- The expression language is deliberately small and does not execute code.
- Artifact paths cannot escape the run output directory.
- API keys are read from the host environment/configuration and are never
  stored in workflow files or committed to the repository.

<a id="contributing"></a>

## 🤝 Contributing

Bug reports, workflow examples, documentation improvements, and focused pull
requests are welcome.

1. Open an [issue](https://github.com/Akun-python/Skigraph/issues) describing the problem or proposed change. Include a minimal reproduction for bugs.
2. Keep changes scoped; add regression tests when engine or routing behavior changes.
3. Run `npm run build && npm run qa` before submitting a pull request.
4. Never include credentials, private datasets, or unpublished manuscripts without authorization. Preserve third-party license notices.

**Useful starting points:** [engine](src/core/), [tests](src/tests/),
[workflow definitions](.skill-workflows/workflows/), [skill library](skills/README.md).

## 🧭 Project Status & Scope

This is an evolving project (`0.1.0` in `package.json`). Static audits and routing
tests cover engineering contracts, not the scientific correctness of generated
research. Content-level convergence, revision inheritance, and real model-driven
end-to-end workflows need further validation. Reports of reproducible failures
are especially valuable.

## 🙏 Acknowledgments

The bundled scientific skill library derives from
[K-Dense scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills).
See [skill provenance](skills/README.md) and the retained
[upstream license](skills/LICENSE.K-Dense.md). Additional notices embedded in
third-party assets remain applicable.

<a id="license"></a>

## 📄 License

Copyright 2026 Akun-python. Licensed under the [Apache License, Version 2.0](LICENSE).
Third-party skills and dependencies retain their respective licenses.
