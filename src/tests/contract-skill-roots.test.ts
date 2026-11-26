import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkflow, resolveGraphSkillPins } from "../core/workflow-loader.js";

// Bundles can keep the workflow tree under `.skill-workflows/` while the skill
// contracts live in a sibling `skills/` directory at the repository root. The
// contract path must still resolve, without letting it escape either root.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

test("contract paths fall back to repository skill roots beside the workflow bundle", async () => {
  const graph = await loadWorkflow({ cwd: repoRoot, workflowId: "paper" });
  const pins = resolveGraphSkillPins(graph, repoRoot);
  assert.ok(pins.length > 0, "paper must pin skills");
  for (const pin of pins) {
    assert.ok(pin.filePath.endsWith("SKILL.md"), pin.id);
    assert.equal(dirname(pin.filePath), join(repoRoot, "skills", pin.id));
  }
});

test("a missing contract path still fails instead of resolving from an unrelated root", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const empty = await mkdtemp(join(tmpdir(), "skigraph-empty-"));
  try {
    await assert.rejects(
      () => loadWorkflow({
        cwd: empty,
        workflowId: "paper",
        roots: { projectRoots: [], userRoots: [join(repoRoot, ".skill-workflows")] },
      }),
      (error: Error) => /SKILL\.md not found for path/.test(error.message),
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});
