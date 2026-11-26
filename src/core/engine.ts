import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureVisitDirectories, readNodeResult, visitPaths } from "./artifact-store.js";
import { canonicalJson, isJsonValue, sha256Text } from "./json.js";
import { evaluateExpression, type ExpressionContext } from "./expression.js";
import { appendRunEvent, createRun, getRunPaths, readRun, updateRun } from "./state-store.js";
import { loadWorkflow, resolveGraphSkillPins, type WorkflowRoots } from "./workflow-loader.js";
import type {
  CurrentVisit,
  GraphEvent,
  JsonObject,
  JoinState,
  NodeResult,
  ResolvedSkillPin,
  RunSummary,
  SkillGraph,
  SkillGraphEdge,
  SkillGraphNode,
  StageContext,
  SubmitResult,
  WorkflowManifest,
  WorkflowRunState,
} from "./types.js";
import { SkillGraphError } from "./types.js";

function now(): string { return new Date().toISOString(); }
function delay(ms: number): Promise<void> { return ms > 0 ? new Promise((resolveDelay) => setTimeout(resolveDelay, ms)) : Promise.resolve(); }

function assertRequiredInputs(graph: SkillGraph, input: JsonObject): void {
  const missing = graph.requiredInputs.filter((name) => !Object.hasOwn(input, name));
  if (missing.length > 0) {
    throw new SkillGraphError(
      "invalid_input",
      `Workflow ${graph.id} requires input: ${missing.join(", ")}`,
      { workflow_id: graph.id, missing_inputs: missing },
    );
  }
}

function resultJson(result: NodeResult): JsonObject {
  return {
    schema_version: 1,
    node_id: result.nodeId,
    visit_id: result.visitId,
    status: result.status,
    summary: result.summary,
    artifacts: result.artifacts.map((artifact) => ({ name: artifact.name, path: artifact.path, ...(artifact.schema ? { schema: artifact.schema } : {}) })),
    issues: result.issues.map((issue) => ({ message: issue.message, ...(issue.code ? { code: issue.code } : {}), ...(issue.severity ? { severity: issue.severity } : {}) })),
    ...(result.decision ? { decision: result.decision } : {}),
    ...(result.metrics ? { metrics: result.metrics } : {}),
    ...(result.evidence ? { evidence: result.evidence } : {}),
    ...(result.next ? { next: result.next } : {}),
  };
}

function graphNode(graph: SkillGraph, nodeId: string): SkillGraphNode {
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node) throw new SkillGraphError("invalid_graph", `Node ${nodeId} does not exist`);
  return node;
}

function graphEdges(graph: SkillGraph, nodeId: string): SkillGraphEdge[] {
  return graph.edges.filter((edge) => edge.from === nodeId);
}

function normalizeState(state: WorkflowRunState): void {
  if (!Array.isArray(state.active)) state.active = state.current ? [state.current] : [];
  if (!state.attempts || typeof state.attempts !== "object") state.attempts = {};
  if (!state.joins || typeof state.joins !== "object") state.joins = {};
  syncLegacy(state);
}

function syncLegacy(state: WorkflowRunState): void {
  if (!Array.isArray(state.active)) state.active = [];
  state.current = state.active[0];
}

function activeVisits(state: WorkflowRunState): CurrentVisit[] {
  normalizeState(state);
  return state.active;
}

function expressionContext(graph: SkillGraph, state: WorkflowRunState, result: JsonObject): ExpressionContext {
  const nodes: NonNullable<ExpressionContext["nodes"]> = {};
  for (const node of graph.nodes) {
    const visit = state.active.find((item) => item.nodeId === node.id);
    nodes[node.id] = {
      status: visit?.status ?? (state.completedNodes.includes(node.id) ? "success" : "pending"),
      visits: state.nodeVisits[node.id] ?? 0,
      completed: state.completedNodes.includes(node.id),
    };
  }
  return {
    result,
    nodes,
    artifacts: new Set(Object.keys(state.artifacts)),
    results: state.results,
    inputs: state.input,
  };
}

function loopFrameContext(state: WorkflowRunState, edge: SkillGraphEdge): JsonObject | undefined {
  if (!edge.loop) return undefined;
  const frame = state.loopFrames[edge.loop.id];
  return {
    id: edge.loop.id,
    iterations: frame?.iterations ?? 0,
    max_iterations: edge.loop.maxIterations,
    maxIterations: edge.loop.maxIterations,
    ...(frame?.lastInputFingerprint ? { last_input_fingerprint: frame.lastInputFingerprint } : {}),
  };
}

function templateReference(value: string, state: WorkflowRunState, bindings: Record<string, JsonValueLike>): JsonValueLike {
  const exact = value.match(/^\{\{(input|artifact|result):([^:}]+)(?::([^}]+))?\}\}$/);
  if (exact) return lookupReference(exact[1], exact[2], exact[3], state, bindings);
  return value.replace(/\{\{(input|artifact|result):([^:}]+)(?::([^}]+))?\}\}/g, (_match, type: string, first: string, field?: string) => String(lookupReference(type, first, field, state, bindings) ?? ""));
}

type JsonValueLike = string | number | boolean | null | JsonObject | JsonValueLike[] | undefined;

function lookupReference(type: string, first: string, field: string | undefined, state: WorkflowRunState, bindings: Record<string, JsonValueLike>): JsonValueLike {
  if (type === "input") return Object.hasOwn(bindings, first) ? bindings[first] : state.input[first];
  if (type === "artifact") {
    const artifact = state.artifacts[`${first}:${field ?? ""}`];
    if (!artifact) throw new SkillGraphError("invalid_route", `Artifact ${first}:${field ?? ""} is not available`);
    return join(getRunPaths(state.cwd, state.runId).root, "stages", artifact.nodeId, "visits", artifact.visitId, "outputs", artifact.relativePath);
  }
  const result = state.results[first];
  if (!result) throw new SkillGraphError("invalid_route", `Result ${first} is not available`);
  if (!field) return result;
  let value: unknown = result;
  for (const part of field.split(".")) value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[part] : undefined;
  return value as JsonValueLike;
}

function resolveNodeInputs(graph: SkillGraph, node: SkillGraphNode, state: WorkflowRunState, bindings: Record<string, JsonValueLike> = {}): JsonObject {
  const result: JsonObject = {};
  const optional = new Set(node.optionalInputs ?? []);
  for (const [name, value] of Object.entries(node.inputs ?? {})) {
    const guard = node.inputConditions?.[name];
    if (guard && !evaluateExpression(guard, expressionContext(graph, state, {}))) continue;
    let resolved: JsonValueLike;
    try {
      resolved = templateReference(value, state, bindings);
    } catch (error) {
      // Optional inputs are the join/conditional-branch escape hatch: a branch
      // that was not taken legitimately leaves its artifact absent.
      if (!optional.has(name) || !(error instanceof SkillGraphError)) throw error;
      continue;
    }
    if (!isJsonValue(resolved)) throw new SkillGraphError("invalid_route", `Input ${name} is not JSON serializable`);
    result[name] = resolved;
  }
  for (const [name, value] of Object.entries(bindings)) {
    if (!isJsonValue(value)) throw new SkillGraphError("invalid_route", `Binding ${name} is not JSON serializable`);
    result[name] = value;
  }
  return result;
}

function newVisitId(): string { return `v-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`; }
function newRunId(): string { return `run-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`; }

function activateNode(graph: SkillGraph, state: WorkflowRunState, nodeId: string, bindings: Record<string, JsonValueLike> = {}, loopId?: string): CurrentVisit {
  const node = graphNode(graph, nodeId);
  if (Date.now() - Date.parse(state.startedAt) > graph.budgets.maxDurationMs) throw new SkillGraphError("budget_exceeded", "Workflow exceeded its time budget");
  const visits = (state.nodeVisits[nodeId] ?? 0) + 1;
  const maxVisits = node.maxVisits ?? graph.budgets.maxVisits;
  const totalVisits = Object.values(state.nodeVisits).reduce((sum, value) => sum + value, 0);
  if (visits > maxVisits || totalVisits >= graph.budgets.maxVisits) throw new SkillGraphError("budget_exceeded", `Node ${nodeId} exceeded its visit budget`);
  if (node.type === "agent" && state.agentTurns >= graph.budgets.maxAgentTurns) throw new SkillGraphError("budget_exceeded", "Workflow exceeded its Agent turn budget");
  const input = resolveNodeInputs(graph, node, state, bindings);
  const inputFingerprint = sha256Text(canonicalJson({ nodeId, input }));
  if (loopId) {
    const frame = state.loopFrames[loopId];
    if (frame?.lastInputFingerprint === inputFingerprint) throw new SkillGraphError("input_repeat", `Loop ${loopId} repeated the same input`);
    if (frame) frame.lastInputFingerprint = inputFingerprint;
  }
  state.nodeVisits[nodeId] = visits;
  state.attempts[nodeId] = (state.attempts[nodeId] ?? 0) + 1;
  if (node.type === "agent") state.agentTurns += 1;
  return {
    nodeId,
    visitId: newVisitId(),
    status: "awaiting_agent",
    inputFingerprint,
    attempt: visits,
    activatedAt: now(),
    input,
    ...(node.timeoutMs === undefined ? {} : { deadlineAt: new Date(Date.now() + node.timeoutMs).toISOString() }),
  };
}

function selectEdges(graph: SkillGraph, state: WorkflowRunState, node: SkillGraphNode, result: NodeResult): SkillGraphEdge[] {
  const edges = graphEdges(graph, node.id);
  if (edges.length === 0) return [];
  const value = resultJson(result);
  if (result.next?.requested) {
    const requested = edges.find((edge) => edge.id === result.next?.requested);
    if (!requested) throw new SkillGraphError("invalid_route", `Requested edge ${result.next.requested} is not declared by ${node.id}`);
    if (!evaluateExpression(requested.when, { ...expressionContext(graph, state, value), loop: loopFrameContext(state, requested) })) throw new SkillGraphError("invalid_route", `Requested edge ${requested.id} does not match its condition`);
    return [requested];
  }
  const matches = edges
    .filter((edge) => evaluateExpression(edge.when, { ...expressionContext(graph, state, value), loop: loopFrameContext(state, edge) }))
    .sort((a, b) => b.priority - a.priority);
  if (matches.length === 0) throw new SkillGraphError("no_route", `No declared edge matches node ${node.id}`);
  if (node.route === "all") return matches;
  if (matches.length > 1 && matches[0].priority === matches[1].priority) throw new SkillGraphError("ambiguous_route", `Multiple edges match node ${node.id} at priority ${matches[0].priority}`);
  return [matches[0]];
}

function loopCycleNodes(graph: SkillGraph, loopEdge: SkillGraphEdge): Set<string> {
  const forward = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.loop) continue;
    forward.set(edge.from, [...(forward.get(edge.from) ?? []), edge.to]);
    reverse.set(edge.to, [...(reverse.get(edge.to) ?? []), edge.from]);
  }
  const walk = (start: string, adjacency: Map<string, string[]>): Set<string> => {
    const seen = new Set<string>();
    const queue = [start];
    while (queue.length > 0) {
      const nodeId = queue.shift()!;
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      queue.push(...(adjacency.get(nodeId) ?? []));
    }
    return seen;
  };
  const reachable = walk(loopEdge.to, forward);
  const predecessors = walk(loopEdge.from, reverse);
  const cycle = new Set([...reachable].filter((nodeId) => predecessors.has(nodeId)));
  cycle.add(loopEdge.to);
  cycle.add(loopEdge.from);
  return cycle;
}

function dispatchEdge(graph: SkillGraph, state: WorkflowRunState, edge: SkillGraphEdge): CurrentVisit | undefined {
  if (edge.loop) {
    const existing = state.loopFrames[edge.loop.id];
    const frame = existing ?? { id: edge.loop.id, iterations: 0, maxIterations: edge.loop.maxIterations };
    frame.iterations += 1;
    if (frame.iterations > frame.maxIterations) throw new SkillGraphError("loop_limit", `Loop ${edge.loop.id} exceeded ${edge.loop.maxIterations} iterations`);
    state.loopFrames = { ...state.loopFrames, [edge.loop.id]: frame };
  }
  const bindings: Record<string, JsonValueLike> = {};
  for (const [key, reference] of Object.entries(edge.bind ?? {})) bindings[key] = templateReference(reference, state, {});

  const target = graphNode(graph, edge.to);
  // Explicit loop edges are the escape hatch from the single-arrival join
  // epoch: they re-arm the target and always wake it.
  if (edge.loop) {
    // A new loop iteration is a new convergence epoch: every node on the
    // cycle may legitimately run again, while joins outside the cycle keep
    // their consumed-arrival state.
    for (const nodeId of loopCycleNodes(graph, edge)) state.joins[nodeId] = { arrivals: [], activated: false };
    state.joins[edge.to] = { arrivals: [edge.from], activated: true };
    return activateNode(graph, state, edge.to, bindings, edge.loop.id);
  }
  const mode = target.join?.mode ?? "any";
  const join: JoinState = state.joins[edge.to] ?? { arrivals: [], activated: false };
  if (join.activated) return undefined;
  if (!join.arrivals.includes(edge.from)) join.arrivals = [...join.arrivals, edge.from];
  state.joins[edge.to] = join;
  if (mode === "all") {
    const expected = new Set(graph.edges.filter((item) => item.to === edge.to && !item.loop).map((item) => item.from));
    if ([...expected].some((source) => !join.arrivals.includes(source))) return undefined;
  }
  join.activated = true;
  state.joins[edge.to] = join;
  return activateNode(graph, state, edge.to, bindings);
}

function pendingJoin(graph: SkillGraph, state: WorkflowRunState): string | undefined {
  for (const [nodeId, join] of Object.entries(state.joins)) {
    if (join.activated || join.arrivals.length === 0) continue;
    const sources = new Set(graph.edges.filter((edge) => edge.to === nodeId && !edge.loop).map((edge) => edge.from));
    if ([...sources].every((source) => join.arrivals.includes(source))) continue;
    return nodeId;
  }
  return undefined;
}

function skillsForNode(manifest: WorkflowManifest, node: SkillGraphNode): ResolvedSkillPin[] {
  const ids = node.skills ?? (node.skill ? [node.skill] : []);
  const skills = ids.map((id) => manifest.skills.find((item) => item.id === id));
  if (skills.some((skill) => !skill)) throw new SkillGraphError("missing_skill", `A skill for node ${node.id} is not pinned in the run manifest`);
  return skills as ResolvedSkillPin[];
}

function skillForNode(manifest: WorkflowManifest, node: SkillGraphNode): ResolvedSkillPin | undefined {
  return skillsForNode(manifest, node)[0];
}

function stageTask(node: SkillGraphNode, skills: ResolvedSkillPin[], visitId: string): string {
  const declared = node.outputs ?? [];
  const required = declared.filter((output) => output.required !== false).map((output) => output.name).join(", ") || "none";
  const skeleton = JSON.stringify({
    schema_version: 1,
    node_id: node.id,
    visit_id: visitId,
    status: "success",
    summary: "one paragraph",
    artifacts: declared.map((output) => ({ name: output.name, path: output.name })),
    issues: [],
  });
  const preamble = [
    `Read all active SKILL.md files before doing this stage and follow their complementary workflows, checklists and output conventions.`,
    `Active skills: ${skills.map((skill) => skill.filePath).join(" | ")}.`,
    `Required deliverables: ${required}. Write each one into the visit outputDirectory and report them under artifacts in node_result.json.`,
    "node_result.json is pre-seeded at the visit resultPath; edit that file in place. `artifacts` must be a JSON array of {\"name\",\"path\"} (path relative to outputDirectory) and `issues` a JSON array of {\"message\"} (optional \"code\"/\"severity\").",
    `Skeleton: ${skeleton}.`,
    "A malformed node_result.json is rejected without advancing or consuming the visit: fix the file and submit again.",
    "Only use inputs that are present in this stage context; never fabricate a missing upstream deliverable.",
  ].join(" ");
  return `${preamble}\n\n${node.task}`;
}

function makeEvent(runId: string, type: string, data?: JsonObject, current?: CurrentVisit): GraphEvent {
  return { type, at: now(), runId, ...(current ? { nodeId: current.nodeId, visitId: current.visitId } : {}), ...(data ? { data } : {}) };
}

function interpolateCli(value: string, input: JsonObject): string {
  return value.replace(/\{\{input:([A-Za-z0-9._-]+)\}\}/g, (_match, key: string) => {
    const entry = input[key];
    return entry === undefined || entry === null ? "" : typeof entry === "string" ? entry : JSON.stringify(entry);
  });
}

export interface SkillGraphEngineOptions {
  cwd: string;
  sessionId: string;
  roots?: WorkflowRoots;
}

interface Transition {
  status: string;
  result: NodeResult;
  nextVisits: CurrentVisit[];
}

export class SkillGraphEngine {
  readonly cwd: string;
  readonly sessionId: string;
  readonly roots?: WorkflowRoots;

  constructor(options: SkillGraphEngineOptions) {
    this.cwd = resolve(options.cwd);
    this.sessionId = options.sessionId;
    this.roots = options.roots;
  }

  private async graphForRun(state: WorkflowRunState): Promise<{ graph: SkillGraph; manifest: WorkflowManifest }> {
    const run = await readRun(this.cwd, state.runId);
    if (run.state.sessionId !== this.sessionId) throw new SkillGraphError("stale_stage", "This workflow run belongs to another session");
    const graph = await loadWorkflow({ cwd: this.cwd, workflowId: run.state.workflowId, roots: this.roots });
    if (graph.graphHash !== run.state.graphHash) throw new SkillGraphError("invalid_graph", "Workflow definition changed since this run started");
    const currentPins = resolveGraphSkillPins(graph, this.cwd, this.roots);
    for (const pinned of run.manifest.skills) {
      const current = currentPins.find((item) => item.id === pinned.id);
      if (!current || current.sha256 !== pinned.sha256) throw new SkillGraphError("skill_changed", `Skill ${pinned.id} changed since this run started`);
    }
    return { graph, manifest: run.manifest };
  }

  async execute(workflowId: string, input: JsonObject = {}): Promise<StageContext> {
    const graph = await loadWorkflow({ cwd: this.cwd, workflowId, roots: this.roots });
    if (graph.mode !== "agent") throw new SkillGraphError("invalid_graph", "CLI workflows cannot be started by an Agent session");
    assertRequiredInputs(graph, input);
    const pins = resolveGraphSkillPins(graph, this.cwd, this.roots);
    const runId = newRunId();
    const createdAt = now();
    const manifest: WorkflowManifest = { schemaVersion: 1, runId, sessionId: this.sessionId, cwd: this.cwd, workflowId: graph.id, workflowVersion: graph.version, graphHash: graph.graphHash, skills: pins, createdAt };
    const state: WorkflowRunState = { schemaVersion: 1, runId, sessionId: this.sessionId, cwd: this.cwd, workflowId: graph.id, workflowVersion: graph.version, graphHash: graph.graphHash, status: "active", input, active: [], completedNodes: [], nodeVisits: {}, attempts: {}, joins: {}, loopFrames: {}, artifacts: {}, results: {}, agentTurns: 0, startedAt: createdAt, updatedAt: createdAt };
    const entryVisit = activateNode(graph, state, graph.entry);
    state.active = [entryVisit];
    state.current = entryVisit;
    await createRun(manifest, state);
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "run_created", { workflow_id: graph.id, graph_hash: graph.graphHash }));
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_activated", undefined, entryVisit));
    const drained = await this.drainAutomatic(runId, graph, manifest, [entryVisit]);
    const first = drained.activated[0] ?? drained.active[0];
    if (!first) throw new SkillGraphError("run_not_found", "Workflow completed without an agent stage");
    return first;
  }

  async stageContext(runId: string): Promise<StageContext> {
    const stages = await this.stageContexts(runId);
    if (stages.length === 0) throw new SkillGraphError("stale_stage", "Workflow run has no awaiting stage");
    return stages[0];
  }

  /** Full parallel frontier of agent stages waiting for results. */
  async stageContexts(runId: string): Promise<StageContext[]> {
    const run = await readRun(this.cwd, runId);
    const { graph, manifest } = await this.graphForRun(run.state);
    const drained = await this.drainAutomatic(runId, graph, manifest, activeVisits(run.state));
    return drained.active;
  }

  private contextFrom(graph: SkillGraph, manifest: WorkflowManifest, state: WorkflowRunState, visit: CurrentVisit): StageContext {
    const node = graphNode(graph, visit.nodeId);
    const paths = visitPaths(this.cwd, state.runId, node.id, visit.visitId);
    ensureVisitDirectories(this.cwd, state.runId, node.id, visit.visitId, {
      nodeId: node.id,
      visitId: visit.visitId,
      outputNames: node.outputs.map((output) => output.name),
    });
    const skills = node.type === "agent" ? skillsForNode(manifest, node) : [];
    return {
      runId: state.runId,
      workflowId: state.workflowId,
      nodeId: node.id,
      visitId: visit.visitId,
      attempt: visit.attempt,
      nodeType: node.type,
      ...(node.harness ? { harness: node.harness } : {}),
      task: node.type === "agent" ? stageTask(node, skills, visit.visitId) : node.task,
      ...(skills[0] ? { skill: skills[0] } : {}),
      ...(skills.length > 1 ? { skills } : {}),
      inputs: visit.input,
      requiredOutputs: node.outputs,
      resultPath: paths.result,
      outputDirectory: paths.outputs,
      allowedEdges: graphEdges(graph, node.id).map((edge) => ({ id: edge.id, to: edge.to, ...(edge.when ? { when: edge.when } : {}), priority: edge.priority })),
      ...(visit.deadlineAt ? { deadlineAt: visit.deadlineAt } : {}),
    };
  }

  private async transition(runId: string, graph: SkillGraph, visit: CurrentVisit, checked: ReturnType<typeof readNodeResult>): Promise<Transition> {
    const nextVisits = await updateRun(this.cwd, runId, ({ state }) => {
      normalizeState(state);
      const nextState: WorkflowRunState = { ...state, active: state.active.filter((item) => item.visitId !== visit.visitId), updatedAt: now() };
      const artifacts = { ...nextState.artifacts };
      for (const artifact of checked.records) artifacts[`${visit.nodeId}:${artifact.name}`] = artifact;
      nextState.artifacts = artifacts;
      nextState.results = { ...nextState.results, [visit.nodeId]: resultJson(checked.result) };
      nextState.completedNodes = [...new Set([...nextState.completedNodes, visit.nodeId])];
      const edges = selectEdges(graph, nextState, graphNode(graph, visit.nodeId), checked.result);
      const activated: CurrentVisit[] = [];
      for (const edge of edges) {
        const next = dispatchEdge(graph, nextState, edge);
        if (next) activated.push(next);
      }
      nextState.active = [...nextState.active, ...activated];
      if (nextState.active.length === 0) {
        const blockedJoin = pendingJoin(graph, nextState);
        if (blockedJoin) throw new SkillGraphError("join_deadlock", `Join node ${blockedJoin} never received every predecessor`);
        nextState.status = "completed";
        nextState.lastError = undefined;
      }
      syncLegacy(nextState);
      return { state: nextState, result: activated };
    });
    return { status: nextVisits.length > 0 ? "success" : "completed", result: checked.result, nextVisits };
  }

  private async timeoutTransition(runId: string, graph: SkillGraph, visit: CurrentVisit, message: string): Promise<{ retry?: CurrentVisit; active: CurrentVisit[]; status: string }> {
    const node = graphNode(graph, visit.nodeId);
    const retry = node.retry;
    await delay(retry?.backoffMs ?? 0);
    const result = await updateRun<{ retry?: CurrentVisit; active: CurrentVisit[]; status: string }>(this.cwd, runId, ({ state }) => {
      normalizeState(state);
      const remaining = state.active.filter((item) => item.visitId !== visit.visitId);
      const attempts = state.attempts[visit.nodeId] ?? visit.attempt;
      if (retry && attempts < retry.maxAttempts) {
        const next = activateNode(graph, state, visit.nodeId, visit.input);
        const nextState = { ...state, active: [...remaining, next], updatedAt: now(), lastError: undefined, status: "active" as const };
        syncLegacy(nextState);
        return { state: nextState, result: { retry: next, active: nextState.active, status: "retrying" } };
      }
      const blockedVisit: CurrentVisit = { ...visit, status: "blocked" };
      const nextState = { ...state, active: [...remaining, blockedVisit], status: "blocked" as const, updatedAt: now(), lastError: { code: "node_timeout", message } };
      syncLegacy(nextState);
      return { state: nextState, result: { active: nextState.active, status: "blocked" } };
    });
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_timeout", { message }, visit));
    return result;
  }

  private async drainAutomatic(runId: string, graph: SkillGraph, manifest: WorkflowManifest, pending: CurrentVisit[]): Promise<{ activated: StageContext[]; active: StageContext[] }> {
    let queue = [...pending];
    const run = await readRun(this.cwd, runId);
    normalizeState(run.state);
    const activated: StageContext[] = queue
      .filter((visit) => graphNode(graph, visit.nodeId).type === "agent" && visit.status === "awaiting_agent")
      .map((visit) => this.contextFrom(graph, manifest, run.state, visit));
    for (let guard = 0; guard < 100; guard++) {
      const cliVisit = queue.find((visit) => graphNode(graph, visit.nodeId).type === "cli" && visit.status === "awaiting_agent");
      if (!cliVisit) break;
      queue = queue.filter((visit) => visit.visitId !== cliVisit.visitId);
      const latestRun = await readRun(this.cwd, runId);
      normalizeState(latestRun.state);
      const checked = this.runCli(latestRun.state, graph, cliVisit);
      if (checked.result.status !== "success") {
        const node = graphNode(graph, cliVisit.nodeId);
        const attempts = latestRun.state.attempts[cliVisit.nodeId] ?? cliVisit.attempt;
        if (node.retry && attempts < node.retry.maxAttempts) {
          await delay(node.retry.backoffMs);
          const retryVisit = await updateRun(this.cwd, runId, ({ state }) => {
            normalizeState(state);
            const remaining = state.active.filter((item) => item.visitId !== cliVisit.visitId);
            const next = activateNode(graph, state, cliVisit.nodeId, cliVisit.input);
            const nextState = { ...state, active: [...remaining, next], status: "active" as const, updatedAt: now() };
            syncLegacy(nextState);
            return { state: nextState, result: next };
          });
          queue.push(retryVisit);
          continue;
        }
        await this.fail(runId, "invalid_result", checked.result.summary);
        throw new SkillGraphError("invalid_result", checked.result.summary);
      }
      const transition = await this.transition(runId, graph, cliVisit, checked);
      for (const visit of transition.nextVisits) {
        queue.push(visit);
        if (graphNode(graph, visit.nodeId).type === "agent") activated.push(this.contextFrom(graph, manifest, latestRun.state, visit));
      }
    }
    const latest = await readRun(this.cwd, runId);
    normalizeState(latest.state);
    let active = latest.state.active.filter((visit) => visit.status === "awaiting_agent");
    // Lazily enforce per-node deadlines when the host asks for work.
    for (const visit of [...active]) {
      if (!visit.deadlineAt || Date.now() <= Date.parse(visit.deadlineAt)) continue;
      const timed = await this.timeoutTransition(runId, graph, visit, `Node ${visit.nodeId} exceeded its timeout`);
      active = timed.active.filter((item) => item.status === "awaiting_agent");
    }
    const final = await readRun(this.cwd, runId);
    normalizeState(final.state);
    return {
      activated,
      active: active.map((visit) => this.contextFrom(graph, manifest, final.state, visit)),
    };
  }

  private runCli(state: WorkflowRunState, graph: SkillGraph, visit: CurrentVisit): ReturnType<typeof readNodeResult> {
    const node = graphNode(graph, visit.nodeId);
    if (!node.run) throw new SkillGraphError("invalid_graph", `CLI node ${node.id} has no run command`);
    const paths = ensureVisitDirectories(this.cwd, state.runId, node.id, visit.visitId, { nodeId: node.id, visitId: visit.visitId, outputNames: node.outputs.map((output) => output.name) });
    const visitRoot = visitPaths(this.cwd, state.runId, node.id, visit.visitId).root;
    const command = node.run.command.map((entry) => interpolateCli(entry, visit.input));
    const started = Date.now();
    const execution = spawnSync(command[0], command.slice(1), {
      cwd: paths.outputs,
      env: { ...process.env, ...(node.run.env ?? {}) },
      shell: node.run.shell === true,
      timeout: node.timeoutMs ?? 0,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const stdout = execution.stdout ?? "";
    const stderr = execution.stderr ?? "";
    try {
      writeFileSync(join(visitRoot, "cli.stdout.log"), stdout, "utf8");
      writeFileSync(join(visitRoot, "cli.stderr.log"), stderr, "utf8");
    } catch { /* logs are best effort */ }
    const timedOut = execution.error && (execution.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    const exitCode = execution.status ?? (timedOut ? 124 : 1);
    const artifacts: Array<{ name: string; path: string }> = [];
    const missing: string[] = [];
    for (const output of node.outputs) {
      if (existsSync(join(paths.outputs, output.name))) artifacts.push({ name: output.name, path: output.name });
      else if (output.required !== false) missing.push(output.name);
    }
    const failed = exitCode !== 0 || missing.length > 0;
    const result: NodeResult = {
      schemaVersion: 1,
      nodeId: node.id,
      visitId: visit.visitId,
      status: failed ? "failed" : "success",
      summary: failed
        ? `CLI exited ${exitCode}${timedOut ? " (timeout)" : ""}${missing.length > 0 ? `; missing outputs: ${missing.join(", ")}` : ""}`
        : `CLI completed in ${Date.now() - started}ms`,
      artifacts,
      issues: [
        ...(stderr.trim() ? [{ message: stderr.trim().slice(0, 2000), severity: "warning" as const }] : []),
        ...(missing.map((name) => ({ message: `Required artifact ${name} is missing`, code: "missing_artifact", severity: "error" as const }))),
      ],
    };
    writeFileSync(paths.result, `${JSON.stringify({
      schema_version: 1,
      node_id: result.nodeId,
      visit_id: result.visitId,
      status: result.status,
      summary: result.summary,
      artifacts: result.artifacts,
      issues: result.issues,
    }, null, 2)}\n`, "utf8");
    return readNodeResult(this.cwd, state.runId, node, visit.visitId, graph);
  }

  async submit(runId: string, nodeId: string, visitId: string, resultPath?: string): Promise<SubmitResult> {
    const run = await readRun(this.cwd, runId);
    const { graph, manifest } = await this.graphForRun(run.state);
    normalizeState(run.state);
    if (run.state.status !== "active") throw new SkillGraphError("stale_stage", `Workflow run is ${run.state.status}`);
    const visit = run.state.active.find((item) => item.nodeId === nodeId && item.visitId === visitId);
    if (!visit) throw new SkillGraphError("stale_stage", "The submitted stage is no longer current");
    if (Date.now() - Date.parse(run.state.startedAt) > graph.budgets.maxDurationMs) {
      await this.fail(runId, "budget_exceeded", "Workflow exceeded its time budget");
      throw new SkillGraphError("budget_exceeded", "Workflow exceeded its time budget");
    }
    if (visit.deadlineAt && Date.now() > Date.parse(visit.deadlineAt)) {
      const timed = await this.timeoutTransition(runId, graph, visit, `Node ${nodeId} exceeded its timeout`);
      return {
        status: timed.status,
        nextStages: timed.retry ? [this.contextFrom(graph, manifest, run.state, timed.retry)] : [],
        activeStages: timed.active.filter((item) => item.status === "awaiting_agent").map((item) => this.contextFrom(graph, manifest, run.state, item)),
        ...(timed.retry ? { next: this.contextFrom(graph, manifest, run.state, timed.retry) } : {}),
      };
    }
    const node = graphNode(graph, nodeId);
    let checked: ReturnType<typeof readNodeResult>;
    try {
      checked = readNodeResult(this.cwd, runId, node, visitId, graph, resultPath);
    } catch (error) {
      const code = error instanceof SkillGraphError ? error.code : "invalid_result";
      const message = error instanceof Error ? error.message : String(error);
      if (code === "invalid_result" || code === "invalid_artifact") {
        await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_submit_rejected", { code, message }, visit));
        return { status: "rejected", nextStages: [], activeStages: await this.stageContexts(runId), error: { code, message } };
      }
      await this.fail(runId, code, message);
      throw error;
    }
    if (checked.result.status !== "success") {
      if (checked.result.status === "failed" && node.retry && (run.state.attempts[nodeId] ?? visit.attempt) < node.retry.maxAttempts) {
        await delay(node.retry.backoffMs);
        const retryVisit = await updateRun(this.cwd, runId, ({ state }) => {
          normalizeState(state);
          const remaining = state.active.filter((item) => item.visitId !== visitId);
          const next = activateNode(graph, state, nodeId, visit.input);
          const nextState = { ...state, active: [...remaining, next], status: "active" as const, updatedAt: now(), lastError: undefined, results: { ...state.results, [nodeId]: resultJson(checked.result) } };
          syncLegacy(nextState);
          return { state: nextState, result: next };
        });
        await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_retrying", { attempt: retryVisit.attempt }, retryVisit));
        return { status: "retrying", result: checked.result, next: this.contextFrom(graph, manifest, run.state, retryVisit), nextStages: [this.contextFrom(graph, manifest, run.state, retryVisit)], activeStages: await this.stageContexts(runId) };
      }
      const code = checked.result.status === "needs_input" ? "needs_input" : checked.result.status === "blocked" ? "blocked" : "failed";
      const failedVisit: CurrentVisit = { ...visit, status: checked.result.status };
      await updateRun(this.cwd, runId, ({ state }) => {
        normalizeState(state);
        const nextState = {
          ...state,
          status: checked.result.status === "failed" ? "failed" as const : "blocked" as const,
          updatedAt: now(),
          active: state.active.map((item) => item.visitId === visitId ? failedVisit : item),
          results: { ...state.results, [nodeId]: resultJson(checked.result) },
          lastError: { code: node.retry ? "retry_exhausted" : code, message: checked.result.summary },
        };
        syncLegacy(nextState);
        return { state: nextState, result: undefined };
      });
      await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_submitted", { status: checked.result.status }, visit));
      return { status: checked.result.status, result: checked.result, nextStages: [], activeStages: [] };
    }
    try {
      const transition = await this.transition(runId, graph, visit, checked);
      await appendRunEvent(this.cwd, runId, makeEvent(runId, "node_submitted", { status: "success" }, visit));
      const drained = await this.drainAutomatic(runId, graph, manifest, transition.nextVisits);
      const latest = await readRun(this.cwd, runId);
      if (latest.state.status === "completed") await appendRunEvent(this.cwd, runId, makeEvent(runId, "run_completed", { workflow_id: graph.id }));
      const nextStages = drained.activated;
      return {
        status: latest.state.status === "completed" ? "completed" : transition.nextVisits.length > 0 ? "success" : latest.state.status,
        result: checked.result,
        ...(nextStages[0] ? { next: nextStages[0] } : {}),
        nextStages,
        activeStages: drained.active,
      };
    } catch (error) {
      await this.fail(runId, error instanceof SkillGraphError ? error.code : "invalid_route", error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  async resume(runId: string): Promise<StageContext> {
    const run = await readRun(this.cwd, runId);
    const { graph, manifest } = await this.graphForRun(run.state);
    normalizeState(run.state);
    if (run.state.status === "active") throw new SkillGraphError("run_busy", "Workflow run is already active; do not resume it concurrently");
    if (run.state.status === "completed") throw new SkillGraphError("stale_stage", "Completed workflow runs cannot be resumed");
    if (run.state.status === "budget_exceeded") throw new SkillGraphError("budget_exceeded", "Workflow runs that exceeded a budget cannot be resumed");
    if (run.state.active.length === 0) throw new SkillGraphError("run_not_found", "Workflow run has no current node");
    const resumed = await updateRun(this.cwd, runId, ({ state }) => {
      normalizeState(state);
      if (state.status === "paused" && state.active.every((visit) => visit.status === "awaiting_agent")) {
        const nextState = { ...state, status: "active" as const, updatedAt: now(), lastError: undefined };
        syncLegacy(nextState);
        return { state: nextState, result: nextState.active };
      }
      const replaced = state.active.map((visit) => visit.status === "awaiting_agent" ? visit : activateNode(graph, state, visit.nodeId, visit.input));
      const nextState = { ...state, status: "active" as const, updatedAt: now(), active: replaced, lastError: undefined };
      syncLegacy(nextState);
      return { state: nextState, result: replaced };
    });
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "run_resumed"));
    const drained = await this.drainAutomatic(runId, graph, manifest, resumed);
    const first = drained.active[0] ?? drained.activated[0];
    if (!first) throw new SkillGraphError("stale_stage", "Resumed workflow has no awaiting stage");
    return first;
  }

  async pause(runId: string, reason = "agent stopped"): Promise<void> {
    const run = await readRun(this.cwd, runId);
    if (run.state.status !== "active") return;
    await updateRun(this.cwd, runId, ({ state }) => {
      normalizeState(state);
      const nextState = { ...state, status: "paused" as const, updatedAt: now(), lastError: { code: "paused", message: reason } };
      syncLegacy(nextState);
      return { state: nextState, result: undefined };
    });
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "run_paused", { reason }));
  }

  async summary(runId: string): Promise<RunSummary> {
    const { state } = await readRun(this.cwd, runId);
    normalizeState(state);
    const current = state.active[0];
    return {
      runId: state.runId,
      workflowId: state.workflowId,
      workflowVersion: state.workflowVersion,
      status: state.status,
      ...(current ? { currentNodeId: current.nodeId, currentVisitId: current.visitId } : {}),
      updatedAt: state.updatedAt,
      ...(state.lastError ? { lastError: state.lastError } : {}),
    };
  }

  private async fail(runId: string, code: string, error: string): Promise<void> {
    await updateRun(this.cwd, runId, ({ state }) => {
      normalizeState(state);
      const nextState = {
        ...state,
        status: code === "budget_exceeded" || code === "loop_limit" ? "budget_exceeded" as const : "blocked" as const,
        updatedAt: now(),
        lastError: { code, message: error },
        active: state.active.map((visit) => ({ ...visit, status: "blocked" as const })),
      };
      syncLegacy(nextState);
      return { state: nextState, result: undefined };
    });
    await appendRunEvent(this.cwd, runId, makeEvent(runId, "validation_failed", { code, message: error }));
  }
}
