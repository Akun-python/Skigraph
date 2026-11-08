# Four-dataset exploratory scaling study

The repository was synchronized to `c26f62d` before this study. This is locally assisted research, not a completed engine workflow or a release-approved paper.

## Reproduce

From repository root, with Python and NumPy/pandas/SciPy/scikit-learn/Matplotlib installed:

```bash
python3 scripts/multidata-scaling.py --output .skill-workflows/runs/multidata-scaling-new
python3 scripts/report-multidata-scaling.py .skill-workflows/runs/multidata-scaling-new
cd .skill-workflows/runs/multidata-scaling-new
tectonic paper.tex
```

The experiment refuses to overwrite an existing results CSV. The reporting script regenerates derived artifacts. Data are downloaded from UCI with no synthetic fallback. Python/package versions and script/protocol hashes are recorded. BLAS threads are limited to one; there is a bounded wall-clock budget. See `protocol.md` for the frozen choices. Exact byte equality of PDFs is not guaranteed.

## Completed local run

Directory: `.skill-workflows/runs/multidata-scaling-v1/` (ignored local research output, not distributed in git).

- WDBC: 569 rows, 30 predictors; Ionosphere: 351/34; Sonar: 208/60; Banknote: 1372/4.
- 100 paired outer splits, 5400 fits, 1300 outer evaluation records; approximately 313 seconds in the recorded environment.
- `manuscript.md`, `paper.tex`, `paper.pdf`: unapproved English research draft.
- `datasets.json`, `environment.json`, `splits.json`, `predictions.csv`, `fit_diagnostics.csv`, `outer_results.csv`, `summary.csv`: primary records.
- `primary_table.csv`, `paired_differences.csv`, `sensitivity.csv`: descriptive analysis.
- Six distinct figures, inventory/provenance, evidence ledger and explicit gap report.
- `audit.json`, `internal_review.md`, `compile.log`: bounded local checks and unresolved gates.

Do not interpret overlapping-fold SD as a confidence interval. Primary and strict WDBC fits still warn; raw/scaled objectives are not equivalent. Duplicate feature rows are not group-blocked. Dataset rights, original references, human authorship, software attribution and venue policies remain unverified. Coordinate-equivalent penalties, grouped validation and independent reruns remain separate future work. Status remains **REVISE**, not publication-ready.
