import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSkillGraphMcpServer } from "../adapters/mcp/server.js";

function cleanup(cwd: string): Promise<void> {
  return rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
}

function payload(result: unknown): Record<string, any> {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const first = content.find((item) => item.type === "text");
  assert.ok(first?.text, "MCP tool returned no text content");
  return JSON.parse(first.text) as Record<string, any>;
}

async function project(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "skigraph-mcp-"));
  await mkdir(join(cwd, ".skill-workflows", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".skill-workflows", "graph"), { recursive: true });
  await mkdir(join(cwd, "skills", "demo"), { recursive: true });
  await writeFile(join(cwd, "skills", "demo", "SKILL.md"), "# Demo\n");
  await writeFile(join(cwd, ".skill-workflows", "graph", "skills.yaml"), JSON.stringify({ schema_version: 1, skills: [{ id: "demo", version: 1, path: "skills/demo" }] }));
  await writeFile(join(cwd, ".skill-workflows", "workflows", "mcp-demo.yaml"), JSON.stringify({
    schema_version: 1,
    id: "mcp-demo",
    version: 1,
    mode: "agent",
    entry: "only",
    budgets: { max_visits: 5, max_agent_turns: 5, max_duration_ms: 600000 },
    nodes: [{ id: "only", type: "agent", skill: "demo", task: "write", terminal: true, outputs: [{ name: "out.md" }] }],
    edges: [],
  }));
  return cwd;
}

test("MCP server exposes a complete pull-driven orchestration surface", async (t) => {
  const cwd = await project();
  t.after(() => cleanup(cwd));
  const server = createSkillGraphMcpServer({ cwd, sessionId: "mcp-test" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name);
  for (const name of ["workflow_list", "workflow_execute", "workflow_contexts", "workflow_submit_stage", "workflow_resume", "workflow_status", "workflow_pause", "workflow_events", "workflow_artifacts"]) {
    assert.ok(names.includes(name), `missing MCP tool ${name}`);
  }

  const listed = payload(await client.callTool({ name: "workflow_list", arguments: {} }));
  assert.equal(listed.workflows[0].id, "mcp-demo");

  const started = payload(await client.callTool({ name: "workflow_execute", arguments: { workflow_id: "mcp-demo", input: {} } }));
  assert.equal(started.status, "awaiting_agent");
  const stage = started.context;
  await writeFile(join(stage.outputDirectory, "out.md"), "# out\n");
  await writeFile(stage.resultPath, JSON.stringify({
    schema_version: 1,
    node_id: stage.nodeId,
    visit_id: stage.visitId,
    status: "success",
    summary: "done",
    artifacts: [{ name: "out.md", path: "out.md" }],
    issues: [],
  }));

  const submitted = payload(await client.callTool({ name: "workflow_submit_stage", arguments: { run_id: stage.runId, node_id: stage.nodeId, visit_id: stage.visitId } }));
  assert.equal(submitted.status, "completed");

  const status = payload(await client.callTool({ name: "workflow_status", arguments: { run_id: stage.runId } }));
  assert.equal(status.status, "completed");
  assert.deepEqual(status.completedNodes, ["only"]);

  const artifacts = payload(await client.callTool({ name: "workflow_artifacts", arguments: { run_id: stage.runId } }));
  assert.equal(artifacts.artifacts[0].key, "only:out.md");

  const events = payload(await client.callTool({ name: "workflow_events", arguments: { run_id: stage.runId, limit: 20 } }));
  assert.ok(events.events.some((event: { type: string }) => event.type === "run_completed"));
});
