import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,rmSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {httpFixture} from './http-fixture.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {financeDigest} from '../lib/finance-canonical.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {expireWorkbookStages} from '../lib/finance-workbook-stage.ts';
import {unzipSync,zipSync,strToU8,strFromU8} from 'fflate';

const workbook=process.env.FINANCE_CASE001_WORKBOOK??join('outputs','01a1eefc-a6f4-7342-bcb0-e570e590e332','财务模块验证模板_001_后排安全带.xlsx');
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const command=()=>({reason:'Workbook acceptance',requestKey:randomUUID()});
async function fixture(){
  const http=await httpFixture();
  const project=(await http.call('projects',{title:'Workbook import acceptance'},http.cookie)).data.id;
  const other=(await http.call('projects',{title:'Separate project'},http.cookie)).data.id;
  const base='projects/'+project+'/finance';
  const draft=(await http.call(base+'/shared-draft',{...command(),template:'blank-cny'},http.cookie)).data.id;
  const store=openStore(http.directory),admin=store.get('users','admin'),access=policy(store);
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'workbook-acceptance'};
  const password=randomUUID();
  const editor=accountService(store).create(admin,{id:'import-editor',password,role:'editor'},context)!;
  const reader=accountService(store).create(admin,{id:'import-reader',password,role:'viewer'},context)!;
  access.setMember(admin,project,editor.id,'finance-controller',context);
  access.setMember(admin,other,editor.id,'finance-controller',context);
  access.setMember(admin,project,reader.id,'finance-reader',context);
  const limited=access.saveGroup(admin,undefined,{name:'Workbook without BOM permission',capabilities:['financeRead','financePreview','financeVersionEdit']},context);
  const editorCookie=(await http.call('login',{id:'import-editor',password})).cookie,readerCookie=(await http.call('login',{id:'import-reader',password})).cookie;
  const version=base+'/versions/'+draft,path=version+'/workbook-imports';
  const call=(suffix:string,body?:any,cookie=editorCookie,method?:string)=>http.call(path+suffix,body,cookie,method);
  const ok=async(suffix:string,body?:any)=>{
    const r=await call(suffix,body);assert.equal(r.status,200,JSON.stringify(r.data).slice(0,350));return r.data;
  };
  const state=()=>store.db.prepare(`SELECT revision,status,
    (SELECT count(*) FROM finance_changes WHERE version_id=?) changes,
    (SELECT count(*) FROM finance_receipts WHERE project_id=?) receipts,
    (SELECT count(*) FROM audit_events WHERE resource='finance' AND resource_id=?) audits,
    (SELECT count(*) FROM finance_versions WHERE project_id=? AND status='frozen') approved
    FROM finance_versions WHERE id=?`).get(draft,project,draft,project,draft)!;
  const start=(bytes:Buffer)=>ok('',{revision:state().revision,fileSha256:sha(bytes),fileSize:bytes.length});
  const chunk=(data:Buffer,ordinal:number)=>({ordinal,sha256:sha(data),bytes:data.toString('base64')});
  async function upload(bytes:Buffer){
    let s=await start(bytes);
    for(let i=0;i<s.chunkCount;i++)s=await ok('/'+s.id+'/batch',chunk(bytes.subarray(i*s.chunkSize,(i+1)*s.chunkSize),i));
    return s;
  }
  async function ready(bytes:Buffer){
    let s=await upload(bytes);
    while(s.status==='upload')s=await ok('/'+s.id+'/advance',{step:s.step});
    assert.equal(s.status,'ready');return s;
  }
  const binding=(s:any)=>({revision:s.revision,fileSha256:s.fileSha256,candidateSha256:s.candidateSha256,mappingVersion:s.mappingVersion});
  const snapshot=async()=>financeDigest((await http.call(version,undefined,readerCookie)).data.snapshot);
  return {http,project,other,base,version,draft,call,ok,state,start,chunk,upload,ready,binding,snapshot,store,readerCookie,
    limit:(yes:boolean)=>access.setMember(admin,project,editor.id,yes?limited.id:'finance-controller',context),
    close:async()=>{
      store.db.close();await http.stop();
      const folder=resolve(http.directory);
      assert.equal(dirname(folder),resolve(tmpdir()));assert.ok(basename(folder).startsWith('station-http-test-'));
      rmSync(folder,{recursive:true,force:true,maxRetries:4,retryDelay:100});
    },editorCookie};
}
test('workbook upload retries, actor/project isolation, cancellation and expiry leave the shared draft unchanged',async()=>{
  const f=await fixture();
  try{
    const before=f.state(),original=await f.snapshot(),data=Buffer.alloc(300000,42),s=await f.start(data);
    const first=data.subarray(0,s.chunkSize),endpoint='/'+s.id+'/batch',body=f.chunk(first,0);
    assert.equal((await f.start(data)).id,s.id);
    assert.equal((await f.call('',{revision:0,fileSha256:s.fileSha256,fileSize:data.length},f.readerCookie)).status,403);
    assert.equal((await f.call('/'+s.id,undefined,f.http.cookie)).status,404);
    assert.equal((await f.http.call('projects/'+f.other+'/finance/versions/'+f.draft+'/workbook-imports/'+s.id,undefined,f.editorCookie)).status,404);
    await f.ok(endpoint,body);assert.equal((await f.ok(endpoint,body)).received.length,1);
    assert.equal((await f.call(endpoint,f.chunk(Buffer.alloc(first.length,1),0))).status,409);
    assert.equal((await f.call('/'+s.id+'/advance',{step:0})).status,409);
    assert.equal((await f.call('/'+s.id+'/confirm',f.binding(s))).status,409);
    assert.equal((await f.call('/'+s.id,{},undefined,'DELETE')).status,200);
    assert.equal((await f.call('/'+s.id)).status,404);
    const second=await f.start(data);
    f.store.db.prepare('UPDATE finance_workbook_imports SET expires_at=0 WHERE id=?').run(second.id);
    assert.equal((await f.call('/'+second.id)).status,410);
    expireWorkbookStages(f.store.db);
    assert.equal(f.store.db.prepare('SELECT count(*) n FROM finance_workbook_chunks').get()!.n,0);
    assert.deepEqual(f.state(),before);assert.equal(await f.snapshot(),original);
  }finally{await f.close();}
});
test('CASE-001 real worksheet error points to the blocking cell and creates zero revisions',{skip:!existsSync(workbook)},async()=>{
  const f=await fixture();
  try{
    const parts=unzipSync(readFileSync(workbook));
    const sheet=Object.keys(parts).find(p=>p.startsWith('xl/worksheets/sheet')&&/r="C162"[^>]*>[\s\S]{0,100}?<v>0.16250000000000001<\/v>/.test(strFromU8(parts[p])))!;
    assert.ok(sheet);
    parts[sheet]=strToU8(strFromU8(parts[sheet]).replace(/(<c\b[^>]*\br="C162"[^>]*>)[\s\S]*?<\/c>/,'<c r="C162" t="e"><v>#REF!</v></c>'));
    const before=f.state(),s=await f.upload(Buffer.from(zipSync(parts)));
    const r=await f.call('/'+s.id+'/advance',{step:0});
    assert.equal(r.status,400);assert.match(r.data.error,/Exec Sum !C162/);
    assert.deepEqual(f.state(),before);
  }finally{await f.close();}
});
test('CASE-001 atomic confirmation rechecks permissions, detects faults, replays a lost response and releases staging',{skip:!existsSync(workbook)},async()=>{
  const f=await fixture();
  try{
    const before=f.state(),original=await f.snapshot(),data=readFileSync(workbook),s=await f.ready(data),url='/'+s.id+'/confirm',body=f.binding(s);
    assert.deepEqual(f.state(),before);assert.equal(await f.snapshot(),original);
    assert.equal(s.preview.products.length,4);assert.equal(s.preview.markets.length,8);assert.equal(s.preview.periods.length,11);
    assert.equal(s.preview.metrics.find((m:any)=>m.metric==='revenue').after,'151178461.60');
    assert.equal((await f.call(url,{...body,fileSha256:'a'.repeat(64)})).status,409);
    assert.equal((await f.call(url,body,f.readerCookie)).status,403);
    f.limit(true);assert.equal((await f.call(url,body)).status,403);f.limit(false);
    f.store.db.exec("CREATE TRIGGER fail_workbook_receipt BEFORE INSERT ON finance_receipts BEGIN SELECT RAISE(ABORT,'injected workbook receipt failure'); END;");
    assert.ok((await f.call(url,body)).status>=400);
    f.store.db.exec('DROP TRIGGER fail_workbook_receipt');
    assert.deepEqual(f.state(),before);assert.equal(await f.snapshot(),original);
    assert.equal((await f.ok('/'+s.id)).status,'ready');
    const [one,two]=await Promise.all([f.ok(url,body),f.ok(url,body)]);
    assert.deepEqual(one,two);assert.deepEqual(await f.ok(url,body),one);
    assert.deepEqual({...f.state()},{...before,revision:1,changes:Number(before.changes)+1,receipts:Number(before.receipts)+1,audits:Number(before.audits)+1});
    assert.equal((await f.start(data)).result.changeSetId,one.changeSetId);
    const secondActor=await f.call('',{revision:1,fileSha256:s.fileSha256,fileSize:data.length},f.http.cookie);
    assert.equal(secondActor.status,200);assert.equal(secondActor.data.result.unchanged,true);
    assert.equal(secondActor.data.result.originalChangeSetId,one.changeSetId);
    assert.notEqual(secondActor.data.id,s.id);
    assert.equal(f.store.db.prepare('SELECT candidate_json FROM finance_workbook_imports WHERE id=?').get(s.id)!.candidate_json,null);
    assert.equal(f.store.db.prepare('SELECT count(*) n FROM finance_workbook_chunks').get()!.n,0);
    verifyFinanceEvidence(f.store.db);
    f.limit(true);assert.equal((await f.call(url,body)).status,403);
  }finally{await f.close();}
});
test('a prepared workbook cannot overwrite another editor, an approved Case, or its successor',{skip:!existsSync(workbook)},async()=>{
  const f=await fixture();
  try{
    const s=await f.ready(readFileSync(workbook)),url='/'+s.id+'/confirm',binding=f.binding(s);
    const draft=(await f.http.call(f.version,undefined,f.http.cookie)).data;
    const saved=await f.http.call(f.version,{...command(),revision:0,snapshot:{...draft.snapshot,name:'Edited by colleague'}},f.http.cookie,'PUT');
    assert.equal(saved.status,200);assert.equal((await f.call(url,binding)).status,409);
    const afterEdit=await f.snapshot();assert.equal((await f.http.call(f.version,undefined,f.http.cookie)).data.snapshot.name,'Edited by colleague');
    const frozen=await f.http.call(f.version+'/freeze',{...command(),revision:1,stateRevision:draft.stateRevision},f.http.cookie);
    assert.equal(frozen.status,200);assert.equal((await f.call(url,binding)).status,409);
    const successor=await f.http.call(f.base+'/shared-draft',command(),f.http.cookie);
    assert.equal(successor.status,201);assert.equal(successor.data.parentId,f.draft);
    assert.equal((await f.call(url,binding)).status,409);assert.equal(await f.snapshot(),afterEdit);
    assert.equal(f.store.db.prepare("SELECT count(*) n FROM finance_changes WHERE operation='save_workbook'").get()!.n,0);
  }finally{await f.close();}
});
test('a corrupted staged batch fails verification and a replaced draft cannot consume the repaired preview',{skip:!existsSync(workbook)},async()=>{
  const f=await fixture();
  try{
    let s=await f.upload(readFileSync(workbook));
    s=await f.ok('/'+s.id+'/advance',{step:0});
    f.store.db.prepare('UPDATE finance_workbook_imports SET candidate_sha=? WHERE id=?').run('0'.repeat(64),s.id);
    assert.equal((await f.call('/'+s.id+'/advance',{step:1})).status,409);
    f.store.db.prepare('UPDATE finance_workbook_imports SET candidate_sha=? WHERE id=?').run(s.candidateSha256,s.id);
    while(s.status==='upload')s=await f.ok('/'+s.id+'/advance',{step:s.step});
    const draft=(await f.http.call(f.version,undefined,f.http.cookie)).data;
    const replaced=await f.http.call(f.base+'/shared-draft/replace',{...command(),versionId:f.draft,revision:0,stateRevision:draft.stateRevision,template:'blank-cny'},f.http.cookie);
    assert.equal(replaced.status,201);
    assert.equal((await f.call('/'+s.id+'/confirm',f.binding(s))).status,409);
    assert.equal((await f.http.call(f.base+'/versions/'+replaced.data.id,undefined,f.http.cookie)).data.revision,0);
    assert.equal(f.store.db.prepare("SELECT count(*) n FROM finance_changes WHERE operation='save_workbook'").get()!.n,0);
  }finally{await f.close();}
});
