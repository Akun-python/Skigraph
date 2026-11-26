import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillGraphEngine } from "../core/engine.js";
import { createProcessHarness, SkillGraphHarnessRunner, type HarnessAdapter } from "../adapters/harness.js";
import type { StageContext } from "../core/types.js";

function cleanup(cwd: string): Promise<void> {
  return rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
}

async function project(workflows: Record<string, unknown>): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "skigraph-harness-"));
  await mkdir(join(cwd, ".skill-workflows", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".skill-workflows", "graph"), { recursive: true });
  await mkdir(join(cwd, "skills", "demo"), { recursive: true });
  await writeFile(join(cwd, "skills", "demo", "SKILL.md"), "# Demo\n");
  await writeFile(join(cwd, ".skill-workflows", "graph", "skills.yaml"), JSON.stringify({ schema_version: 1, skills: [{ id: "demo", version: 1, path: "skills/demo" }] }));
  for (const [id, workflow] of Object.entries(workflows)) {
    await writeFile(join(cwd, ".skill-workflows", "workflows", `${id}.yaml`), JSON.stringify(workflow, null, 2));
  }
  return cwd;
}

function agent(id: string, outputs: string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: "agent", skill: "demo", task: id, outputs: outputs.map((name) => ({ name })), ...extra };
}

function fanoutGraph(): Record<string, unknown> {
  return {
    schema_version: 1,
    id: "harness-fanout",
    version: 1,
    mode: "agent",
    entry: "split",
    budgets: { max_visits: 40, max_agent_turns: 40, max_duration_ms: 600000 },
    nodes: [
      agent("split", ["split.md"], { route: "all", harness: "alpha" }),
      agent("left", ["left.md"], { harness: "alpha" }),
      agent("right", ["right.md"], { harness: "beta" }),
      agent("merge", ["merged.md"], {
        harness: "alpha",
        join: "all",
        inputs: {
          left: { value: "{{artifact:left:left.md}}", when: 'completed("left")' },
          right: { value: "{{artifact:right:right.md}}", when: 'completed("right")' },
        },
      }),
      agent("done", ["final.md"], { terminal: true, harness: "alpha" }),
    ],
    edges: [
      { from: "split", to: "left", priority: 20 },
      { from: "split", to: "right", priority: 10 },
      { from: "left", to: "merge", priority: 10 },
      { from: "right", to: "merge", priority: 10 },
      { from: "merge", to: "done", priority: 10 },
    ],
  };
}

function fakeAdapter(id: string, tracker: { active: number; max: number }, calls: string[]): HarnessAdapter {
  return {
    id,
    async run(stage: StageContext) {
      calls.push(`${id}:${stage.nodeId}`);
      tracker.active += 1;
      tracker.max = Math.max(tracker.max, tracker.active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 40));
        const artifacts = [];
        for (const output of stage.requiredOutputs) {
          await writeFile(join(stage.outputDirectory, output.name), `${id}:${stage.nodeId}\n`);
          artifacts.push({ name: output.name, path: output.name });
        }
        return { status: "success" as const, summary: `${id} ran ${stage.nodeId}`, artifacts };
      } finally {
        tracker.active -= 1;
      }
    },
  };
}

test("the harness runner drives a parallel frontier and selects node-level harnesses", async (t) => {
  const cwd = await project({ "harness-fanout": fanoutGraph() });
  t.after(() => cleanup(cwd));
  const tracker = { active: 0, max: 0 };
  const calls: string[] = [];
  const alpha = fakeAdapter("alpha", tracker, calls);
  const beta = fakeAdapter("beta", tracker, calls);
  const engine = new SkillGraphEngine({ cwd, sessionId: "harness" });
  const runner = new SkillGraphHarnessRunner({ engine, adapters: { alpha, beta }, defaultAdapter: "alpha", concurrency: 4 });
  const report = await runner.run("harness-fanout", {});
  assert.equal(report.status, "completed");
  assert.ok(tracker.max >= 2, `expected concurrent harness calls, saw max=${tracker.max}`);
  assert.deepEqual(report.stages.map((stage) => stage.nodeId).sort(), ["done", "left", "merge", "right", "split"]);
  assert.ok(calls.includes("beta:right"));
  assert.ok(calls.includes("alpha:merge"));
  assert.ok(report.artifactKeys.some((key) => key === "done:final.md"));
});

test("process harness runs any external CLI agent harness", async (t) => {
  const script = "const p=require('node:path').join(process.env.SKILL_GRAPH_OUTPUT_DIR,'external.txt');require('node:fs').writeFileSync(p,'harness-ok')";
  const workflow = {
    schema_version: 1,
    id: "process-harness",
    version: 1,
    mode: "agent",
    entry: "external",
    budgets: { max_visits: 10, max_agent_turns: 10, max_duration_ms: 600000 },
    nodes: [agent("external", ["external.txt"], { terminal: true, harness: "proc" })],
    edges: [],
  };
  const cwd = await project({ "process-harness": workflow });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "process" });
  const runner = new SkillGraphHarnessRunner({
    engine,
    adapters: { proc: createProcessHarness({ id: "proc", cwd, command: [process.execPath, "-e", script], timeoutMs: 30000 }) },
    concurrency: 1,
  });
  const report = await runner.run("process-harness", {});
  assert.equal(report.status, "completed");
  assert.ok(report.artifactKeys.includes("external:external.txt"));
});
