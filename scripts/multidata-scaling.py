#!/usr/bin/env python3
"""Execute the frozen research/multidata-scaling/protocol.md; no synthetic fallback."""
import os
for k in ('OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS'): os.environ[k]='1'
import argparse, hashlib, io, json, platform, time, warnings, urllib.request
from pathlib import Path
import numpy as np
import pandas as pd
import scipy, sklearn
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.dummy import DummyClassifier
from sklearn.model_selection import StratifiedKFold
from sklearn.metrics import accuracy_score, balanced_accuracy_score, roc_auc_score, log_loss
from sklearn.exceptions import ConvergenceWarning

SOURCES={
 'wdbc':('breast-cancer-wisconsin/wdbc.data',17,569,30,'M'),
 'ionosphere':('ionosphere/ionosphere.data',52,351,34,'g'),
 'sonar':('undocumented/connectionist-bench/sonar/sonar.all-data',151,208,60,'M'),
 'banknote':('00267/data_banknote_authentication.txt',267,1372,4,1),
}
def sha(b): return hashlib.sha256(b).hexdigest()
def dump(p,x): p.write_text(json.dumps(x,indent=2,allow_nan=False)+'\n')
def metrics(y,p):
 return dict(accuracy=accuracy_score(y,p>=.5),balanced_accuracy=balanced_accuracy_score(y,p>=.5),roc_auc=roc_auc_score(y,p),log_loss=log_loss(y,p,labels=[0,1]))
def model(scaled,C,solver='lbfgs',tol=1e-6,max_iter=5000):
 return Pipeline([('scale',StandardScaler() if scaled else 'passthrough'),('lr',LogisticRegression(C=C,solver=solver,tol=tol,max_iter=max_iter,intercept_scaling=1000 if solver=='liblinear' else 1,random_state=0))])
def main():
 ap=argparse.ArgumentParser(); ap.add_argument('--output',required=True); args=ap.parse_args()
 out=Path(args.output); out.mkdir(parents=True,exist_ok=True); (out/'raw').mkdir(exist_ok=True)
 if (out/'outer_results.csv').exists(): raise RuntimeError('Refusing to overwrite existing results; use a new output directory')
 start=time.monotonic(); rows=[]; fits=[]; preds=[]; splits=[]; manifests=[]
 protocol=Path('research/multidata-scaling/protocol.md').read_bytes()
 dump(out/'environment.json',dict(python=platform.python_version(),sklearn=sklearn.__version__,numpy=np.__version__,pandas=pd.__version__,scipy=scipy.__version__,protocol_sha256=sha(protocol),script_sha256=sha(Path(__file__).read_bytes()),execution='local assisted; not engine submission'))
 (out/'protocol.md').write_bytes(protocol)
 def fit(m,X,y,context):
  if time.monotonic()-start>1800: raise TimeoutError('Frozen wall budget exhausted')
  t=time.monotonic()
  with warnings.catch_warnings(record=True) as ws:
   warnings.simplefilter('always'); m.fit(X,y)
  lr=m.named_steps['lr']; fits.append(dict(**context,n_iter=int(max(lr.n_iter_)),max_iter=lr.max_iter,limit_hit=bool(max(lr.n_iter_)>=lr.max_iter),convergence_warning=any(issubclass(w.category,ConvergenceWarning) for w in ws),warnings=' | '.join(str(w.message) for w in ws),seconds=time.monotonic()-t))
  return m
 for name,(suffix,uid,n,d,pos) in SOURCES.items():
  url='https://archive.ics.uci.edu/ml/machine-learning-databases/'+suffix
  raw=out/'raw'/f'{name}.data'
  if not raw.exists():
   for attempt in range(2):
    try:
     with urllib.request.urlopen(url,timeout=60) as r: data=r.read()
     raw.write_bytes(data); break
    except Exception:
     if attempt==1: raise
  data=raw.read_bytes(); df=pd.read_csv(io.BytesIO(data),header=None)
  X=df.iloc[:,2:].to_numpy(float) if name=='wdbc' else df.iloc[:,:-1].to_numpy(float)
  labels=df.iloc[:,1] if name=='wdbc' else df.iloc[:,-1]
  y=(labels==pos).to_numpy(dtype=int)
  assert X.shape==(n,d) and np.isfinite(X).all() and not df.isna().any().any() and len(np.unique(labels))==2 and y.sum()>0
  manifests.append(dict(dataset=name,url=url,page=f'https://archive.ics.uci.edu/dataset/{uid}',sha256=sha(data),rows=n,features=d,positive_label=pos,positive=int(y.sum()),negative=int(n-y.sum()),missing=0,license_review='pending human verification',duplicate_feature_rows=int(pd.DataFrame(X).duplicated().sum())))
  dump(out/'datasets.json',manifests)
  for seed in [13,37,73,101,137]:
   for fold,(tr,te) in enumerate(StratifiedKFold(5,shuffle=True,random_state=seed).split(X,y)):
    base=dict(dataset=name,seed=seed,fold=fold); splits.append(dict(**base,train=tr.tolist(),test=te.tolist()))
    dummy=DummyClassifier(strategy='prior').fit(X[tr],y[tr]); p=dummy.predict_proba(X[te])[:,1]
    # prior and most_frequent have the same majority prediction; prior permits log loss.
    rows.append(dict(**base,model='dummy',setting='primary',C=0,**metrics(y[te],p)))
    for scaled in [False,True]:
     for tuned in [False,True]:
      mid=('scaled' if scaled else 'raw')+('_tuned' if tuned else '_fixed')
      C=1.
      if tuned:
       scores=[]
       for candidate in [.001,.01,.1,1.,10.,100.,1000.]:
        ss=[]
        for inner,(it,iv) in enumerate(StratifiedKFold(3,shuffle=True,random_state=seed+fold+1000).split(X[tr],y[tr])):
         m=fit(model(scaled,candidate),X[tr][it],y[tr][it],dict(**base,model=mid,setting='inner',C=candidate,inner=inner))
         ss.append(balanced_accuracy_score(y[tr][iv],m.predict(X[tr][iv])))
        scores.append(np.mean(ss))
       C=[.001,.01,.1,1.,10.,100.,1000.][int(np.argmax(scores))]
      for setting,solver,tol,mi in [('primary','lbfgs',1e-6,5000),('strict','lbfgs',1e-8,20000),('liblinear','liblinear',1e-8,20000)]:
       m=fit(model(scaled,C,solver,tol,mi),X[tr],y[tr],dict(**base,model=mid,setting=setting,C=C,inner=-1))
       p=m.predict_proba(X[te])[:,1]
       rows.append(dict(**base,model=mid,setting=setting,C=C,**metrics(y[te],p)))
       preds.extend(dict(**base,model=mid,setting=setting,row=int(idx),target=int(target),probability=float(prob)) for idx,target,prob in zip(te,y[te],p))
    pd.DataFrame(rows).to_csv(out/'outer_results.csv',index=False)
    pd.DataFrame(fits).to_csv(out/'fit_diagnostics.csv',index=False)
    print(name,seed,fold,'elapsed',round(time.monotonic()-start,1),flush=True)
  dump(out/'splits.json',splits); pd.DataFrame(preds).to_csv(out/'predictions.csv',index=False)
 results=pd.DataFrame(rows)
 results.groupby(['dataset','model','setting'])[['accuracy','balanced_accuracy','roc_auc','log_loss']].agg(['mean','std','min','max']).to_csv(out/'summary.csv')
 dump(out/'execution.json',dict(status='complete',outer_rows=len(rows),fits=len(fits),elapsed_seconds=time.monotonic()-start,release_status='REVISE',human_approval=False))
if __name__=='__main__': main()
