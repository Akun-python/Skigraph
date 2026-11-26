import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SkillGraphEngine, listWorkflows, type JsonObject, type WorkflowRoots } from "../../core/index.js";
import { getRunPaths, readRun, readRunEvents } from "../../core/state-store.js";
import { SkillGraphError } from "../../core/types.js";

export interface SkillGraphMcpOptions {
  cwd?: string;
  sessionId?: string;
  roots?: WorkflowRoots;
}

function splitPaths(value: string | undefined): string[] | undefined {
  return value?.split(process.platform === "win32" ? ";" : ":").filter(Boolean);
}

function defaultRoots(): WorkflowRoots {
  return {
    projectRoots: splitPaths(process.env.SKILL_GRAPH_PROJECT_ROOTS),
    userRoots: splitPaths(process.env.SKILL_GRAPH_USER_ROOTS),
  };
}

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(error: unknown) {
  const payload = error instanceof SkillGraphError
    ? { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }
    : { error: { code: "internal_error", message: error instanceof Error ? error.message : String(error) } };
  return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

/**
 * Build the MCP server without binding a transport. Tests and alternate
 * transports (HTTP/SSE, in-memory) can reuse the exact same tool surface.
 */
export function createSkillGraphMcpServer(options: SkillGraphMcpOptions = {}): McpServer {
  const cwd = resolve(options.cwd?.trim() || process.env.SKILL_GRAPH_CWD?.trim() || process.cwd());
  const sessionId = options.sessionId?.trim() || process.env.SKILL_GRAPH_SESSION_ID?.trim() || "mcp";
  const roots = options.roots ?? defaultRoots();
  const engine = (): SkillGraphEngine => new SkillGraphEngine({ cwd, sessionId, roots });

  const server = new McpServer(
    { name: "skill-graph", version: "0.1.0" },
    {
      instructions: [
        "SkillGraph is a durable graph orchestrator. Use workflow_list to discover workflows, workflow_execute to start one, workflow_contexts to fetch every waiting stage, and workflow_submit_stage after writing the declared artifacts and node_result.json.",
        "One submit may activate multiple stages through parallel fan-out. Always consume nextStages/activeStages instead of assuming a single successor.",
        "The host harness owns models, tools and permissions; SkillGraph only validates artifacts and routes the graph.",
      ].join(" "),
    },
  );

  server.registerTool("workflow_list", {
    description: "List workflow metadata from project and user Skill Graph roots.",
    inputSchema: {},
  }, async () => {
    try { return text({ cwd, workflows: listWorkflows(cwd, roots) }); } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_execute", {
    description: "Start one bounded workflow and return the first agent stage context.",
    inputSchema: {
      workflow_id: z.string().min(1).max(128),
      input: z.record(z.string(), z.unknown()).optional(),
    },
  }, async ({ workflow_id, input }) => {
    try {
      const context = await engine().execute(workflow_id, (input ?? {}) as JsonObject);
      return text({ status: "awaiting_agent", context });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_contexts", {
    description: "Return every agent stage currently waiting in the parallel frontier.",
    inputSchema: { run_id: z.string().min(1).max(128) },
  }, async ({ run_id }) => {
    try {
      const stages = await engine().stageContexts(run_id);
      return text({ status: stages.length > 0 ? "awaiting_agent" : "no_agent_stage", run_id, stages });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_submit_stage", {
    description: "Submit one waiting node_result.json. The result includes nextStages (parallel fan-out) and activeStages (full frontier).",
    inputSchema: {
      run_id: z.string().min(1).max(128),
      node_id: z.string().min(1).max(128),
      visit_id: z.string().min(1).max(128),
      result_path: z.string().min(1).max(2048).optional(),
    },
  }, async ({ run_id, node_id, visit_id, result_path }) => {
    try {
      const result = await engine().submit(run_id, node_id, visit_id, result_path);
      return text(result);
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_resume", {
    description: "Resume a paused, blocked, or failed workflow run and return its next agent stage.",
    inputSchema: { run_id: z.string().min(1).max(128) },
  }, async ({ run_id }) => {
    try {
      const context = await engine().resume(run_id);
      return text({ status: "awaiting_agent", context });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_status", {
    description: "Read durable run status without advancing the graph.",
    inputSchema: { run_id: z.string().min(1).max(128) },
  }, async ({ run_id }) => {
    try {
      const run = await readRun(cwd, run_id);
      const active = Array.isArray(run.state.active) ? run.state.active : run.state.current ? [run.state.current] : [];
      return text({
        runId: run.state.runId,
        workflowId: run.state.workflowId,
        workflowVersion: run.state.workflowVersion,
        status: run.state.status,
        active: active.map((visit) => ({
          nodeId: visit.nodeId,
          visitId: visit.visitId,
          status: visit.status,
          attempt: visit.attempt,
          ...(visit.deadlineAt ? { deadlineAt: visit.deadlineAt } : {}),
        })),
        completedNodes: run.state.completedNodes,
        loopFrames: run.state.loopFrames,
        joins: run.state.joins,
        artifacts: Object.keys(run.state.artifacts),
        ...(run.state.lastError ? { lastError: run.state.lastError } : {}),
        updatedAt: run.state.updatedAt,
      });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_pause", {
    description: "Pause an active run. In-flight stages may finish submitting, but no new stage is dispatched by workflow_contexts.",
    inputSchema: {
      run_id: z.string().min(1).max(128),
      reason: z.string().max(1000).optional(),
    },
  }, async ({ run_id, reason }) => {
    try {
      await engine().pause(run_id, reason);
      return text({ runId: run_id, status: "paused" });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_events", {
    description: "Read the tail of the durable event log for a run.",
    inputSchema: {
      run_id: z.string().min(1).max(128),
      limit: z.number().int().min(1).max(500).optional(),
    },
  }, async ({ run_id, limit }) => {
    try { return text({ runId: run_id, events: readRunEvents(cwd, run_id, limit ?? 100) }); } catch (error) { return errorResult(error); }
  });

  server.registerTool("workflow_artifacts", {
    description: "List verified artifacts with absolute lookup paths for this run.",
    inputSchema: { run_id: z.string().min(1).max(128) },
  }, async ({ run_id }) => {
    try {
      const run = await readRun(cwd, run_id);
      const root = getRunPaths(cwd, run_id).root;
      const artifacts = Object.entries(run.state.artifacts).map(([key, record]) => ({
        key,
        name: record.name,
        nodeId: record.nodeId,
        visitId: record.visitId,
        bytes: record.bytes,
        sha256: record.sha256,
        path: `${root}/stages/${record.nodeId}/visits/${record.visitId}/outputs/${record.relativePath}`,
      }));
      return text({ runId: run_id, artifacts });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("question", {
    description: "Return a structured user question when a stage needs a choice or free-text value. The host should present it to the user and call again with answer.",
    inputSchema: {
      mode: z.enum(["select", "input"]),
      title: z.string().min(1).max(240),
      message: z.string().max(4000).optional(),
      options: z.array(z.string().min(1).max(512)).min(1).max(50).optional(),
      placeholder: z.string().max(1000).optional(),
      answer: z.string().max(10000).optional(),
    },
  }, async ({ mode, title, message, options, placeholder, answer }) => {
    if (answer === undefined) return text({ status: "needs_user", question: { mode, title, message, options, placeholder } });
    return text({ status: "answered", mode, answer });
  });

  return server;
}

export async function startSkillGraphMcpServer(options: SkillGraphMcpOptions = {}): Promise<McpServer> {
  const server = createSkillGraphMcpServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isDirectEntry()) {
  await startSkillGraphMcpServer();
}
