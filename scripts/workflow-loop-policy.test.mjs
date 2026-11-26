import assert from "node:assert/strict";
import test from "node:test";
import {
  LOOP_POLICY_LIMITS,
  applyLoopPolicy,
  inspectLoopPolicy,
  loopCycleNodes,
  loopFeedbackRefs,
} from "./workflow-loop-policy.mjs";

function graph(overrides = {}) {
  return {
    schema_version: 1,
    id: "loop-fixture",
    entry: "draft",
    budgets: { max_visits: 20, max_agent_turns: 20, max_duration_ms: 600000 },
    nodes: [
      { id: "draft", inputs: { topic: "{{input:topic}}" }, outputs: ["report.md"] },
      { id: "review", inputs: { draft: "{{artifact:draft:report.md}}" }, outputs: ["review.md"] },
      { id: "release", terminal: true, inputs: { review: "{{artifact:review:review.md}}" }, outputs: ["release.md"] },
    ],
    edges: [
      { from: "draft", to: "review", priority: 10 },
      { from: "review", to: "revision", priority: 10 },
    ],
    ...overrides,
  };
}

function loopGraph(overrides = {}) {
  const base = graph();
  base.nodes.splice(2, 0, { id: "revision", inputs: { review: { value: "{{artifact:review:review.md}}", required: false } }, outputs: ["report.md"] });
  base.edges = [
    { from: "draft", to: "review", priority: 10 },
    { from: "review", to: "release", when: 'result.decision == "pass"', priority: 30 },
    { from: "review", to: "revise", when: 'result.decision == "revise"', priority: 20, loop: { id: "revision-cycle", max_iterations: 2 } },
    { from: "revise", to: "review", priority: 10 },
  ];
  base.nodes[2] = { id: "revise", inputs: { review: { value: "{{artifact:review:review.md}}", required: false } }, outputs: ["report.md"] };
  return { ...base, ...overrides };
}

test("recognizes the cycle and the optional feedback artifact", () => {
  const loop = loopGraph();
  const edge = loop.edges.find(item => item.loop);
  assert.deepEqual([...loopCycleNodes(loop, edge)].sort(), ["review", "revise"]);
  assert.deepEqual(loopFeedbackRefs(loop, edge).map(ref => [ref.key, ref.node, ref.file, ref.optional]), [
    ["review", "review", "review.md", true],
  ]);
  assert.deepEqual(inspectLoopPolicy(loop), []);
});

test("rejects unbounded, terminal-target and feedback-free loops", () => {
  const missingFeedback = loopGraph();
  missingFeedback.nodes[2].inputs = {};
  const terminalTarget = loopGraph();
  terminalTarget.nodes[2].terminal = true;
  const unbounded = loopGraph();
  unbounded.edges.find(edge => edge.loop).loop = { id: "revision-cycle" };
  const duplicate = loopGraph();
  duplicate.edges.find(edge => edge.loop).loop = { id: "same", max_iterations: 2 };
  duplicate.edges.push({ from: "revise", to: "review", when: 'result.decision == "never"', priority: 15, loop: { id: "same", max_iterations: 2 } });

  const rules = value => inspectLoopPolicy(value).map(issue => issue.rule);
  assert.ok(rules(missingFeedback).includes("loop-feedback-missing"));
  assert.ok(rules(terminalTarget).includes("loop-target-terminal"));
  assert.ok(rules(unbounded).includes("loop-limit-invalid"));
  assert.ok(rules(duplicate).includes("loop-id-duplicate"));
});

test("normalizes missing ids and clamps oversized limits without changing valid graphs", () => {
  const invalid = loopGraph();
  invalid.edges.find(edge => edge.loop).loop = { id: "NOT VALID", max_iterations: 99 };
  const fixed = applyLoopPolicy(invalid);
  assert.equal(fixed.edges.find(edge => edge.loop).loop.id, "review-revise-revision");
  assert.equal(fixed.edges.find(edge => edge.loop).loop.max_iterations, LOOP_POLICY_LIMITS.MAX_ITERATIONS);
  const valid = loopGraph();
  const normalized = applyLoopPolicy(valid);
  assert.deepEqual(normalized.edges.find(edge => edge.loop).bind, { review: "{{artifact:review:review.md}}" });
  assert.equal(normalized.edges.find(edge => edge.loop).loop.max_iterations, 2);
});
