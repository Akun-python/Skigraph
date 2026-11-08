import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadWorkflow } from "../core/workflow-loader.js";

const cwd = fileURLToPath(new URL("../..", import.meta.url));

test("algorithm paper carries measured evidence and declared figures through review and formatting", async () => {
  const graph = await loadWorkflow({ cwd, workflowId: "paper-algo" });
  const node = (id: string) => {
    const found = graph.nodes.find((n) => n.id === id);
    assert.ok(found, id);
    return found;
  };
  assert.ok(graph.edges.some((e) => e.from === "implement" && e.to === "evidence_audit"));
  assert.ok(graph.edges.some((e) => e.from === "evidence_audit" && e.to === "eda"));
  for (const id of ["stats", "figures", "draft", "review", "revise", "citations", "format", "release_gate"]) {
    assert.equal(node(id).inputs?.evidence_manifest, "{{artifact:evidence_audit:evidence_manifest.json}}", id);
    assert.ok(!node(id).optionalInputs?.includes("evidence_manifest"));
  }
  for (const name of ["figure1_main.pdf", "figure2_fold_differences.pdf", "figure3_difference_ranges.pdf"]) {
    assert.ok(node("figures").outputs.some((o) => o.name === name && o.required));
    for (const id of ["draft", "review", "revise", "format"]) {
      assert.ok(Object.values(node(id).inputs ?? {}).includes(`{{artifact:figures:${name}}}`), `${id}: ${name}`);
    }
  }
  assert.match(node("stats").task, /overlapping CV folds/);
  assert.match(node("release_gate").task, /not a universal 15-25 page/);
  assert.ok(graph.edges.some((e) => e.from === "revise" && e.to === "review" && e.bind?.manuscript === "{{artifact:revise:revised_manuscript}}"));
  assert.ok(graph.nodes.some((n) => n.id === "manuscript_quality"));
  assert.ok(graph.edges.some((e) => e.from === "draft" && e.to === "manuscript_quality"));
  assert.equal(node("manuscript_quality").outputs.find((o) => o.name === "manuscript_quality_audit.json")?.required, true);
  assert.match(node("draft").task, /substantive algorithm paper/);
  assert.match(node("review").task, /failed manuscript_quality_audit/);
  const search = node("candidate_search");
  assert.ok(search.outputs.some((o) => o.name === "candidate_search.json" && o.required));
  assert.ok(search.outputs.some((o) => o.name === "candidate_ledger.json" && o.required));
  assert.ok(search.outputs.some((o) => o.name === "search_decision.json" && o.required));
  assert.ok(graph.edges.some((e) => e.from === "protocol" && e.to === "candidate_search"));
  assert.ok(graph.edges.some((e) => e.from === "candidate_search" && e.to === "implement"));
  assert.match(search.task, /at least three/);
  assert.match(search.task, /outer test results/);
  assert.match(node("implement").task, /strongest alternatives/);
});
