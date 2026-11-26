import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillGraphEngine } from "../core/engine.js";
import { readRun } from "../core/state-store.js";

const workflow = {
  schema_version: 1,
  id: "demo-recovery",
  version: 1,
  mode: "agent",
  entry: "draft",
  nodes: [
    {
      id: "draft",
      type: "agent",
      skills: ["demo-skill"],
      task: "Write the notes deliverable.",
      outputs: [{ name: "notes.md", required: true }],
    },
    {
      id: "wrap",
      type: "agent",
      terminal: true,
      skills: ["demo-skill"],
      task: "Summarize the notes.",
      outputs: [{ name: "summary.md", required: false }],
    },
  ],
  edges: [{ from: "draft", to: "wrap", priority: 10 }],
  budgets: { max_visits: 4, max_agent_turns: 8, max_duration_ms: 3600000 },
};

test("a malformed node_result is rejected without consuming the visit", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "skigraph-recovery-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, ".skill-workflows", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".skill-workflows", "graph"), { recursive: true });
  await mkdir(join(cwd, "skills", "demo-skill"), { recursive: true });
  await writeFile(join(cwd, "skills", "demo-skill", "SKILL.md"), "# Demo skill\n\nWrite notes.\n");
  await writeFile(join(cwd, ".skill-workflows", "graph", "skills.yaml"), JSON.stringify({ schema_version: 1, skills: [{ id: "demo-skill", version: 1, path: "skills/demo-skill" }] }));
  await writeFile(join(cwd, ".skill-workflows", "workflows", "demo-recovery.yaml"), JSON.stringify(workflow));

  const engine = new SkillGraphEngine({ cwd, sessionId: "session-recovery" });
  const stage = await engine.execute("demo-recovery", {});

  const seeded = JSON.parse(await readFile(stage.resultPath, "utf8"));
  assert.deepEqual(seeded, {
    schema_version: 1,
    node_id: "draft",
    visit_id: stage.visitId,
    status: "success",
    summary: "",
    artifacts: [{ name: "notes.md", path: "notes.md" }],
    issues: [],
  });

  await writeFile(stage.resultPath, JSON.stringify({ schema_version: 1, node_id: "draft", visit_id: stage.visitId, status: "success", summary: "x", artifacts: { notes: "notes.md" }, issues: [] }));
  const rejected = await engine.submit(stage.runId, "draft", stage.visitId);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.error?.code, "invalid_result");

  const afterReject = await readRun(cwd, stage.runId);
  assert.equal(afterReject.state.status, "active");
  assert.equal(afterReject.state.current?.visitId, stage.visitId);
  assert.deepEqual(afterReject.state.current?.nodeId, "draft");
  assert.equal(afterReject.state.nodeVisits.draft, 1);

  // A missing declared artifact is also retryable in place.
  await writeFile(stage.resultPath, JSON.stringify({ schema_version: 1, node_id: "draft", visit_id: stage.visitId, status: "success", summary: "x", artifacts: [], issues: [] }));
  const missing = await engine.submit(stage.runId, "draft", stage.visitId);
  assert.equal(missing.status, "rejected");
  assert.match(missing.error?.message ?? "", /Required artifact notes\.md is missing/);

  await writeFile(join(stage.outputDirectory, "notes.md"), "# notes\n");
  await writeFile(stage.resultPath, JSON.stringify({
    schema_version: 1,
    node_id: "draft",
    visit_id: stage.visitId,
    status: "success",
    summary: "notes written",
    artifacts: [{ name: "notes.md", path: "notes.md" }],
    issues: [{ message: "no sources supplied", severity: "warning" }],
  }));
  const accepted = await engine.submit(stage.runId, "draft", stage.visitId);
  assert.equal(accepted.status, "success");
  assert.equal(accepted.next?.nodeId, "wrap");
  assert.equal(accepted.next?.attempt, 1);
});

test("stage task text documents the seeded result shape", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "skigraph-task-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, ".skill-workflows", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".skill-workflows", "graph"), { recursive: true });
  await mkdir(join(cwd, "skills", "demo-skill"), { recursive: true });
  await writeFile(join(cwd, "skills", "demo-skill", "SKILL.md"), "# Demo skill\n");
  await writeFile(join(cwd, ".skill-workflows", "graph", "skills.yaml"), JSON.stringify({ schema_version: 1, skills: [{ id: "demo-skill", version: 1, path: "skills/demo-skill" }] }));
  await writeFile(join(cwd, ".skill-workflows", "workflows", "demo-recovery.yaml"), JSON.stringify(workflow));

  const engine = new SkillGraphEngine({ cwd, sessionId: "session-task" });
  const stage = await engine.execute("demo-recovery", {});
  assert.match(stage.task, /node_result\.json is pre-seeded/);
  assert.match(stage.task, new RegExp(`"node_id":"draft"`));
  assert.match(stage.task, new RegExp(`"visit_id":"${stage.visitId}"`));
});
