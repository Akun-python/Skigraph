/**
 * Loop contract policy shared by workflow generators/tests and the contract
 * audit. A loop is only safe when it is bounded, carries state into the next
 * visit, and can actually return to an earlier stage.
 */

const LOOP_ID = /^[a-z][a-z0-9-]{0,63}$/;
const ARTIFACT_REF = /\{\{artifact:([A-Za-z0-9._-]+):([A-Za-z0-9._-]+)\}\}/g;
const DEFAULT_MAX_ITERATIONS = 2;
const MAX_ITERATIONS = 3;

function list(value) {
  return Array.isArray(value) ? value : [];
}

function nodeMap(graph) {
  return new Map(list(graph?.nodes).filter(node => typeof node?.id === 'string').map(node => [node.id, node]));
}

function inputsOf(node) {
  const inputs = node?.inputs;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return [];
  return Object.entries(inputs).map(([key, value]) => ({
    key,
    optional: Boolean(value && typeof value === 'object' && !Array.isArray(value) && value.required === false),
    value: value && typeof value === 'object' && !Array.isArray(value) ? String(value.value ?? '') : String(value ?? ''),
  }));
}

function artifactRefs(value) {
  const refs = [];
  for (const match of String(value).matchAll(ARTIFACT_REF)) refs.push({ node: match[1], file: match[2] });
  return refs;
}

function edgeList(graph) {
  return list(graph?.edges).filter(edge => edge && typeof edge.from === 'string' && typeof edge.to === 'string');
}

/**
 * Nodes that belong to the cycle closed by `loopEdge`. Walk forward from the
 * loop target and backward from the loop source using non-loop edges only.
 */
export function loopCycleNodes(graph, loopEdge) {
  const adjacency = new Map();
  const reverse = new Map();
  for (const edge of edgeList(graph)) {
    if (edge.loop) continue;
    adjacency.set(edge.from, [...(adjacency.get(edge.from) ?? []), edge.to]);
    reverse.set(edge.to, [...(reverse.get(edge.to) ?? []), edge.from]);
  }
  const walk = (start, map) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length > 0) {
      const id = queue.shift();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      queue.push(...(map.get(id) ?? []));
    }
    return seen;
  };
  const forward = walk(loopEdge.to, adjacency);
  const backward = walk(loopEdge.from, reverse);
  const intersection = new Set([...forward].filter(id => backward.has(id)));
  intersection.add(loopEdge.to);
  intersection.add(loopEdge.from);
  return intersection;
}

/** Artifact inputs/binds on the loop target that refer to a cycle producer. */
export function loopFeedbackRefs(graph, loopEdge) {
  const nodes = nodeMap(graph);
  const target = nodes.get(loopEdge.to);
  if (!target) return [];
  const cycle = loopCycleNodes(graph, loopEdge);
  const refs = [];
  for (const input of inputsOf(target)) {
    for (const ref of artifactRefs(input.value)) {
      if (cycle.has(ref.node)) refs.push({ key: input.key, node: ref.node, file: ref.file, source: 'input', optional: input.optional });
    }
  }
  const bind = loopEdge?.bind && typeof loopEdge.bind === 'object' && !Array.isArray(loopEdge.bind) ? loopEdge.bind : {};
  for (const [key, value] of Object.entries(bind)) {
    for (const ref of artifactRefs(value)) {
      if (cycle.has(ref.node)) refs.push({ key, node: ref.node, file: ref.file, source: 'bind', optional: false });
    }
  }
  return refs;
}

/**
 * Inspect every loop edge. Severities match the contract audit vocabulary:
 * `error` blocks --check, `warning` needs review, `info` documents intent.
 */
export function inspectLoopPolicy(graph) {
  const workflow = typeof graph?.id === 'string' ? graph.id : '(missing id)';
  const nodes = nodeMap(graph);
  const loops = edgeList(graph).filter(edge => edge.loop);
  const issues = [];
  const add = (severity, rule, message, edge = null, stage = null) => issues.push({
    severity,
    rule,
    workflow,
    stage: stage ?? edge?.from ?? null,
    edge: edge ? `${edge.from}->${edge.to}` : null,
    loopId: typeof edge?.loop?.id === 'string' ? edge.loop.id : null,
    message,
  });

  const ids = new Set();
  for (const edge of loops) {
    const loop = edge.loop;
    const id = loop?.id;
    const maxIterations = Number(loop?.max_iterations ?? loop?.maxIterations);
    if (typeof id !== 'string' || !LOOP_ID.test(id)) {
      add('error', 'loop-id-invalid', `循环边 ${edge.from}->${edge.to} 的 loop.id 缺失或格式非法（要求小写字母、数字、连字符）。`, edge);
    } else if (ids.has(id)) {
      add('error', 'loop-id-duplicate', `同一工作流内 loop.id "${id}" 重复；运行状态会互相覆盖。`, edge);
    }
    ids.add(id);

    const target = nodes.get(edge.to);
    if (!target) {
      add('error', 'loop-target-unknown', `循环边 ${edge.from}->${edge.to} 指向不存在的阶段。`, edge);
      continue;
    }
    if (target.terminal === true) {
      add('error', 'loop-target-terminal', `循环边 ${edge.from}->${edge.to} 指向 terminal 阶段；terminal 不允许有出边，循环永远无法回跳。`, edge);
    }
    if (edge.from === edge.to) {
      add('error', 'loop-self-edge', `循环边 ${edge.from}->${edge.to} 是自环；无法通过上游修复阶段改变输入指纹。`, edge);
    }
    if (!Number.isInteger(maxIterations) || maxIterations < 1) {
      add('error', 'loop-limit-invalid', `循环 ${id ?? edge.from + '->' + edge.to} 缺少正整数 max_iterations。`, edge);
    } else if (maxIterations > MAX_ITERATIONS) {
      add('warning', 'loop-limit-large', `循环 ${id} 的 max_iterations=${maxIterations} 超过建议上限 ${MAX_ITERATIONS}，容易放大成本和定义漂移风险。`, edge);
    }
    if (typeof edge.when !== 'string' || !edge.when.trim()) {
      const outgoing = edgeList(graph).filter(item => item.from === edge.from).length;
      add(outgoing <= 1 ? 'info' : 'warning', 'loop-route-unconditional', outgoing <= 1
        ? `循环 ${id} 是阶段 ${edge.from} 的唯一出口（专用返修阶段），无条件回跳属于预期设计。`
        : `循环 ${id} 没有条件边（when）；每次提交都会回跳，只能靠 max_iterations 终止。`, edge);
    }
    if (!Number.isFinite(Number(edge.priority)) || Number(edge.priority) <= 0) {
      add('error', 'loop-priority-invalid', `循环 ${id} 缺少正数 priority；可能与其他出边产生歧义。`, edge);
    }

    const feedback = loopFeedbackRefs(graph, edge);
    if (feedback.length === 0) {
      add('error', 'loop-feedback-missing', `循环 ${id} 的目标阶段 ${edge.to} 没有读取循环体内的任何产物或 bind；第二次回跳会因 input_repeat 被拦截。`, edge);
    } else if (!feedback.some(ref => ref.source === 'bind' || ref.optional)) {
      add('warning', 'loop-feedback-required', `循环 ${id} 的反馈产物是必需输入；首次进入循环时若产物缺失会直接失败，建议改为可选输入或显式 bind。`, edge);
    }
  }

  const budgets = graph?.budgets && typeof graph.budgets === 'object' ? graph.budgets : {};
  const maxVisits = Number(budgets.max_visits ?? budgets.maxVisits ?? Infinity);
  if (Number.isFinite(maxVisits)) {
    const worstVisits = list(graph?.nodes).length + loops.reduce((sum, edge) => sum + Math.max(0, Number(edge.loop?.max_iterations ?? 0)), 0);
    if (maxVisits < worstVisits) {
      add('warning', 'loop-budget-too-small', `max_visits=${maxVisits} 小于“阶段数 + 全部循环上限”估算 ${worstVisits}，循环可能先触发预算耗尽。`);
    }
  }
  return issues;
}

/**
 * Return a structurally normalized copy of a workflow. Existing safe values
 * are preserved; only missing ids/limits are filled in. Feedback binds remain
 * author-owned because inventing artifact wiring would hide contract errors.
 */
export function applyLoopPolicy(graph) {
  const next = JSON.parse(JSON.stringify(graph));
  for (const edge of edgeList(next)) {
    if (!edge.loop || typeof edge.loop !== 'object' || Array.isArray(edge.loop)) continue;
    if (typeof edge.loop.id !== 'string' || !LOOP_ID.test(edge.loop.id)) {
      edge.loop.id = `${edge.from}-${edge.to}-revision`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
    }
    const limit = Number(edge.loop.max_iterations ?? edge.loop.maxIterations);
    if (!Number.isInteger(limit) || limit < 1) edge.loop.max_iterations = DEFAULT_MAX_ITERATIONS;
    else edge.loop.max_iterations = Math.min(limit, MAX_ITERATIONS);
    delete edge.loop.maxIterations;
    // Make inherited feedback explicit when the authored target already reads a
    // cycle artifact. Never bind a target's own optional artifact: it does not
    // exist on the first visit and would turn a safe repair loop into a failure.
    if (!edge.bind || Object.keys(edge.bind).length === 0) {
      const feedback = loopFeedbackRefs(next, edge).find(ref => ref.source === 'input' && ref.node !== edge.to);
      if (feedback) edge.bind = { [feedback.key]: `{{artifact:${feedback.node}:${feedback.file}}}` };
    }
  }
  return next;
}

export const LOOP_POLICY_LIMITS = Object.freeze({ DEFAULT_MAX_ITERATIONS, MAX_ITERATIONS });
