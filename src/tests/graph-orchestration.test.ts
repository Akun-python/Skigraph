import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillGraphEngine } from "../core/engine.js";
import { evaluateExpression } from "../core/expression.js";
import { readRun, updateRun } from "../core/state-store.js";
import { loadWorkflow } from "../core/workflow-loader.js";

function cleanup(cwd: string): Promise<void> {
  return rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
}

async function project(workflows: Record<string, unknown>): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "skigraph-orchestration-"));
  await mkdir(join(cwd, ".skill-workflows", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".skill-workflows", "graph"), { recursive: true });
  await mkdir(join(cwd, "skills", "demo"), { recursive: true });
  await writeFile(join(cwd, "skills", "demo", "SKILL.md"), "# Demo skill\n\nWrite the declared outputs.\n");
  await writeFile(join(cwd, ".skill-workflows", "graph", "skills.yaml"), JSON.stringify({ schema_version: 1, skills: [{ id: "demo", version: 1, path: "skills/demo" }] }));
  for (const [id, workflow] of Object.entries(workflows)) {
    await writeFile(join(cwd, ".skill-workflows", "workflows", `${id}.yaml`), JSON.stringify(workflow, null, 2));
  }
  return cwd;
}

function node(id: string, outputs: string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: "agent", skill: "demo", task: id, outputs: outputs.map((name) => ({ name })), ...extra };
}

async function submitStage(engine: SkillGraphEngine, stage: { runId: string; nodeId: string; visitId: string; outputDirectory: string; requiredOutputs: Array<{ name: string }>; resultPath: string }, files: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  const artifacts = [];
  for (const output of stage.requiredOutputs) {
    const file = files[output.name] ?? output.name;
    await writeFile(join(stage.outputDirectory, file), files[output.name] ?? `# ${output.name}\n`);
    artifacts.push({ name: output.name, path: file });
  }
  await writeFile(stage.resultPath, JSON.stringify({ schema_version: 1, node_id: stage.nodeId, visit_id: stage.visitId, status: "success", summary: stage.nodeId, artifacts, issues: [], ...extra }));
  return engine.submit(stage.runId, stage.nodeId, stage.visitId);
}

function graph(overrides: Record<string, unknown>): Record<string, unknown> {
  return { schema_version: 1, version: 1, mode: "agent", entry: "split", budgets: { max_visits: 40, max_agent_turns: 40, max_duration_ms: 600000 }, ...overrides };
}

test("parallel fan-out activates every matching edge and join=all waits for every branch", async (t) => {
  const cwd = await project({
    "fanout": graph({
      id: "fanout",
      nodes: [
        node("split", ["split.md"], { route: "all" }),
        node("left", ["left.md"], { inputs: { plan: "{{artifact:split:split.md}}" } }),
        node("right", ["right.md"], { inputs: { plan: "{{artifact:split:split.md}}" } }),
        node("merge", ["merged.md"], {
          join: "all",
          inputs: {
            left: { value: "{{artifact:left:left.md}}", required: false },
            right: { value: "{{artifact:right:right.md}}", required: false },
          },
        }),
        node("done", ["final.md"], { terminal: true, inputs: { merged: "{{artifact:merge:merged.md}}" } }),
      ],
      edges: [
        { from: "split", to: "left", priority: 20 },
        { from: "split", to: "right", priority: 10 },
        { from: "left", to: "merge", priority: 10 },
        { from: "right", to: "merge", priority: 10 },
        { from: "merge", to: "done", priority: 10 },
      ],
    }),
  });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "fanout" });
  const split = await engine.execute("fanout", {});
  const fan = await submitStage(engine, split);
  assert.deepEqual(fan.nextStages.map((stage) => stage.nodeId).sort(), ["left", "right"]);

  const left = fan.nextStages.find((stage) => stage.nodeId === "left")!;
  const leftDone = await submitStage(engine, left);
  assert.deepEqual(leftDone.nextStages, [], "merge must wait for the right branch");
  assert.deepEqual(leftDone.activeStages.map((stage) => stage.nodeId), ["right"]);

  const right = fan.nextStages.find((stage) => stage.nodeId === "right")!;
  const rightDone = await submitStage(engine, right);
  assert.deepEqual(rightDone.nextStages.map((stage) => stage.nodeId), ["merge"]);
  const merge = rightDone.nextStages[0];
  assert.match(String(merge.inputs.left), /left\.md$/);
  assert.match(String(merge.inputs.right), /right\.md$/);

  const merged = await submitStage(engine, merge);
  assert.deepEqual(merged.nextStages.map((stage) => stage.nodeId), ["done"]);
  const completed = await submitStage(engine, merged.nextStages[0]);
  assert.equal(completed.status, "completed");
});

test("join=any wakes once on the first branch arrival", async (t) => {
  const cwd = await project({
    "any-join": graph({
      id: "any-join",
      nodes: [
        node("split", ["split.md"], { route: "all" }),
        node("left", ["left.md"]),
        node("right", ["right.md"]),
        node("merge", ["merged.md"], { inputs: {
          left: { value: "{{artifact:left:left.md}}", when: 'completed("left")' },
          right: { value: "{{artifact:right:right.md}}", when: 'completed("right")' },
        } }),
        node("done", ["final.md"], { terminal: true }),
      ],
      edges: [
        { from: "split", to: "left", priority: 20 },
        { from: "split", to: "right", priority: 10 },
        { from: "left", to: "merge", priority: 10 },
        { from: "right", to: "merge", priority: 10 },
        { from: "merge", to: "done", priority: 10 },
      ],
    }),
  });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "any" });
  const fan = await submitStage(engine, await engine.execute("any-join", {}));
  const leftDone = await submitStage(engine, fan.nextStages.find((stage) => stage.nodeId === "left")!);
  assert.deepEqual(leftDone.nextStages.map((stage) => stage.nodeId), ["merge"]);
  assert.ok(leftDone.nextStages[0].inputs.left);
  assert.equal(leftDone.nextStages[0].inputs.right, undefined, "conditional required input is skipped when its branch did not run");
  const rightDone = await submitStage(engine, fan.nextStages.find((stage) => stage.nodeId === "right")!);
  assert.deepEqual(rightDone.nextStages, [], "an already-woken any-join must not wake twice");
});

test("cli nodes run automatically until the next agent stage", async (t) => {
  const script = "require('node:fs').writeFileSync('step.txt', 'cli-ok')";
  const cwd = await project({
    "auto": graph({
      id: "auto",
      entry: "prepare",
      nodes: [
        { id: "prepare", type: "cli", run: { command: [process.execPath, "-e", script] }, outputs: [{ name: "step.txt" }] },
        node("done", ["final.md"], { terminal: true, inputs: { step: "{{artifact:prepare:step.txt}}" } }),
      ],
      edges: [{ from: "prepare", to: "done", priority: 10 }],
    }),
  });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "cli" });
  const stage = await engine.execute("auto", {});
  assert.equal(stage.nodeId, "done");
  assert.match(String(stage.inputs.step), /step\.txt$/);
  assert.equal(await readFile(join(dirnameOf(stage.inputs.step), "step.txt"), "utf8"), "cli-ok");
});

function dirnameOf(value: unknown): string {
  const path = String(value);
  return path.slice(0, path.lastIndexOf("/") === -1 ? path.lastIndexOf("\\") : path.lastIndexOf("/"));
}

test("per-node timeout retries and then blocks with node_timeout", async (t) => {
  const cwd = await project({
    "timeout": graph({
      id: "timeout",
      entry: "slow",
      nodes: [
        node("slow", ["slow.md"], { timeout_ms: 60000, retry: { max_attempts: 2 } }),
        node("done", ["final.md"], { terminal: true }),
      ],
      edges: [{ from: "slow", to: "done", priority: 10 }],
    }),
  });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "timeout" });
  const first = await engine.execute("timeout", {});
  const expire = async () => updateRun(cwd, first.runId, ({ state }) => ({
    state: { ...state, active: state.active.map((visit) => ({ ...visit, deadlineAt: new Date(Date.now() - 1000).toISOString() })) },
    result: undefined,
  }));
  await expire();
  const retried = await engine.stageContexts(first.runId);
  assert.equal(retried.length, 1);
  assert.equal(retried[0].attempt, 2);
  await expire();
  const blocked = await engine.stageContexts(first.runId);
  assert.deepEqual(blocked, []);
  const run = await readRun(cwd, first.runId);
  assert.equal(run.state.status, "blocked");
  assert.equal(run.state.lastError?.code, "node_timeout");
});

test("failed results consume retry attempts and exhaust deterministically", async (t) => {
  const cwd = await project({
    "retry": graph({
      id: "retry",
      entry: "flaky",
      nodes: [
        node("flaky", [], { retry: { max_attempts: 2 } }),
        node("done", ["final.md"], { terminal: true }),
      ],
      edges: [{ from: "flaky", to: "done", priority: 10 }],
    }),
  });
  t.after(() => cleanup(cwd));
  const engine = new SkillGraphEngine({ cwd, sessionId: "retry" });
  const first = await engine.execute("retry", {});
  await writeFile(first.resultPath, JSON.stringify({ schema_version: 1, node_id: first.nodeId, visit_id: first.visitId, status: "failed", summary: "transient", artifacts: [], issues: [] }));
  const retry = await engine.submit(first.runId, first.nodeId, first.visitId);
  assert.equal(retry.status, "retrying");
  assert.equal(retry.next?.attempt, 2);
  const second = retry.next!;
  await writeFile(second.resultPath, JSON.stringify({ schema_version: 1, node_id: second.nodeId, visit_id: second.visitId, status: "failed", summary: "still broken", artifacts: [], issues: [] }));
  const exhausted = await engine.submit(second.runId, second.nodeId, second.visitId);
  assert.equal(exhausted.status, "failed");
  const run = await readRun(cwd, first.runId);
  assert.equal(run.state.lastError?.code, "retry_exhausted");
});

test("subgraph nodes expand into a flat prefixed graph and rewrite artifact aliases", async (t) => {
  const child = {
    schema_version: 1, id: "child", version: 1, mode: "agent", entry: "work",
    nodes: [
      node("work", ["artifact.md"]),
      node("child-end", ["child_final.md"], { terminal: true, inputs: { work: "{{artifact:work:artifact.md}}" } }),
    ],
    edges: [{ from: "work", to: "child-end", priority: 10 }],
    budgets: { max_visits: 10, max_agent_turns: 10, max_duration_ms: 600000 },
  };
  const parent = {
    schema_version: 1, id: "parent", version: 1, mode: "agent", entry: "before",
    nodes: [
      node("before", ["before.md"]),
      { id: "sub", type: "subgraph", workflow: "child" },
      node("after", ["after.md"], { terminal: true, inputs: { child: "{{artifact:sub:artifact.md}}" } }),
    ],
    edges: [
      { from: "before", to: "sub", priority: 10 },
      { from: "sub", to: "after", priority: 10 },
    ],
    budgets: { max_visits: 20, max_agent_turns: 20, max_duration_ms: 600000 },
  };
  const cwd = await project({ parent, child });
  t.after(() => cleanup(cwd));
  const loaded = await loadWorkflow({ cwd, workflowId: "parent" });
  assert.deepEqual(loaded.nodes.map((item) => item.id).sort(), ["after", "before", "sub__child-end", "sub__work"]);
  assert.ok(loaded.edges.some((edge) => edge.from === "sub__child-end" && edge.to === "after"));
  const after = loaded.nodes.find((item) => item.id === "after")!;
  assert.equal(after.inputs?.child, "{{artifact:sub__work:artifact.md}}");
  assert.equal(loaded.nodes.find((item) => item.id === "sub__child-end")?.terminal, undefined);
});

test("plain back-edges become bounded loop edges when the target declares max_visits", async () => {
  const cwd = await project({
    "implicit": graph({
      id: "implicit",
      entry: "a",
      nodes: [
        node("a", ["a.md"], { max_visits: 3 }),
        node("b", ["b.md"]),
        node("done", ["final.md"], { terminal: true }),
      ],
      edges: [
        { from: "a", to: "b", priority: 10 },
        { from: "b", to: "a", priority: 20 },
        { from: "b", to: "done", priority: 10 },
      ],
    }),
  });
  const loaded = await loadWorkflow({ cwd, workflowId: "implicit" });
  const back = loaded.edges.find((edge) => edge.from === "b" && edge.to === "a")!;
  assert.deepEqual(back.loop, { id: "b-a-cycle", maxIterations: 2 });
  await cleanup(cwd);
});

test("expression helpers see completion, artifacts, visits and string functions", () => {
  const context = {
    result: { decision: "pass", summary: "A long enough summary" },
    nodes: { review: { status: "success", visits: 2, completed: true }, draft: { status: "pending", visits: 0, completed: false } },
    artifacts: new Set(["review:review.md"]),
    results: { review: { decision: "accept" } },
    inputs: { topic: "graphs" },
  };
  assert.equal(evaluateExpression('completed("review") && visits("review") >= 2', context), true);
  assert.equal(evaluateExpression('hasArtifact("review:review.md")', context), true);
  assert.equal(evaluateExpression('result("review","decision") == "accept"', context), true);
  assert.equal(evaluateExpression('contains(result.summary, "enough") && len(inputs.topic) == 6', context), true);
  assert.equal(evaluateExpression('matches(result.decision, "^(pass|accept)$")', context), true);
  assert.equal(evaluateExpression('coalesce(result.missing, "fallback") == "fallback"', context), true);
});

