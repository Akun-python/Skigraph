---
name: manuscript-quality-contract
description: Enforce substantive algorithm-paper completeness, section depth, argument continuity, evidence coverage, and experiment/figure/table linkage without padding or invented content.
---

# Manuscript quality contract

This contract is a **quality floor**, not a page-count target. It prevents a workflow from treating a short outline, a results memo, or a lightly formatted PDF as a complete paper.

## Required argument chain

The manuscript must make an explicit chain:

`problem → gap → question/hypotheses → method mechanism → protocol/design → evidence → analysis → limitations → bounded conclusion`.

Each link must be stated in prose and supported by upstream artifacts. A section heading alone does not satisfy a link.

## Algorithm-paper content floor

Unless the study is explicitly qualitative or a registered short paper, the draft must contain substantive prose for:

- abstract, introduction, related work, problem formulation;
- method with notation, algorithm/pseudocode, mechanism and complexity;
- data and preprocessing, leakage control, protocol and baselines;
- metrics and statistical unit of analysis;
- main results, ablations, sensitivity/robustness, failure cases;
- discussion, threats to validity, limitations, reproducibility, conclusion;
- tables for the main comparison and experimental design, plus figures that represent distinct measured claims.

The quality auditor uses configurable minimum word floors per section. The floors are a failure-closed diagnostic, not permission to pad text. Repeated generic prose, unsupported claims, and copied captions do not count as evidence.

## Evidence and linkage

Every reported number must be traceable to an evidence ID or an explicitly labelled derived calculation. Every experiment family must be marked measured, not-run, or not-applicable. Every figure/table must have a claim, source pointer, transformation, caption, limitation, and downstream citation. Results must discuss both positive and negative findings and must not turn ablations or sensitivity analyses into decorative sections.

## Revision state

A revision must preserve the prior reviewed manuscript, include a change map for every review item, and rerun this audit. Unresolved major issues, missing experiments, missing citations, missing rights, or missing human inputs remain open. A longer document cannot close them.

## Failure routing

- missing/weak experiment evidence or disconnected claims: `revise` / `draft`;
- figure-source or figure-count/linkage problems: `revise_figures`;
- bibliography/source verification: `revise_citations`;
- TeX/PDF/package defects: `revise_format`;
- author, rights, ethics, venue or other authorization: `needs_input`.

Never return `pass` solely because LaTeX compiles, a PDF has many pages, or static artifacts exist.
