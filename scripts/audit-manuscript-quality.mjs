#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const input = process.argv[2];
const output = process.argv[3] ?? 'manuscript_quality_audit.json';
if (!input) throw new Error('Usage: node scripts/audit-manuscript-quality.mjs <manuscript.md> [output.json]');
const text = fs.readFileSync(input, 'utf8');
const headings = [...text.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => ({ title: m[1].trim(), index: m.index ?? 0 }));
const sections = {};
for (let i = 0; i < headings.length; i++) {
  const start = headings[i].index;
  const end = headings[i + 1]?.index ?? text.length;
  const body = text.slice(start, end).replace(/^#{1,3}\s+.+$/m, '').trim();
  const words = body.match(/\b[\p{L}\p{N}][\p{L}\p{N}'’.-]*\b/gu)?.length ?? 0;
  sections[headings[i].title.toLowerCase()] = { title: headings[i].title, words, chars: body.length };
}
const aliases = {
  abstract: ['abstract'], introduction: ['introduction', 'background'], 'related work': ['related work', 'literature review'],
  method: ['method', 'methods', 'approach'], data: ['data', 'dataset', 'preprocessing'], experiment: ['experimental design', 'experiments', 'experimental setup', 'protocol'],
  results: ['results', 'findings'], discussion: ['discussion'], limitations: ['limitations', 'threats to validity'], reproducibility: ['reproducibility', 'reproducible'], conclusion: ['conclusion']
};
const normalize = (value) => value.toLowerCase().replace(/^\d+(?:\.\d+)*\s*/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const floors = { abstract: 120, introduction: 350, 'related work': 300, method: 600, data: 350, experiment: 450, results: 700, discussion: 400, limitations: 250, reproducibility: 180, conclusion: 120 };
const resolved = {};
for (const [key, names] of Object.entries(aliases)) {
  const found = Object.values(sections).find((s) => names.some((name) => normalize(s.title) === name || normalize(s.title).includes(name)));
  resolved[key] = found ? { ...found, minimumWords: floors[key], pass: found.words >= floors[key] } : { minimumWords: floors[key], words: 0, pass: false, missing: true };
}
const lower = text.toLowerCase();
const chain = {
  problem: /problem|motivat|task formul/.test(lower), gap: /gap|limitation of prior|remains unclear/.test(lower),
  question: /research question|hypothes|we ask|this paper asks/.test(lower), mechanism: /mechanism|equation|algorithm|pseudocode|objective|loss/.test(lower),
  protocol: /protocol|split|baseline|metric|seed|cross-validation|evaluation/.test(lower), evidence: /evidence|dataset|measured|artifact|provenance|result/.test(lower),
  analysis: /analysis|statistical|uncertainty|sensitivity|ablation/.test(lower), limitations: /limitation|threats to validity|censor|leakage|bias/.test(lower), conclusion: /conclusion|we find|we conclude/.test(lower)
};
const figureCount = (text.match(/!\[[^\]]*\]\([^)]*\)|Figure\s+\d+|Fig\.\s*\d+/gi) ?? []).length;
const tableCount = (text.match(/Table\s+\d+/gi) ?? []).length;
const numericCount = (text.match(/(?<![A-Za-z])[-+]?\d+(?:\.\d+)?(?:%|\s*±)?/g) ?? []).length;
const result = { schema_version: 1, input: path.resolve(input), section_count: headings.length, sections: resolved, argument_chain: chain, figure_mentions: figureCount, table_mentions: tableCount, numeric_mentions: numericCount, pass: Object.values(resolved).every((s) => s.pass) && Object.values(chain).every(Boolean) && figureCount >= 4 && tableCount >= 2, failures: [], remediation: ['Expand each failed section with evidence-linked explanation, not generic padding.', 'Add missing experiment families or mark them not-run with reasons.', 'Add transitions that connect question, mechanism, protocol, evidence, analysis and conclusion.', 'Re-run this audit after revision; compilation and page count cannot override a failed substantive gate.'] };
for (const [key, value] of Object.entries(resolved)) if (!value.pass) result.failures.push(`section:${key}:${value.missing ? 'missing' : `${value.words}<${value.minimumWords} words`}`);
for (const [key, value] of Object.entries(chain)) if (!value) result.failures.push(`argument-link:${key}`);
if (figureCount < 4) result.failures.push(`figures:${figureCount}<4 distinct mentions`);
if (tableCount < 2) result.failures.push(`tables:${tableCount}<2 table mentions`);
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.pass ? 0 : 2;
