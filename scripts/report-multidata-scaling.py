#!/usr/bin/env python3
"""Generate descriptive evidence and a clearly unapproved research draft."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
 ap=argparse.ArgumentParser(); ap.add_argument('directory'); a=ap.parse_args(); d=Path(a.directory)
 r=pd.read_csv(d/'outer_results.csv'); f=pd.read_csv(d/'fit_diagnostics.csv'); pred=pd.read_csv(d/'predictions.csv'); splits=json.loads((d/'splits.json').read_text()); datasets=json.loads((d/'datasets.json').read_text())
 assert len(r)==1300 and len(f)==5400 and len(splits)==100
 assert not r.duplicated(['dataset','seed','fold','model','setting']).any()
 for ds in datasets:
  name=ds['dataset']; pp=pred[pred.dataset==name]
  assert len(pp)==ds['rows']*5*12
  for s in [x for x in splits if x['dataset']==name]:
   assert not set(s['train'])&set(s['test'])
   assert len(s['train'])+len(s['test'])==ds['rows']
  for (seed,fold,mid,setting),g in pp.groupby(['seed','fold','model','setting']):
   rr=r[(r.dataset==name)&(r.seed==seed)&(r.fold==fold)&(r.model==mid)&(r.setting==setting)].iloc[0]
   from sklearn.metrics import balanced_accuracy_score
   assert abs(balanced_accuracy_score(g.target,g.probability>=.5)-rr.balanced_accuracy)<1e-12
 primary=r[r.setting=='primary']; names=sorted(r.dataset.unique()); mids=['raw_fixed','scaled_fixed','raw_tuned','scaled_tuned']; colors=['#005A8D','#9C4C00','#504090','#00735C']; figs=[]
 def save(fig,key,claim,caption,source,transform):
  fig.savefig(d/(key+'.pdf')); fig.savefig(d/(key+'.png'),dpi=160); plt.close(fig)
  figs.append(dict(id=key,label='fig:'+key,claim_ids=[claim],asset=key+'.pdf',sha256=sha(d/(key+'.pdf')),source_artifact=source,source_sha256=sha(d/source),transform=transform,regeneration_command=f'python3 scripts/report-multidata-scaling.py {d}',caption=caption,alt_text=caption,data_alternative=source,downstream_reference='paper.tex',human_review='pending'))
 fig,ax=plt.subplots(figsize=(8,4),layout='constrained')
 for i,m in enumerate(mids):
  vals=primary[primary.model==m].groupby('dataset').balanced_accuracy.mean().reindex(names)
  ax.plot(range(4),vals,marker=['o','s','^','D'][i],color=colors[i],label=m)
 ax.set(xticks=range(4),xticklabels=names,ylabel='Mean balanced accuracy',ylim=(.5,1)); ax.legend(ncol=2,fontsize=8)
 save(fig,'performance','C1','Primary balanced accuracy: arithmetic means over 25 overlapping outer folds per dataset; no confidence intervals. Dataset order is alphabetical, lines identify pipelines rather than a continuous trend.','outer_results.csv','primary setting; group mean by dataset/model')
 paired=[]
 for tuned in ['fixed','tuned']:
  wide=primary.pivot(index=['dataset','seed','fold'],columns='model',values='balanced_accuracy')
  dd=wide['scaled_'+tuned]-wide['raw_'+tuned]
  paired.extend(dict(dataset=idx[0],seed=idx[1],fold=idx[2],comparison=tuned,difference=float(v)) for idx,v in dd.items())
 pd.DataFrame(paired).to_csv(d/'paired_differences.csv',index=False); pair=pd.DataFrame(paired)
 fig,ax=plt.subplots(figsize=(8,4),layout='constrained')
 for i,n in enumerate(names):
  for j,c in enumerate(['fixed','tuned']):
   vals=pair[(pair.dataset==n)&(pair.comparison==c)].difference.to_numpy()
   ax.scatter(i+(j-.5)*.24+np.linspace(-.04,.04,len(vals)),vals,marker=['o','x'][j],color=colors[j],alpha=.65,label=c if i==0 else None)
 ax.axhline(0,color='black',lw=.7); ax.set(xticks=range(4),xticklabels=names,ylabel='Paired balanced accuracy: scaled − raw'); ax.legend()
 save(fig,'paired','C2','All 25 paired fold differences per dataset for fixed and tuned C. Deterministic horizontal offsets separate points; folds are dependent, not independent replications.','paired_differences.csv','scaled minus raw on identical dataset/seed/fold')
 fig,ax=plt.subplots(figsize=(8,4),layout='constrained')
 for i,m in enumerate(mids):
  ax.plot(range(4),primary[primary.model==m].groupby('dataset').log_loss.mean().reindex(names),marker=['o','s','^','D'][i],color=colors[i],label=m)
 ax.set(xticks=range(4),xticklabels=names,ylabel='Mean log loss (lower is better)'); ax.legend(fontsize=8)
 save(fig,'logloss','C3','Primary log loss means over 25 outer folds. This is a probability-sensitive secondary outcome, not evidence of calibration or clinical utility.','outer_results.csv','primary setting; group log-loss means')
 fig,axes=plt.subplots(1,2,figsize=(9,4),layout='constrained')
 for ax,m in zip(axes,['raw_tuned','scaled_tuned']):
  counts=primary[primary.model==m].groupby(['dataset','C']).size().unstack(fill_value=0).reindex(names).reindex(columns=[.001,.01,.1,1,10,100,1000],fill_value=0)
  ax.imshow(counts,aspect='auto',vmin=0,vmax=25,cmap='Blues'); ax.set(title=m,yticks=range(4),yticklabels=names,xticks=range(7),xticklabels=['.001','.01','.1','1','10','100','1000'],xlabel='Inner-selected C')
  for y in range(4):
   for x in range(7): ax.text(x,y,str(counts.iloc[y,x]),ha='center',va='center',color='white' if counts.iloc[y,x]>12 else 'black',fontsize=8)
 save(fig,'selection','C4','Counts of inner-selected C across 25 outer splits; selection uses inner balanced accuracy only. Counts are printed to avoid reliance on color.','outer_results.csv','primary tuned model C frequency, fixed grid')
 sensitivity=[]
 for setting in ['strict','liblinear']:
  p=r[r.setting==setting].merge(primary,on=['dataset','seed','fold','model'],suffixes=('_s','_p'))
  for _,z in p.iterrows(): sensitivity.append(dict(dataset=z.dataset,model=z.model,seed=z.seed,fold=z.fold,setting=setting,ba_difference=z.balanced_accuracy_s-z.balanced_accuracy_p,logloss_difference=z.log_loss_s-z.log_loss_p))
 sens=pd.DataFrame(sensitivity); sens.to_csv(d/'sensitivity.csv',index=False)
 fig,axes=plt.subplots(1,2,figsize=(9,4),layout='constrained')
 for ax,setting in zip(axes,['strict','liblinear']):
  for i,n in enumerate(names):
   vals=sens[(sens.dataset==n)&(sens.setting==setting)].ba_difference.to_numpy(); ax.scatter(i+np.linspace(-.15,.15,len(vals)),vals,s=12,color=colors[i])
  ax.axhline(0,color='black',lw=.7); ax.set(title=setting,xticks=range(4),xticklabels=names,ylabel='Balanced accuracy − primary')
 save(fig,'sensitivity','C5','Optimizer sensitivity for every fixed and selected-C outer model. Strict LBFGS and liblinear retain primary C without reselection. Liblinear is not an exact equivalent objective because its synthetic intercept is penalized.','sensitivity.csv','sensitivity minus primary on matched dataset/seed/fold/model')
 fig,ax=plt.subplots(figsize=(8,4),layout='constrained')
 cats=['inner','primary','strict','liblinear']; w=f[f.dataset=='wdbc']
 warning=[int(w[w.setting==c].convergence_warning.sum()) for c in cats]; hits=[int(w[w.setting==c].limit_hit.sum()) for c in cats]
 ax.bar(np.arange(4)-.18,warning,.36,label='ConvergenceWarning',color=colors[0]); ax.bar(np.arange(4)+.18,hits,.36,label='iteration count ≥ limit',color=colors[1],hatch='//')
 ax.set(xticks=range(4),xticklabels=cats,ylabel='Flagged WDBC fits (different denominators)'); ax.legend()
 save(fig,'warnings','C6','WDBC fit diagnostics: inner n=1050; each outer setting n=100. Convergence warnings and iteration-limit flags differ; strict fits can warn before the iteration cap. Other datasets had no such flags. No flag is not proof of equal optimization quality.','fit_diagnostics.csv','WDBC sum of each diagnostic flag by setting; all fits retained')
 (d/'figure_inventory.json').write_text(json.dumps(figs,indent=2)+'\n'); (d/'figure_provenance.json').write_text(json.dumps({'figures':figs,'scientific_approval':False},indent=2)+'\n')
 (d/'figure_gap_report.md').write_text('# Figure gap report\n\nNo unfilled figure slot for this bounded descriptive draft: six distinct numbered figures cover performance, paired differences, probability loss, selection, numerical sensitivity and warnings. This does not close scientific, accessibility or publication gates. Coordinate-equivalent penalty and grouped duplicate-aware validation remain unperformed.\n')
 table=primary.groupby(['dataset','model']).agg(BA=('balanced_accuracy','mean'),SD=('balanced_accuracy','std'),minimum=('balanced_accuracy','min'),maximum=('balanced_accuracy','max'),AUC=('roc_auc','mean'),LogLoss=('log_loss','mean')).reset_index(); table.to_csv(d/'primary_table.csv',index=False)
 tabletext=table.to_string(index=False,float_format=lambda x:f'{x:.6f}')
 deltas=pair.groupby(['dataset','comparison']).difference.agg(['mean','std','min','max']).to_string(float_format=lambda x:f'{x:.6f}')
 sensitivetext=sens.groupby(['dataset','setting']).ba_difference.agg(['mean','min','max']).to_string(float_format=lambda x:f'{x:.6f}')
 sections=[('Abstract',f'We evaluated raw and standardized L2 logistic-regression pipelines on four convenience-selected UCI binary datasets using 25 overlapping outer folds per dataset and training-only nested C selection. The run completed 5,400 fits and 1,300 outer model evaluations. Standardization was not uniformly beneficial. WDBC showed positive mean paired balanced-accuracy changes, while Banknote favored raw features at fixed C. These are exploratory pipeline comparisons, not a new algorithm or an isolated causal scaling effect. WDBC optimization warnings persisted under stricter settings. All summaries are descriptive; no confidence intervals or independent-fold tests are reported.'),
 ('Introduction','Feature scaling changes both optimization behavior and the effective L2 penalty in the original feature coordinates. Equal numeric C does not equal an unchanged hypothesis preference. This study extends a previously inspected single-WDBC analysis to three additional public datasets. The aim is an auditable comparison, not a literature novelty claim. Dataset choice was fixed before this run but informed by convenience and previous WDBC inspection; this is not preregistration or independent confirmation.'),
 ('Data and provenance','Downloads came directly from the UCI archive; exact URLs and SHA-256 values are in datasets.json. WDBC has 569 rows and 30 predictors (identifier excluded); Ionosphere 351 and 34; Sonar 208 and 60; Banknote 1372 and 4. The script found no missing numeric entries. Feature-duplicate rows numbered 0, 1, 0 and 24 respectively. Splits are row-stratified, not duplicate-grouped. Feature duplicates may span train/test and optimistic generalization is possible, especially for Banknote. Independent-subject or group metadata was not validated. Dataset reuse permissions and original provenance descriptions need human verification.'),
 ('Methods','Five fixed seeds (13, 37, 73, 101, 137) each generated five stratified outer folds. Three inner folds selected C from 0.001 to 1000 on a seven-value logarithmic grid using balanced accuracy. Smallest C won ties. StandardScaler was fitted within each pipeline and each training fold. Models included a prior-probability dummy (majority-class decisions), raw/scaled fixed C=1, and raw/scaled inner-tuned C. Primary LBFGS used tolerance 1e-6 and 5000 iterations. Strict LBFGS used 1e-8 and 20000 iterations; liblinear used those strict settings and intercept_scaling=1000. Sensitivity refits retained selected C without reselection. Liblinear penalizes its synthetic intercept and is not an exactly equivalent objective. Outer predictions never selected C or the reported solver. Positive labels and all row indices are preserved in the manifest/splits. Scikit-learn was 1.7.2; actual dependencies are recorded in environment.json.'),
 ('Statistical scope','Balanced accuracy was primary; accuracy, ROC AUC and log loss were secondary. Means, sample SD, minima, maxima and paired differences describe partition stability only. Overlapping folds reuse observations; neither fold count nor seed count is an independent sample size. We performed no independent-fold significance tests, no confidence intervals and no population-of-datasets inference. This convenience sample cannot establish universal superiority. Repeated use of WDBC makes its results exploratory.'),
 ('Results', 'Primary numerical summaries follow. Dummy balanced accuracy was 0.5 for every dataset. Figures 1 and 2 describe primary and paired performance; Figure 3 shows secondary probability loss. Figure 4 documents training-only C selection. Figures 5 and 6 expose numerical sensitivity and fit warnings. The CSV tables preserve full precision.\n\n'+tabletext+'\n\nPaired scaled-minus-raw balanced accuracy:\n'+deltas+'\n\nNumerical sensitivity balanced-accuracy differences:\n'+sensitivetext),
 ('Optimization diagnostics',f'Across WDBC, primary outer fits had {int(w[w.setting=="primary"].convergence_warning.sum())}/100 convergence warnings and {int(w[w.setting=="primary"].limit_hit.sum())}/100 iteration-limit flags; primary inner fits had {int(w[w.setting=="inner"].convergence_warning.sum())}/1050 warnings. Strict outer fits had {int(w[w.setting=="strict"].convergence_warning.sum())}/100 warnings despite zero iteration-limit flags. Liblinear had zero warnings among 100 outer fits. All other datasets had zero recorded convergence warnings. Protocol deviation: objective values and directly paired probability differences were not separately tabulated; per-observation probabilities are preserved, but objective/parameter equivalence remains unassessed. Warnings were retained, not suppressed or replaced with a favorable solver. Absence of warnings does not prove optimizer equivalence; warning type and predictive stability cannot certify an optimum.'),
 ('Discussion and limitations','The direction and magnitude of scaling differences depend on the dataset and on fixed versus selected regularization. Strong WDBC gains do not transfer uniformly to these other tasks. Tuning C can change, but cannot remove, the distinction between scale-dependent penalties. Stricter optimizer refits help identify numerical sensitivity but do not isolate conditioning from regularization geometry. No coordinate-equivalent penalty experiment was performed. Finite grid selection, small datasets, duplicate rows, unknown grouping, repeated partition reuse and convenience sampling restrict interpretation. No calibration analysis, external validation, fairness evaluation or clinical utility study was performed. A duplicate-grouped reanalysis should be frozen separately rather than silently replacing this run.'),
 ('Conclusion','This run provides a reproducible, evidence-linked exploratory benchmark. Standardization is a pipeline choice to evaluate, not a universally dominant intervention. The observed results support dataset-specific descriptions only. Scientific and human release gates remain open.'),
 ('Reproducibility and declarations','Run scripts/multidata-scaling.py with a new output directory, then scripts/report-multidata-scaling.py on that directory. Protocol, splits, per-fit warnings, per-observation probabilities and source hashes are retained locally. Execution was locally assisted and was not submitted through the SkillGraph engine. No human authorship, funding, conflicts, ethics exemption, data license, venue compliance or submission approval is asserted. AI assisted protocol, code, analysis and writing; accountable humans must verify content and disclosure. Bundled K-Dense scientific-writing, scientific-visualization, experimental-design, scikit-learn and statistical-analysis guidance informed the process. Their suggested bibliographic attribution remains unverified and is not fabricated here. This document is an unapproved research draft, not peer-reviewed or publication-ready.'),
 ('Source access points (bibliographic verification pending)','UCI dataset landing pages: https://archive.ics.uci.edu/dataset/17 ; https://archive.ics.uci.edu/dataset/52 ; https://archive.ics.uci.edu/dataset/151 ; https://archive.ics.uci.edu/dataset/267 . Downloaded data are computationally checked, but landing-page licensing and original literature have not been verified. Software and procedural attribution also require human bibliographic review.')]
 title='Standardization, regularization and numerical sensitivity across four public binary-classification datasets'
 md='# '+title+'\n\n**UNAPPROVED EXPLORATORY RESEARCH DRAFT — REVISE**\n\n'+'\n\n'.join('## '+h+'\n\n'+t for h,t in sections)
 md+='\n\n## Figures\n\n'+'\n\n'.join(f'### Figure {i+1}: {z["id"]}\n\n![{z["alt_text"]}]({z["id"]}.png)\n\n{z["caption"]}' for i,z in enumerate(figs))
 (d/'manuscript.md').write_text(md+'\n')
 def esc(s):
  for c,v in [('\\',r'\textbackslash{}'),('&',r'\&'),('%',r'\%'),('$',r'\$'),('#',r'\#'),('_',r'\_')]: s=s.replace(c,v)
  return s.replace('−','-').replace('×','x').replace('≥',r'$\geq$')
 tex=r'\documentclass[11pt,a4paper]{article}'+'\n'+r'\usepackage[margin=24mm]{geometry}\usepackage{graphicx}\usepackage{hyperref}\usepackage{longtable}\usepackage{booktabs}\usepackage{fancyvrb}\setlength{\emergencystretch}{3em}'+'\n'+r'\title{'+title+r'}\author{Unapproved research draft; authorship unresolved}\date{}\begin{document}\maketitle\noindent\textbf{EXPLORATORY DRAFT --- REVISE. Not submission approved.}'+'\n'
 for h,t in sections:
  tex+='\n\\section{'+esc(h)+'}\n'
  if h=='Results':
   tex+=esc(t.split('\n\n')[0])+'\n'
   tex+='\\begin{longtable}{llrrrr}\\toprule Dataset & Pipeline & BA & SD & AUC & Log loss\\\\\\midrule\n'
   for _,row in table.iterrows(): tex+=' & '.join([esc(row.dataset),esc(row.model)]+[f'{row[k]:.4f}' for k in ['BA','SD','AUC','LogLoss']])+r'\\'+'\n'
   tex+=r'\bottomrule\end{longtable}'+'\n'
   tex+='Paired and sensitivity ranges are retained in the machine-readable tables. '
   for z in figs: tex+='See Figure~\\ref{'+z['label']+'}. '
  elif h.startswith('Source access'):
   tex+='UCI dataset landing pages (metadata and licensing not yet verified):\n'
   for uid in [17,52,151,267]: tex+=r'\url{https://archive.ics.uci.edu/dataset/'+str(uid)+r'}\par'+'\n'
   tex+='Original literature and software attribution require human bibliographic review.\n'
  else: tex+=esc(t)+'\n'
 for z in figs: tex+='\n\\begin{figure}[p]\\centering\\includegraphics[width=\\linewidth]{'+z['asset']+'}\\caption{'+esc(z['caption'])+'}\\label{'+z['label']+'}\\end{figure}\n'
 tex+='\\end{document}\n'; (d/'paper.tex').write_text(tex)
 (d/'evidence_ledger.md').write_text('# Evidence ledger\n\nComputational checks are not accountable-human verification.\n\n'+'\n'.join(f'- {z["claim_ids"][0]}: Figure {i+1}, source `{z["source_artifact"]}`, SHA-256 `{z["source_sha256"]}`; transform: {z["transform"]}; human verification pending.' for i,z in enumerate(figs))+'\n\nMethods: protocol.md and scripts/multidata-scaling.py. Data: datasets.json and raw/<dataset>.data. Numeric prose: primary_table.csv, paired_differences.csv, sensitivity.csv, fit_diagnostics.csv. Predictions and split disjointness were recomputed/checked locally. Group independence and dataset rights are not established.\n')
 (d/'internal_review.md').write_text('# Internal evidence/engineering self-audit — not external peer review\n\nStatus: REVISE / needs_input before publication.\n\nCompleted: four actual downloads; manifest dimensions and hashes; 100 split records; 5400 fit diagnostics; 1300 evaluations; exact prediction denominators and balanced-accuracy recomputation; matched pipeline splits; nested training-only scaling/C selection; six distinct figures with labels and references; sensitivity warning reporting.\n\nMajor open issues: dataset rights and original references unverified; accountable human authors absent; no venue/policy approval; duplicate feature rows not group-blocked; WDBC warnings persist under strict settings; no coordinate-equivalent penalty experiment; no independent re-execution; figure/PDF final-size visual and accessibility review pending. Protocol deviation: objective values and directly paired probability differences were not separately tabulated; raw per-observation probabilities are preserved, but objective/parameter equivalence remains unassessed. No independent-fold p-values/CI should be added. Do not claim a new algorithm, universal superiority, clinical utility or independent replication.\n\nRepair routes: duplicate/group validation -> protocol and new bounded experiment; numerical mechanism -> protocol; bibliographic/license attribution -> citations/human; visual issues -> figures/format; author/venue approval -> needs_input. Compile success cannot close these gates.\n')
 (d/'audit.json').write_text(json.dumps(dict(structural_prediction_checks='pass',outer_rows=len(r),fits=len(f),figures=len(figs),release_status='REVISE',human_approved=False),indent=2)+'\n')
 print(tabletext); print(deltas)
if __name__=='__main__': main()
