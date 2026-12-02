import {Worker} from 'node:worker_threads';
import type {Store} from './database.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import type {WriteContext} from './audit.ts';
import {financeRevision} from './finance-contracts.ts';
import {invalid} from './contracts.ts';
import {FileJobError} from './file-job-types.ts';
import {financeDigest} from './finance-canonical.ts';
import {importSteps,unpackCandidate,type WorkbookStepInput,type mapWorkbookStep} from './finance-case001-import.ts';
import {workbookMapping,workbookStages} from './finance-workbook-stage.ts';

type StepResult=ReturnType<typeof mapWorkbookStep>;
function parseStep(input:WorkbookStepInput):Promise<StepResult>{
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./finance-workbook-worker.ts',import.meta.url),{workerData:input,execArgv:['--experimental-strip-types']});
    const timer=setTimeout(()=>{reject(new FileJobError('WORKBOOK_TIMEOUT',504,'Workbook parsing timed out. Retry the current batch.'));void worker.terminate();},90000);
    worker.once('message',m=>{
      clearTimeout(timer);
      if(m.ok)resolve(m.value);
      else reject(Object.assign(Error(m.error),{status:m.status}));
    });
    worker.once('error',e=>{clearTimeout(timer);reject(e);});
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('Workbook worker closed before returning a result'));});
  });
}
type Bindings={
  authorize:(user:any,p:string)=>{uid:string};
  writable:(p:string,v:string,revision:number)=>void;
  snapshot:(p:string,v:string)=>FinanceSnapshot;
  rights:(user:any,p:string,before:FinanceSnapshot,after:FinanceSnapshot)=>unknown;
  receiptRights:(user:any,p:string,changeId:string)=>void;
  confirm:(user:any,p:string,v:string,body:any,candidate:FinanceSnapshot|null,context:WriteContext)=>any;
};
export function financeWorkbookImport(store:Store,bindings:Bindings){
  const db=store.db,stage=workbookStages(db),running=new Map<string,Promise<any>>();
  function session(user:any,p:string,v:string,id:string){
    const live=bindings.authorize(user,p);
    const s=stage.find(live.uid,p,v,id);
    if(s.mapping!==workbookMapping)return invalid('The workbook mapping changed. Create a new preview.',409);
    return {live,s};
  }
  function describe(s:ReturnType<typeof stage.find>){
    return {...stage.info(s),steps:importSteps};
  }
  function checkResult(live:any,p:string,result:any){
    const change=result?.changeSetId??result?.originalChangeSetId;
    if(change)bindings.receiptRights(live,p,change);
  }
  function start(user:any,p:string,v:string,body:any){
    return store.transaction(()=>{
      const live=bindings.authorize(user,p),revision=financeRevision(body.revision);
      bindings.writable(p,v,revision);
      const result=stage.start(live.uid,p,v,revision,body.fileSha256,body.fileSize);
      if(result.status==='upload'){
        const prior=db.prepare(`SELECT candidate_sha,result_json FROM finance_workbook_imports WHERE project_id=? AND version_id=? AND
          mapping=? AND file_sha=? AND file_size=? AND status='confirmed' AND confirmed_revision=? ORDER BY rowid LIMIT 1`)
          .get(p,v,workbookMapping,body.fileSha256,body.fileSize,revision);
        if(prior){
          const saved=JSON.parse(String(prior.result_json));
          checkResult(live,p,saved);
          const unchanged={ok:true,id:v,projectId:p,revision,unchanged:true,changeSetId:null,
            originalChangeSetId:saved.changeSetId??saved.originalChangeSetId??null};
          db.prepare(`UPDATE finance_workbook_imports SET status='confirmed',step=?,candidate_sha=?,confirmed_revision=?,
            candidate_json=NULL,preview_json=NULL,result_json=? WHERE id=?`).run(importSteps.length,prior.candidate_sha,revision,JSON.stringify(unchanged),result.id);
          db.prepare('DELETE FROM finance_workbook_chunks WHERE session_id=?').run(result.id);
          return describe(stage.find(live.uid,p,v,result.id));
        }
      }
      checkResult(live,p,result.result);
      return {...result,steps:importSteps};
    });
  }
  function get(user:any,p:string,v:string,id:string){
    const {s,live}=session(user,p,v,id),info=describe(s);
    checkResult(live,p,info.result);
    return info;
  }
  function upload(user:any,p:string,v:string,id:string,body:any){
    return store.transaction(()=>{
      const {s}=session(user,p,v,id);
      bindings.writable(p,v,s.base_revision);
      return {...stage.put(s,body.ordinal,body.sha256,body.bytes),steps:importSteps};
    });
  }
  function cancel(user:any,p:string,v:string,id:string){
    return store.transaction(()=>stage.cancel(session(user,p,v,id).s));
  }
  async function advance(user:any,p:string,v:string,id:string,body:any,guard:()=>void){
    const {s,live}=session(user,p,v,id);
    bindings.writable(p,v,s.base_revision);
    if(!Number.isSafeInteger(body.step)||body.step<0||body.step>s.step)return invalid('Workbook processing batch is out of sequence',409);
    if(body.step<s.step||s.status!=='upload')return describe(s);
    const same=running.get(id);
    if(same){await same;guard();return get(user,p,v,id);}
    if(running.size>=3)return invalid('Workbook processors are busy. Retry this batch.',429);
    const input={stage:s.step,actor:live.uid,previous:s.candidate_json,previousDigest:s.candidate_sha,target:bindings.snapshot(p,v),bytes:stage.bytes(s)};
    const work=parseStep(input).then(result=>store.transaction(()=>{
      guard();
      const current=session(user,p,v,id);
      bindings.writable(p,v,s.base_revision);
      if(current.s.step!==s.step||current.s.status!=='upload')return describe(current.s);
      if(result.done)bindings.rights(current.live,p,input.target,unpackCandidate(result.candidate));
      db.prepare(`UPDATE finance_workbook_imports SET step=step+1,status=?,candidate_sha=?,candidate_json=?,preview_json=? WHERE id=?`)
        .run(result.done?'ready':'upload',result.digest,result.candidate,result.preview?JSON.stringify(result.preview):null,id);
      return get(user,p,v,id);
    })).catch(error=>{
      db.prepare("UPDATE finance_workbook_imports SET preview_json=? WHERE id=? AND status='upload' AND step=?")
        .run(JSON.stringify({blocking:true,step:importSteps[s.step],message:String(error.message)}),id,s.step);
      throw error;
    }).finally(()=>running.delete(id));
    running.set(id,work);
    return work;
  }
  function confirm(user:any,p:string,v:string,id:string,body:any,context:WriteContext){
    return store.transaction(()=>{
      const {s,live}=session(user,p,v,id);
      if(!s.candidate_sha||body.candidateSha256!==s.candidate_sha||body.fileSha256!==s.file_sha||
        body.mappingVersion!==s.mapping||body.revision!==s.base_revision||s.step!==importSteps.length)
        return invalid('Workbook preview binding changed. Preview the complete file again.',409);
      const command={requestKey:'workbook:'+id,reason:'CASE-001 Excel import '+s.file_sha,importId:id,
        candidateSha256:s.candidate_sha,fileSha256:s.file_sha,mappingVersion:s.mapping,revision:s.base_revision};
      if(s.status==='confirmed'){
        const prior=JSON.parse(s.result_json!);
        if(!prior.changeSetId){checkResult(live,p,prior);return {...prior,unchanged:true};}
        return bindings.confirm(live,p,v,command,null,context);
      }
      if(s.status!=='ready'||!s.candidate_json)return invalid('Complete the workbook preview first',409);
      bindings.writable(p,v,s.base_revision);
      stage.bytes(s);
      const candidate=unpackCandidate(s.candidate_json);
      if(financeDigest(candidate)!==s.candidate_sha)return invalid('Stored workbook candidate checksum mismatch',409);
      const result=bindings.confirm(live,p,v,command,candidate,context);
      db.prepare("UPDATE finance_workbook_imports SET status='confirmed',confirmed_revision=?,candidate_json=NULL,preview_json=NULL,result_json=? WHERE id=?")
        .run(result.revision,JSON.stringify(result),id);
      db.prepare('DELETE FROM finance_workbook_chunks WHERE session_id=?').run(id);
      return result;
    });
  }
  return {start,get,upload,advance,confirm,cancel};
}
