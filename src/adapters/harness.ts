import { spawn as spawnChild } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SkillGraphEngine } from "../core/engine.js";
import { readRun } from "../core/state-store.js";
import type { JsonObject, NodeResultStatus, StageContext } from "../core/types.js";
import { SkillGraphError } from "../core/types.js";
import { buildAgentStagePrompt } from "./agent-protocol.js";

export interface HarnessArtifact {
  name: string;
  path: string;
  schema?: string;
}

export interface HarnessStageResult {
  status?: Extract<NodeResultStatus, "success" | "blocked" | "needs_input" | "failed">;
  summary: string;
  artifacts?: HarnessArtifact[];
  decision?: string;
  issues?: Array<{ code?: string; message: string; severity?: "info" | "warning" | "error" }>;
  metrics?: JsonObject;
  next?: { requested?: string };
}

export interface HarnessRunOptions {
  signal?: AbortSignal;
}

/**
 * Data-plane contract. A harness owns the agent runtime: model calls, tools,
 * permissions, subagents and context windows. SkillGraph only hands it a stage
 * and validates the resulting artifacts.
 */
export interface HarnessAdapter {
  readonly id: string;
  run(stage: StageContext, options?: HarnessRunOptions): Promise<HarnessStageResult>;
}

export interface HarnessRunnerOptions {
  engine: SkillGraphEngine;
  adapters: Record<string, HarnessAdapter>;
  defaultAdapter?: string;
  /** Maximum concurrently running harness stages. Defaults to 1. */
  concurrency?: number;
  /** Safety valve for runaway graphs. Defaults to 500 stages. */
  maxStages?: number;
  onStage?: (event: HarnessStageEvent) => void;
}

export interface HarnessStageEvent {
  type: "stage_started" | "stage_finished";
  stage: StageContext;
  adapter: string;
  status?: string;
  error?: string;
}

export interface HarnessStageRecord {
  nodeId: string;
  visitId: string;
  attempt: number;
  adapter: string;
  status: string;
}

export interface HarnessRunReport {
  runId: string;
  workflowId: string;
  status: string;
  stages: HarnessStageRecord[];
  artifactKeys: string[];
  lastError?: { code: string; message: string };
}

function discoverArtifacts(stage: StageContext): HarnessArtifact[] {
  const artifacts: HarnessArtifact[] = [];
  for (const output of stage.requiredOutputs) {
    if (existsSync(join(stage.outputDirectory, output.name))) artifacts.push({ name: output.name, path: output.name, ...(output.schema ? { schema: output.schema } : {}) });
  }
  return artifacts;
}

function writeStageResult(stage: StageContext, result: HarnessStageResult): void {
  const artifacts = result.artifacts ?? discoverArtifacts(stage);
  const payload = {
    schema_version: 1,
    node_id: stage.nodeId,
    visit_id: stage.visitId,
    status: result.status ?? "success",
    summary: result.summary,
    artifacts,
    issues: result.issues ?? [],
    ...(result.decision ? { decision: result.decision } : {}),
    ...(result.metrics ? { metrics: result.metrics } : {}),
    ...(result.next ? { next: result.next } : {}),
  };
  writeFileSync(stage.resultPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

/**
 * Harness-neutral runner. It drives the durable frontier and delegates every
 * agent stage to the adapter selected by `node.harness` (or the default).
 * Tools, models and permissions never enter the workflow schema.
 */
export class SkillGraphHarnessRunner {
  private readonly engine: SkillGraphEngine;
  private readonly adapters: Record<string, HarnessAdapter>;
  private readonly defaultAdapter?: string;
  private readonly concurrency: number;
  private readonly maxStages: number;
  private readonly onStage?: (event: HarnessStageEvent) => void;

  constructor(options: HarnessRunnerOptions) {
    this.engine = options.engine;
    this.adapters = options.adapters;
    this.defaultAdapter = options.defaultAdapter;
    this.concurrency = Math.max(1, options.concurrency ?? 1);
    this.maxStages = Math.max(1, options.maxStages ?? 500);
    this.onStage = options.onStage;
  }

  private adapterFor(stage: StageContext): HarnessAdapter {
    const id = stage.harness ?? this.defaultAdapter ?? Object.keys(this.adapters)[0];
    if (!id) throw new SkillGraphError("invalid_graph", `No harness adapter is registered for ${stage.nodeId}`);
    const adapter = this.adapters[id];
    if (!adapter) throw new SkillGraphError("invalid_graph", `Harness ${id} requested by ${stage.nodeId} is not registered`);
    return adapter;
  }

  async run(workflowId: string, input: JsonObject = {}): Promise<HarnessRunReport> {
    const first = await this.engine.execute(workflowId, input);
    const runId = first.runId;
    const queue: StageContext[] = [first];
    const pending = new Set<Promise<void>>();
    const stages: HarnessStageRecord[] = [];
    let failure: unknown;
    let scheduled = 0;

    const runStage = async (stage: StageContext): Promise<void> => {
      const adapter = this.adapterFor(stage);
      this.onStage?.({ type: "stage_started", stage, adapter: adapter.id });
      let result: HarnessStageResult;
      try {
        result = await adapter.run(stage);
      } catch (error) {
        result = {
          status: "failed",
          summary: `Harness ${adapter.id} failed: ${error instanceof Error ? error.message : String(error)}`,
          issues: [{ code: "harness_error", message: error instanceof Error ? error.message : String(error), severity: "error" }],
        };
      }
      writeStageResult(stage, result);
      const submitted = await this.engine.submit(stage.runId, stage.nodeId, stage.visitId);
      stages.push({ nodeId: stage.nodeId, visitId: stage.visitId, attempt: stage.attempt, adapter: adapter.id, status: submitted.status });
      queue.push(...submitted.nextStages);
      this.onStage?.({ type: "stage_finished", stage, adapter: adapter.id, status: submitted.status });
      if (submitted.status === "rejected") {
        throw new SkillGraphError("invalid_result", `Harness ${adapter.id} produced an invalid result for ${stage.nodeId}: ${submitted.error?.message ?? "unknown error"}`);
      }
      if (submitted.status === "failed" || submitted.status === "blocked") {
        throw new SkillGraphError(submitted.status === "failed" ? "retry_exhausted" : "stale_stage", `Workflow stopped at ${stage.nodeId}: ${submitted.status}`);
      }
    };

    try {
      while (queue.length > 0 || pending.size > 0) {
        while (!failure && queue.length > 0 && pending.size < this.concurrency) {
          if (scheduled >= this.maxStages) throw new SkillGraphError("budget_exceeded", `Harness runner exceeded ${this.maxStages} staged executions`);
          scheduled += 1;
          const stage = queue.shift()!;
          const task = runStage(stage)
            .catch((error) => { failure ??= error; })
            .finally(() => { pending.delete(task); });
          pending.add(task);
        }
        if (pending.size > 0) await Promise.race(pending);
        if (failure && pending.size === 0) break;
        if (pending.size === 0 && queue.length === 0) break;
      }
    } finally {
      // Let in-flight harness calls settle before returning control; their
      // submissions are still serialized by the engine's run locks.
      await Promise.allSettled([...pending]);
    }

    if (failure) throw failure;
    const run = await readRun(this.engine.cwd, runId);
    return {
      runId,
      workflowId: run.state.workflowId,
      status: run.state.status,
      stages,
      artifactKeys: Object.keys(run.state.artifacts),
      ...(run.state.lastError ? { lastError: run.state.lastError } : {}),
    };
  }
}

export interface ProcessHarnessOptions {
  id?: string;
  /** Command argv. Supports {runId}, {nodeId}, {visitId}, {outputDirectory}, {resultPath}, {promptFile}, {stageFile}. */
  command: string[];
  /** Working directory for the harness process. Defaults to process.cwd(). */
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Override the stdin prompt. */
  prompt?: (stage: StageContext) => string;
}

function substitute(value: string, stage: StageContext, files: { promptFile: string; stageFile: string }): string {
  const mapping: Record<string, string> = {
    runId: stage.runId,
    workflowId: stage.workflowId,
    nodeId: stage.nodeId,
    visitId: stage.visitId,
    outputDirectory: stage.outputDirectory,
    resultPath: stage.resultPath,
    harness: stage.harness ?? "",
    promptFile: files.promptFile,
    stageFile: files.stageFile,
  };
  return value.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, key: string) => Object.hasOwn(mapping, key) ? mapping[key] : match);
}

/**
 * Generic process harness. Point `command` at any CLI agent harness
 * (OpenCode, Claude Code, Codex, Pi, a custom worker, ...). The stage prompt is
 * written to `harness-prompt.md` and streamed on stdin; the process writes the
 * declared deliverables into `stage.outputDirectory`.
 */
export function createProcessHarness(options: ProcessHarnessOptions): HarnessAdapter {
  const id = options.id ?? "process";
  return {
    id,
    async run(stage: StageContext): Promise<HarnessStageResult> {
      const visitRoot = dirname(stage.resultPath);
      const promptFile = join(visitRoot, "harness-prompt.md");
      const stageFile = join(visitRoot, "harness-stage.json");
      const prompt = options.prompt ? options.prompt(stage) : buildAgentStagePrompt(stage);
      writeFileSync(promptFile, prompt, "utf8");
      writeFileSync(stageFile, `${JSON.stringify(stage, null, 2)}\n`, "utf8");
      const command = options.command.map((entry) => substitute(entry, stage, { promptFile, stageFile }));
      await new Promise<void>((resolve, reject) => {
        const child = spawnChild(command[0], command.slice(1), {
          cwd: options.cwd ?? process.cwd(),
          env: {
            ...process.env,
            ...(options.env ?? {}),
            SKILL_GRAPH_RUN_ID: stage.runId,
            SKILL_GRAPH_WORKFLOW_ID: stage.workflowId,
            SKILL_GRAPH_NODE_ID: stage.nodeId,
            SKILL_GRAPH_VISIT_ID: stage.visitId,
            SKILL_GRAPH_RESULT_PATH: stage.resultPath,
            SKILL_GRAPH_OUTPUT_DIR: stage.outputDirectory,
            SKILL_GRAPH_PROMPT_FILE: promptFile,
            ...(stage.skill ? { SKILL_GRAPH_SKILL_FILE: stage.skill.filePath } : {}),
          },
          stdio: ["pipe", "inherit", "inherit"],
          shell: false,
        });
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        };
        timer = options.timeoutMs ? setTimeout(() => {
          child.kill("SIGTERM");
          finish(new Error(`Harness process exceeded ${options.timeoutMs}ms`));
        }, options.timeoutMs) : undefined;
        child.on("error", (error) => finish(error));
        child.on("exit", (code, signal) => {
          if (code === 0) finish();
          else finish(new Error(`Harness process exited with ${code ?? signal ?? "unknown"}`));
        });
        child.stdin?.end(prompt);
      });
      return { status: "success", summary: `Harness ${id} completed ${stage.nodeId}` };
    },
  };
}
