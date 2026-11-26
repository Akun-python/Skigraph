export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export type WorkflowMode = "agent" | "cli";
export type RunStatus = "active" | "paused" | "completed" | "blocked" | "failed" | "budget_exceeded";
export type NodeStatus = "pending" | "awaiting_agent" | "submitting" | "success" | "blocked" | "needs_input" | "failed";
export type NodeResultStatus = "success" | "blocked" | "needs_input" | "failed";

export interface SkillContract {
  id: string;
  version: number;
  /** Optional project-relative path to a local SKILL.md. */
  path?: string;
  consumes?: string[];
  produces?: string[];
}

export interface SkillGraphEdge {
  id: string;
  from: string;
  to: string;
  when?: string;
  priority: number;
  bind?: Record<string, string>;
  loop?: {
    id: string;
    maxIterations: number;
  };
}

export type SkillGraphNodeType = "agent" | "cli";
export type RouteMode = "first" | "all";
export type JoinMode = "any" | "all";

export interface NodeJoinPolicy {
  /** any: first arrival wakes the node; all: every non-loop predecessor must arrive. */
  mode: JoinMode;
}

export interface NodeRetryPolicy {
  maxAttempts: number;
  backoffMs: number;
}

export interface NodeRunSpec {
  command: string[];
  env?: Record<string, string>;
  /** Run through the platform shell. Off by default so arguments stay literal. */
  shell?: boolean;
}

export interface SkillGraphOutput {
  name: string;
  schema?: string;
  required: boolean;
}

export interface SkillGraphNode {
  id: string;
  type: SkillGraphNodeType;
  /** Required for agent nodes; absent for cli executors. */
  skill?: string;
  skills?: string[];
  task: string;
  inputs?: Record<string, string>;
  optionalInputs?: string[];
  /** Per-input runtime guards, evaluated before resolving {{artifact:...}}. */
  inputConditions?: Record<string, string>;
  outputs: SkillGraphOutput[];
  resultSchema?: string;
  terminal?: boolean;
  maxVisits?: number;
  /** first: pick one matching edge (default); all: fan out over every matching edge. */
  route?: RouteMode;
  join?: NodeJoinPolicy;
  /** Per-visit wall-clock limit. The engine checks it lazily on context/submit. */
  timeoutMs?: number;
  retry?: NodeRetryPolicy;
  /** Declarative executor for type=cli nodes. */
  run?: NodeRunSpec;
  /** Set when a node came from an expanded subgraph (schema/asset resolution). */
  sourcePath?: string;
  /**
   * Optional harness/profile selector. This is routing metadata only: the
   * harness registry owns models, tools, permissions and execution details.
   */
  harness?: string;
}

export interface SkillGraphBudget {
  maxVisits: number;
  maxAgentTurns: number;
  maxDurationMs: number;
}

export interface SkillGraph {
  schemaVersion: 1;
  id: string;
  version: number;
  mode: WorkflowMode;
  requiredInputs: string[];
  entry: string;
  nodes: SkillGraphNode[];
  edges: SkillGraphEdge[];
  budgets: SkillGraphBudget;
  sourcePath: string;
  sourceScope: "project" | "user" | "builtin";
  graphHash: string;
  skillContracts: SkillContract[];
}

export interface ResolvedSkillPin {
  id: string;
  version: number;
  filePath: string;
  baseDir: string;
  sha256: string;
}

export interface WorkflowManifest {
  schemaVersion: 1;
  runId: string;
  sessionId: string;
  cwd: string;
  workflowId: string;
  workflowVersion: number;
  graphHash: string;
  skills: ResolvedSkillPin[];
  createdAt: string;
}

export interface ArtifactRecord {
  name: string;
  relativePath: string;
  schema?: string;
  sha256: string;
  bytes: number;
  nodeId: string;
  visitId: string;
  promoted: boolean;
  verifiedAt: string;
}

export interface LoopFrame {
  id: string;
  iterations: number;
  maxIterations: number;
  lastInputFingerprint?: string;
  stopReason?: string;
}

export interface CurrentVisit {
  nodeId: string;
  visitId: string;
  status: NodeStatus;
  inputFingerprint: string;
  attempt: number;
  activatedAt: string;
  input: JsonObject;
  /** Absolute deadline for per-node timeout enforcement. */
  deadlineAt?: string;
}

export interface JoinState {
  /** Incoming source node ids that have delivered a transition. */
  arrivals: string[];
  /** True once the node has been woken for the current join epoch. */
  activated: boolean;
}

export interface WorkflowRunState {
  schemaVersion: 1;
  runId: string;
  sessionId: string;
  cwd: string;
  workflowId: string;
  workflowVersion: number;
  graphHash: string;
  status: RunStatus;
  input: JsonObject;
  /** Parallel frontier: every visit currently waiting for an executor. */
  active: CurrentVisit[];
  /** Legacy mirror of active[0]; kept so existing hosts keep working. */
  current?: CurrentVisit;
  completedNodes: string[];
  nodeVisits: Record<string, number>;
  /** Attempts per node, used by node retry policies across visits. */
  attempts: Record<string, number>;
  joins: Record<string, JoinState>;
  loopFrames: Record<string, LoopFrame>;
  artifacts: Record<string, ArtifactRecord>;
  results: Record<string, JsonObject>;
  agentTurns: number;
  startedAt: string;
  updatedAt: string;
  lastError?: { code: string; message: string };
}

export interface NodeArtifactInput {
  name: string;
  path: string;
  schema?: string;
}

export interface NodeResult {
  schemaVersion: 1;
  nodeId: string;
  visitId: string;
  status: NodeResultStatus;
  decision?: string;
  summary: string;
  metrics?: JsonObject;
  evidence?: Array<{ artifact: string; claim: string }>;
  artifacts: NodeArtifactInput[];
  issues: Array<{ code?: string; message: string; severity?: "info" | "warning" | "error" }>;
  next?: { requested?: string };
}

export interface StageContext {
  runId: string;
  workflowId: string;
  nodeId: string;
  visitId: string;
  attempt: number;
  nodeType: SkillGraphNodeType;
  /** Harness/profile requested by the workflow, if any. */
  harness?: string;
  task: string;
  skill?: ResolvedSkillPin;
  skills?: ResolvedSkillPin[];
  inputs: JsonObject;
  requiredOutputs: SkillGraphOutput[];
  resultPath: string;
  outputDirectory: string;
  allowedEdges: Array<{ id: string; to: string; when?: string; priority: number }>;
  /** Remaining per-node budget when the node declares timeout_ms. */
  deadlineAt?: string;
}

export interface SubmitResult {
  status: string;
  result?: NodeResult;
  /** First newly activated stage, kept for single-token hosts. */
  next?: StageContext;
  /** Every stage activated by this submit (parallel fan-out). */
  nextStages: StageContext[];
  /** Complete frontier after the transition (including untouched parallel stages). */
  activeStages: StageContext[];
  error?: { code: string; message: string };
}

export interface StageBatch {
  runId: string;
  workflowId: string;
  status: RunStatus;
  stages: StageContext[];
}

export interface GraphEvent {
  type: string;
  at: string;
  runId: string;
  nodeId?: string;
  visitId?: string;
  data?: JsonObject;
}

export type GraphErrorCode =
  | "invalid_graph"
  | "invalid_input"
  | "workflow_not_found"
  | "project_untrusted"
  | "missing_skill"
  | "skill_changed"
  | "run_not_found"
  | "run_busy"
  | "stale_stage"
  | "invalid_result"
  | "invalid_artifact"
  | "invalid_route"
  | "no_route"
  | "ambiguous_route"
  | "loop_limit"
  | "input_repeat"
  | "budget_exceeded"
  | "node_timeout"
  | "retry_exhausted"
  | "join_deadlock"
  | "storage_error";

export class SkillGraphError extends Error {
  readonly code: GraphErrorCode;
  readonly details?: JsonObject;

  constructor(code: GraphErrorCode, message: string, details?: JsonObject) {
    super(message);
    this.name = "SkillGraphError";
    this.code = code;
    this.details = details;
  }
}

export interface WorkflowSummary {
  id: string;
  version: number;
  mode: WorkflowMode;
  sourceScope: SkillGraph["sourceScope"];
  sourcePath: string;
  graphHash?: string;
  requiredInputs?: string[];
  diagnostic?: string;
}

export interface RunSummary {
  runId: string;
  workflowId: string;
  workflowVersion: number;
  status: RunStatus;
  currentNodeId?: string;
  currentVisitId?: string;
  updatedAt: string;
  lastError?: WorkflowRunState["lastError"];
}
