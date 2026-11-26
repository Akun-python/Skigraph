# Running SkillGraph on a harness

SkillGraph owns the graph and run state. A harness owns the agent loop:
model calls, tools, permissions, subagents, sandboxing and context.

## Push mode: in-process runner

```ts
import {
  SkillGraphEngine,
  SkillGraphHarnessRunner,
  createProcessHarness,
} from "@akun-python/skill-graph";

const cwd = process.cwd();
const engine = new SkillGraphEngine({ cwd, sessionId: "paper-run-1" });

const runner = new SkillGraphHarnessRunner({
  engine,
  concurrency: 4,
  defaultAdapter: "worker",
  adapters: {
    // Any CLI harness can be wrapped. Replace the argv with your own command.
    worker: createProcessHarness({
      id: "worker",
      cwd,
      command: ["your-agent", "run", "--prompt-file", "{promptFile}"],
      timeoutMs: 30 * 60 * 1000,
    }),
    reviewer: createProcessHarness({
      id: "reviewer",
      cwd,
      command: ["your-review-agent", "--stage", "{stageFile}"],
    }),
  },
});

const report = await runner.run("paper", { prompt: "..." });
console.log(report.status, report.artifactKeys);
```

The workflow selects a profile with a routing label only:

```yaml
- id: review
  type: agent
  harness: reviewer
  skill: peer-review
  task: Review the manuscript.
  outputs: [{ name: review_report }]
```

Missing `harness` falls back to `defaultAdapter`. Tool lists, model names,
temperature, permissions and subagent policies stay in the harness config, not
in the workflow.

## What the process harness provides

`createProcessHarness`:

- writes the rendered stage prompt to `<visit>/harness-prompt.md`;
- writes the full `StageContext` to `<visit>/harness-stage.json`;
- substitutes `{runId}`, `{nodeId}`, `{visitId}`, `{outputDirectory}`,
  `{resultPath}`, `{promptFile}`, `{stageFile}` in argv;
- exports `SKILL_GRAPH_*` environment variables;
- streams the prompt on stdin;
- leaves artifact validation and `node_result.json` to the runner.

The harness process writes declared artifacts under
`SKILL_GRAPH_OUTPUT_DIR` and exits non-zero on failure.

## Pull mode: MCP

A harness that already has its own loop can pull work instead:

```text
workflow_execute        -> first StageContext
workflow_contexts       -> full parallel frontier
workflow_submit_stage   -> nextStages + activeStages
workflow_resume         -> recover a paused/blocked run
workflow_pause          -> stop dispatching new stages
workflow_status         -> inspect durable state
workflow_events         -> read the event log
workflow_artifacts      -> list verified artifact paths
```

Both modes operate on the same `.skill-workflows/runs/<run-id>` state, so a
mixed setup is safe.
