import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {httpFixture} from './http-fixture.ts';
import {sampleFinance} from './fixtures/finance-p04.ts';
import {laborScenario} from './fixtures/finance-p06.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {audit} from '../lib/audit.ts';
import {canonicalFinance,financeDigest,financeService,readFinanceSnapshot} from '../lib/finance.ts';
import {financeHistory} from '../lib/finance-history.ts';
import {workbookStageTables} from '../lib/finance-workbook-stage.ts';
import {financeTables} from '../lib/finance-schema.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {applyMigrations,migrations} from '../lib/migrations.ts';
import {backupSnapshot,inspectData,restoreSnapshot} from '../lib/snapshots.ts';

const command=(reason:string)=>({requestKey:randomUUID(),reason});
const context=(actor:any)=>({actorId:actor.uid,actorUid:actor.uid,actorName:actor.name,requestId:'finance-shared-draft-test'});
const conflict=(error:any)=>error.status===409;

test('replace only the reviewed shared draft, atomically clone the chosen Case, and preserve revision history',async()=>{
  const fixture=await httpFixture();
  try{
    const makeProject=async(title:string)=>'projects/'+(await fixture.call('projects',{title},fixture.cookie)).data.id+'/finance';
    const path=await makeProject('Replace finance draft'),other=await makeProject('Independent finance draft');
    const post=(route:string,body:unknown)=>fixture.call(route,body,fixture.cookie);
    const get=async(route:string)=>(await fixture.call(route,undefined,fixture.cookie)).data;
    const scenario=sampleFinance(),original=await post(path+'/shared-draft',{...command('First Case'),snapshot:scenario});
    const first=original.data.id;
    await post(path+'/versions/'+first+'/freeze',{...command('Approve first Case'),revision:0,stateRevision:0});
    const second=(await post(path+'/shared-draft',command('Next Case'))).data.id;
    const amended=(await get(path+'/versions/'+second)).snapshot;
    amended.inputs[0].value.coefficient='75';
    assert.equal((await fixture.call(path+'/versions/'+second,{...command('Change second Case'),snapshot:amended,revision:0},fixture.cookie,'PUT')).status,200);
    assert.equal((await post(path+'/versions/'+second+'/freeze',{...command('Approve second Case'),revision:1,stateRevision:1})).status,200);
    const old=(await post(path+'/shared-draft',command('Start third Case'))).data.id;
    const foreign=(await post(other+'/shared-draft',{...command('Other project'),snapshot:scenario})).data.id;
    const replace=path+'/shared-draft/replace',body={...command('Restart from earlier Case'),versionId:old,revision:0,stateRevision:2,parentId:first,parentRevision:1};
    for(const [bad,code] of [[{revision:1},409],[{stateRevision:1},409],[{parentRevision:0},409],[{parentId:old},409],[{parentId:foreign},404],
      [{versionId:first},409],[{parentId:undefined,parentRevision:undefined,template:'blank-cny'},409]] as const)
      assert.equal((await post(replace,{...body,...bad})).status,code);
    const store=openStore(fixture.directory);
    try{
      store.db.exec("CREATE TRIGGER reject_replacement BEFORE INSERT ON finance_versions BEGIN SELECT RAISE(ABORT,'Injected failure after discard'); END");
      assert.ok((await post(replace,body)).status>=400);
      assert.equal((await get(path)).sharedDraft.version.id,old);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM finance_changes WHERE operation='discard_shared_draft'").get()!.n,0);
      store.db.exec('DROP TRIGGER reject_replacement');
      const challenger={...body,requestKey:randomUUID()};
      const results=await Promise.all([post(replace,body),post(replace,challenger)]);
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      const winner=results.findIndex(r=>r.status===201),created=results[winner].data;
      assert.deepEqual((await post(replace,[body,challenger][winner])).data,created);
      const state=await get(path),v=await get(path+'/versions/'+created.id);
      assert.equal(state.sharedDraft.version.id,v.id);assert.equal(state.currentVersionId,v.id);assert.equal(state.approvedBaselineId,second);
      assert.equal(v.parentId,first);assert.equal(v.revision,0);assert.deepEqual(v.snapshot.inputs,scenario.inputs);
      assert.equal(state.versions.filter((row:any)=>row.draftAccess==='shared').length,1);
      assert(!state.versions.some((row:any)=>row.id===old));
      assert.equal((await fixture.call(path+'/versions/'+old,undefined,fixture.cookie)).status,404);
      assert.equal((await fixture.call(path+'/versions/'+old,{...command('Old editor saves'),snapshot:amended,revision:0},fixture.cookie,'PUT')).status,404);
      assert.equal((await get(path+'/versions/'+second)).snapshot.inputs[0].value.coefficient,'75');
      const edit={...v.snapshot,inputs:structuredClone(v.snapshot.inputs)};edit.inputs[0].value.coefficient='42';
      assert.equal((await fixture.call(path+'/versions/'+v.id,{...command('Save replacement'),snapshot:edit,revision:0},fixture.cookie,'PUT')).data.revision,1);
      verifyFinanceEvidence(store.db);
      assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    }finally{store.db.close();}
    const blank=await post(other+'/shared-draft/replace',{...command('Restart first draft'),versionId:foreign,revision:0,stateRevision:0,template:'blank-cny'});
    assert.equal(blank.status,201);assert.equal(blank.data.parentId,null);
    assert.deepEqual((await get(other+'/versions/'+blank.data.id)).snapshot.inputs,[]);
  }finally{await fixture.stop();}
});

test('blank CNY initialization is explicit, retryable, and shared by every finance module',async()=>{
  const fixture=await httpFixture();
  try{
    const project=(await fixture.call('projects',{title:'Blank project finance'},fixture.cookie)).data;
    const path='projects/'+project.id+'/finance',open=(body:unknown)=>fixture.call(path+'/shared-draft',body,fixture.cookie);
    assert.equal((await open(command('Open without a starting snapshot'))).status,409);
    assert.equal((await open({...command('Unknown template'),template:'unknown'})).status,400);
    const start={...command('Start blank project finance'),template:'blank-cny'};
    const results=await Promise.all([open(start),open({...start,requestKey:randomUUID()})]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);
    const id=results[0].data.id;
    assert.equal(results[1].data.id,id);assert.deepEqual((await open(start)).data,results[0].data);
    const version=(await fixture.call(path+'/versions/'+id,undefined,fixture.cookie)).data;
    assert.equal(version.revision,0);assert.equal(version.snapshot.currency,'CNY');
    assert.equal(version.snapshot.periods[0].metadata.ordinal,0);
    for(const key of ['inputs','events','products','markets','lines','sources'])assert.deepEqual(version.snapshot[key],[]);
    for(const module of ['','commercial','bom','operations','factory-costs','engineering','prototypes','validation','investment','returns','budget']){
      const response=await fixture.call(path+'/workspace?shape=screen&version='+id+'&module='+module,undefined,fixture.cookie);
      assert.equal(response.status,200,module);assert.equal(response.data.sharedDraft.version.id,id);
    }
    assert.equal((await fixture.call(path+'/versions/'+id+'/freeze',{...command('Approve blank version'),revision:0,stateRevision:0},fixture.cookie)).status,200);
    assert.equal((await open({...start,requestKey:randomUUID()})).status,409);
    const next=await open(command('Create from approved version'));
    assert.equal(next.data.parentId,id);assert.notEqual(next.data.id,id);
  }finally{await fixture.stop();}
});

test('D1–D3: concurrent open, scoped edits, stale approval, frozen Case and a new shared draft',async()=>{
  const fixture=await httpFixture();
  try{
    const name=await fixture.call('projects',{title:'Shared draft collaboration'},fixture.cookie);
    const p=name.data.id as string,path='projects/'+p+'/finance';
    const other='projects/'+(await fixture.call('projects',{title:'Independent draft'},fixture.cookie)).data.id+'/finance';
    const store=openStore(fixture.directory);
    try{
      const admin=store.get('users','admin'),auth=policy(store),write=context(admin);
      const owner=auth.saveGroup(admin,undefined,{name:'Version steward',capabilities:['financeRead','financeVersionEdit']},write);
      const approver=auth.saveGroup(admin,undefined,{name:'Case approver',capabilities:['financeRead','financeApprove']},write);
      for(const [id,role,group] of [
        ['draft-steward','editor',owner.id],['draft-approver','editor',approver.id],
        ['draft-sales','editor','finance-commercial'],['draft-operations','editor','finance-operations'],
        ['draft-reader','viewer','finance-reader']
      ] as const){
        const account=accountService(store).create(admin,{id,role,password:'Synthetic-draft-B-acceptance'},write)!;
        auth.setMember(admin,p,account.id,group,write);
      }
    }finally{store.db.close();}
    const login=async(id:string)=>{
      const response=await fixture.call('login',{id,password:'Synthetic-draft-B-acceptance'});
      assert.equal(response.status,200);
      return response.cookie;
    };
    const [steward,approver,sales,operations,reader]=await Promise.all(
      ['draft-steward','draft-approver','draft-sales','draft-operations','draft-reader'].map(login));
    const post=(relative:string,body:unknown,cookie=fixture.cookie)=>fixture.call(path+relative,body,cookie);
    const get=(relative='',cookie=fixture.cookie)=>fixture.call(path+relative,undefined,cookie);
    for(const actor of [sales,reader])assert.equal((await post('/shared-draft',{...command('Initialize without version rights'),template:'blank-cny'},actor)).status,403);
    const seed=await post('/shared-draft',{...command('Initialize finance'),snapshot:laborScenario()});
    assert.equal(seed.status,201);
    assert.equal(seed.data.parentId,null);
    assert.equal((await post('/shared-draft',{...command('Alternate input'),snapshot:laborScenario()})).status,409);
    assert.equal((await post('/versions',{...command('Duplicate initial snapshot'),snapshot:laborScenario()})).status,409);
    const original=seed.data.id, originalPath='/versions/'+original;
    for(const actor of [sales,reader])assert.equal((await post('/shared-draft/replace',{...command('Replacement requires version rights'),
      versionId:original,revision:0,stateRevision:0,template:'blank-cny'},actor)).status,403);
    assert.equal((await post(originalPath+'/freeze',{...command('Approve initial Case'),revision:0,stateRevision:0},approver)).status,200);
    const old=(await post('/shared-draft',command('Second Case'))).data.id;
    assert.equal((await post('/versions/'+old+'/freeze',{...command('Approve second Case'),revision:0,stateRevision:1},approver)).status,200);
    assert.equal((await post('/shared-draft',command('Sales cannot open first'),sales)).status,403);

    const stewardRequest=command('Open draft from latest Case');
    const opened=await Promise.all([post('/shared-draft',stewardRequest,steward),post('/shared-draft',command('Open concurrently'))]);
    assert.deepEqual(opened.map(item=>item.status).sort(),[200,201]);
    assert.equal(opened[0].data.id,opened[1].data.id);
    const id=opened[0].data.id,version='/versions/'+id;
    assert.equal(opened[0].data.parentId,old);
    assert.equal(opened[1].data.parentId,old);
    assert.deepEqual((await post('/shared-draft',stewardRequest,steward)).data,opened[0].data);
    const independent=await fixture.call(other+'/shared-draft',{...command('Initialize independently'),snapshot:sampleFinance()},fixture.cookie);
    assert.equal(independent.status,201);assert.notEqual(independent.data.id,id);
    assert.equal((await fixture.call(other+'/shared-draft',undefined,sales)).status,404);
    assert.equal((await post('/versions',{...command('Old clone command'),parentId:original,parentRevision:1})).status,409);
    assert.equal((await post('/shared-draft',command('Reader tries to open'),reader)).status,403);
    assert.equal((await post('/shared-draft',command('Join existing'),sales)).data.id,id);
    const view=(await get('/shared-draft',reader)).data;
    assert.equal(view.version.id,id);assert.equal(view.parent.id,old);assert.equal(view.canCreate,false);
    const approvalReview=(await get(version,approver)).data;
    assert.equal(approvalReview.revision,0);

    const writer=(snapshot:unknown,revision:number,cookie:string)=>fixture.call(path+version,
      {...command('Save scoped changes'),snapshot,revision},cookie,'PUT');
    const salesChange=structuredClone(approvalReview.snapshot);
    salesChange.inputs.find((row:any)=>row.key==='unit_sales-1').value.coefficient='24';
    assert.equal((await writer(salesChange,0,steward)).status,403);
    assert.equal((await writer(salesChange,0,operations)).status,403);
    assert.equal((await writer(salesChange,0,sales)).data.revision,1);
    const opsChange=structuredClone(salesChange);
    opsChange.inputs.find((row:any)=>row.key==='cycle_time').value.coefficient='31';
    assert.equal((await writer(opsChange,1,operations)).data.revision,2);
    assert.equal((await writer(salesChange,1,sales)).status,409);
    assert.equal((await post(version+'/freeze',{...command('Unauthorized approval'),revision:2,stateRevision:2},sales)).status,403);

    const stale=await post(version+'/freeze',{...command('Approve stale revision'),revision:0,stateRevision:2},approver);
    assert.equal(stale.status,409);
    assert.equal(stale.data.review.version.revision,2);
    assert.deepEqual(stale.data.review.fields.map((row:any)=>row.key).sort(),['cycle_time','unit_sales-1']);
    assert.deepEqual(stale.data.review.changes.map((item:any)=>item.revision),[2,1]);
    assert.deepEqual((await get(version+'/approval-review?revision=0',approver)).data,stale.data.review);
    assert.equal((await get(version+'/approval-review?revision=0',sales)).status,403);
    const approve={...command('Approve reviewed revision'),revision:2,stateRevision:stale.data.review.state.stateRevision};
    const approved=await post(version+'/freeze',approve,approver);
    assert.equal(approved.status,200);assert.equal(approved.data.id,id);
    assert.equal(approved.data.status,'frozen');assert.equal(approved.data.approvedBaselineId,id);
    assert.equal(approved.data.revision,3);
    assert.deepEqual((await post(version+'/freeze',approve,approver)).data,approved.data);
    const frozen=(await get(version,reader)).data;
    assert.deepEqual(frozen.snapshot,opsChange);
    assert.equal((await writer(opsChange,3,sales)).status,409);
    assert.equal((await get('/shared-draft',reader)).data.version,null);
    assert.equal((await get(originalPath,reader)).data.status,'frozen');
    assert.equal((await get('/workspace?module=compare&from='+original+'&to='+id,reader)).data.comparisonReport.after.id,id);

    const followUp=(await post('/shared-draft',command('Open the next draft'),steward)).data;
    assert.equal(followUp.parentId,id);assert.notEqual(followUp.id,id);
    const newest='/versions/'+followUp.id;
    const raceSnapshot=(await get(newest)).data.snapshot;
    raceSnapshot.inputs.find((row:any)=>row.key==='unit_sales-1').value.coefficient='26';
    const [saveRace,freezeRace]=await Promise.all([
      fixture.call(path+newest,{...command('Race save'),revision:0,snapshot:raceSnapshot},sales,'PUT'),
      post(newest+'/freeze',{...command('Race approve'),revision:0,stateRevision:3},approver)
    ]);
    assert.deepEqual([saveRace.status,freezeRace.status].sort(),[200,409]);
    assert.equal((await get(newest)).data.revision,1);
    assert.equal((await get(newest)).data.status,freezeRace.status===200?'frozen':'draft');
    assert.equal((await get(version+'/changes')).data.changes.filter((item:any)=>item.operation==='freeze').length,1);
  }finally{await fixture.stop();}
});

test('D4: a v11 copy preserves both legacy drafts and requires a deliberate selection',()=>{
  const directory=mkdtempSync(join(tmpdir(),'finance-draft-upgrade-'));
  const source=join(directory,'seed'),legacy=join(directory,'v11'),upgraded=join(directory,'v12');
  const oldPassword=process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD='Synthetic-draft-B-migration';
  let store:ReturnType<typeof openStore>;
  try{store=openStore(source);}
  finally{if(oldPassword===undefined)delete process.env.ADMIN_PASSWORD;else process.env.ADMIN_PASSWORD=oldPassword;}
  const actor=store.get('users','admin'),write=context(actor),finance=financeService(store);
  let original:string,second:string,base:string;
  try{
    for(const id of ['none','one','legacy'])store.put('projects',{id,title:id});
    finance.create(actor,'one',{...command('Single legacy draft'),snapshot:sampleFinance()},write);
    base=finance.create(actor,'legacy',{...command('Existing formal Case'),snapshot:sampleFinance()},write).id;
    finance.freeze(actor,'legacy',base,{...command('Approve existing Case'),revision:0,stateRevision:0},write);
    original=finance.create(actor,'legacy',{...command('Original legacy draft'),parentId:base,parentRevision:1},write).id;
    finance.activate(actor,'legacy',original,{...command('Existing current selection'),revision:0,stateRevision:1},write);
  }finally{store.db.close();}

  // Reconstitute the v11 storage shape in a private copy, then add a second valid v11 draft and its evidence.
  backupSnapshot(source,join(directory,'seed-backup'),'synthetic-draft-seed');
  restoreSnapshot(join(directory,'seed-backup'),legacy);
  const file=join(legacy,'project-station.sqlite'),old=new DatabaseSync(file);
  try{
    old.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    for(const table of [...workbookStageTables].reverse())old.exec('DROP TABLE '+table);
    const guard=String(old.prepare("SELECT sql FROM sqlite_schema WHERE name='finance_changes_update_immutable'").get()!.sql);
    old.exec('DROP INDEX finance_history_checkpoints; DROP TRIGGER finance_changes_update_immutable');
    for(const v of old.prepare('SELECT project_id,id FROM finance_versions').all()){
      const entries=Array.from(financeHistory(old,String(v.project_id),String(v.id)));
      for(const {row,payload} of entries)old.prepare('UPDATE finance_changes SET payload_json=? WHERE id=?').run(canonicalFinance(payload),row.id);
    }
    old.exec(guard);
    old.exec('DROP VIEW finance_external_position_v1; DROP VIEW finance_external_header_v1; DROP VIEW finance_external_material_v1');
    old.exec('DROP TRIGGER bom_usage_anchor');
    old.exec('DROP TRIGGER finance_bom_fingerprint_guard');
    old.exec('DROP TRIGGER bom_projected_price_INSERT; DROP TRIGGER bom_projected_price_UPDATE');
    for(const table of financeTables.filter(t=>t.startsWith('finance_bom_')).reverse())old.exec('DROP TABLE '+table);
    old.exec('ALTER TABLE finance_versions DROP COLUMN bom_assembly_version; ALTER TABLE finance_versions DROP COLUMN bom_fingerprint');
    for(const row of old.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND
      (name GLOB 'finance_*_readonly' OR name GLOB 'finance_draft_access_*' OR name GLOB 'finance_readonly_draft_*')`).all()){
      old.exec('DROP TRIGGER '+row.name);
    }
    old.exec('DROP TRIGGER finance_draft_discard_guard; ALTER TABLE finance_versions DROP COLUMN discarded_at; DROP INDEX finance_one_shared_draft; ALTER TABLE finance_versions DROP COLUMN draft_access; DELETE FROM schema_migrations WHERE version>=12;');
    second=randomUUID();
    const copy=(table:string,row:Record<string,any>)=>{
      const columns=Object.keys(row);
      old.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(row));
    };
    const row=old.prepare('SELECT * FROM finance_versions WHERE id=?').get(original)!;
    copy('finance_versions',{...row,id:second,name:'Second legacy draft'});
    for(const table of ['finance_products','finance_markets','finance_lines','finance_periods','finance_sources','finance_inputs','finance_events']){
      for(const part of old.prepare('SELECT * FROM '+table+' WHERE project_id=? AND version_id=?').all('legacy',original)){
        copy(table,{...part,version_id:second,...(table==='finance_inputs'?{coefficient:'67'}:{})});
      }
    }
    const snapshot=readFinanceSnapshot(old,'legacy',second),after={snapshot,status:'draft'},changeSetId=randomUUID();
    const hash=financeDigest(after),now=new Date().toISOString(),request=command('Historical second save');
    copy('finance_changes',{id:changeSetId,project_id:'legacy',version_id:second,operation:'create',
      revision_before:null,revision_after:0,actor_uid:actor.uid,reason:request.reason,occurred_at:now,before_sha256:null,
      after_sha256:hash,payload_json:JSON.stringify({before:null,after})});
    copy('finance_receipts',{project_id:'legacy',actor_uid:actor.uid,request_key:request.requestKey,operation:'create',
      request_sha256:financeDigest({operation:'create',body:request}),result_json:JSON.stringify({id:second,revision:0,changeSetId,snapshotSha256:hash}),created_at:now});
    audit(old,write,'finance',second,null,{projectId:'legacy',id:second,revision:0,changeSetId,snapshotSha256:hash});
    old.exec('COMMIT');
  }finally{old.close();}

  const inventory=(path:string)=>JSON.parse(execFileSync(process.execPath,
    ['--experimental-strip-types','scripts/inspect-finance-drafts.ts',path],{encoding:'utf8'}));
  const before=inventory(file);
  assert.deepEqual(before.counts,{zero:1,one:1,multiple:1});
  assert.deepEqual(before.projects.find((item:any)=>item.projectId==='legacy').drafts.map((row:any)=>row.parentId),[base,base]);
  const legacyBackup=join(directory,'v11-backup'),expected=inspectData(legacy);
  backupSnapshot(legacy,legacyBackup,'synthetic-v11');restoreSnapshot(legacyBackup,upgraded);
  const upgradedFile=join(upgraded,'project-station.sqlite'),retry=new DatabaseSync(upgradedFile);
  try{
    const last=migrations.find(step=>step.version===12)!;
    assert.throws(()=>applyMigrations(retry,[...migrations.filter(step=>step.version<12),{...last,up(db){
      last.up(db);throw Error('Synthetic migration fault');
    }}]),/Synthetic migration fault/);
    assert.equal(retry.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v,11);
    assert.equal(retry.prepare("SELECT name FROM pragma_table_info('finance_versions') WHERE name='draft_access'").get(),undefined);
  }finally{retry.close();}
  assert.deepEqual(inspectData(upgraded),expected);

  const migrated=openStore(upgraded),service=financeService(migrated);
  const after=inventory(upgradedFile);
  try{
    assert.deepEqual(after.counts,before.counts);
    const legacyDb=new DatabaseSync(file,{readOnly:true});
    try{
      for(const v of legacyDb.prepare('SELECT project_id,id FROM finance_versions').all()){
        const logicalRows=(db:DatabaseSync)=>Array.from(financeHistory(db,String(v.project_id),String(v.id)),
          ({row,payload})=>({...row,payload_json:canonicalFinance(payload)}));
        assert.deepEqual(logicalRows(migrated.db),logicalRows(legacyDb));
      }
    }finally{legacyDb.close();}
    for(const table of [...financeTables,'audit_events'].filter(table=>table!=='finance_versions'&&table!=='finance_changes')){
      if(table.startsWith('finance_bom_')||workbookStageTables.includes(table)){assert.equal(inspectData(upgraded).tables[table].count,0);continue;}
      assert.deepEqual(inspectData(upgraded).tables[table],expected.tables[table]);
    }
    assert.equal(service.project(actor,'legacy').currentVersionId,original);
    assert.equal(service.project(actor,'legacy').approvedBaselineId,base);
    assert.ok(service.project(actor,'one').sharedDraft.version);
    assert.equal(service.project(actor,'none').sharedDraft.version,null);
    const candidates=service.project(actor,'legacy').sharedDraft;
    assert.equal(candidates.version,null);
    assert.deepEqual(new Set(candidates.candidates.map(row=>row.id)),new Set([original,second]));
    const originalSnapshot=service.get(actor,'legacy',original).snapshot;
    const secondSnapshot=service.get(actor,'legacy',second).snapshot;
    assert.equal(secondSnapshot.inputs[0].value.coefficient,'67');
    assert.throws(()=>service.openSharedDraft(actor,'legacy',command('No automatic choice'),write),conflict);
    assert.throws(()=>service.freeze(actor,'legacy',second,{...command('No approval while unresolved'),revision:0,stateRevision:2},write),conflict);
    assert.throws(()=>service.save(actor,'legacy',original,{...command('Reject old draft save'),snapshot:originalSnapshot,revision:0},write),conflict);
    assert.throws(()=>service.previewFx(actor,'legacy',original,{...command('Reject FX preview on a legacy draft'),revision:0,fxSettings:{}}),conflict);
    assert.throws(()=>service.importBaseline(actor,'legacy',second,{...command('Reject historical import target'),revision:0,stateRevision:2},write),conflict);
    assert.throws(()=>migrated.db.prepare('UPDATE finance_inputs SET coefficient=? WHERE version_id=?').run('99',second),/Read-only finance draft/);
    assert.throws(()=>migrated.db.prepare("UPDATE finance_versions SET draft_access='shared' WHERE id=?").run(second),/Resolve all legacy finance candidates/);
    const resolution={...command('Select reviewed legacy draft'),versionId:second,revision:0,stateRevision:2};
    const resolved=service.resolveSharedDraft(actor,'legacy',resolution,write);
    assert.deepEqual(service.resolveSharedDraft(actor,'legacy',resolution,write),resolved);
    assert.throws(()=>service.resolveSharedDraft(actor,'legacy',{...resolution,...command('Stale selection'),versionId:original},write),conflict);
    assert.equal(resolved.stateRevision,3);
    assert.equal(service.project(actor,'legacy').currentVersionId,original);
    assert.equal(service.get(actor,'legacy',original).draftAccess,'history');
    assert.deepEqual(service.get(actor,'legacy',original).snapshot,originalSnapshot);
    assert.deepEqual(service.get(actor,'legacy',second).snapshot,secondSnapshot);
    assert.throws(()=>migrated.db.prepare("UPDATE finance_versions SET draft_access='shared' WHERE id=?").run(original),/immutable/);
    assert.throws(()=>migrated.db.prepare('INSERT INTO finance_versions(id,project_id,parent_id,name,status,revision,currency,currency_scale,basis,as_of,dictionary_version,calculation_version,policy_json,created_uid,updated_uid,approved_uid,created_at,updated_at,approved_at,draft_access,discarded_at,bom_fingerprint) SELECT ?,project_id,parent_id,name,status,revision,currency,currency_scale,basis,as_of,dictionary_version,calculation_version,policy_json,created_uid,updated_uid,approved_uid,created_at,updated_at,approved_at,draft_access,NULL,bom_fingerprint FROM finance_versions WHERE id=?')
      .run(randomUUID(),second),/UNIQUE constraint failed/);
    service.freeze(actor,'legacy',second,{...command('Approve selected legacy draft'),revision:0,stateRevision:3},write);
    const next=service.openSharedDraft(actor,'legacy',command('Open after legacy approval'),write);
    assert.equal(next.parentId,second);
    assert.equal(service.get(actor,'legacy',original).draftAccess,'history');
    assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{migrated.db.close();}
  const reopened=openStore(upgraded);
  try{assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version=12').get()!.n,1);}
  finally{reopened.db.close();}
  const migratedBackup=join(directory,'v12-backup'),restored=join(directory,'restored-v12');
  backupSnapshot(upgraded,migratedBackup,'synthetic-v12');restoreSnapshot(migratedBackup,restored);
  assert.deepEqual(inspectData(restored),inspectData(upgraded));
  const evidence=process.env.FINANCE_DRAFT_MIGRATION_EVIDENCE;
  if(evidence)writeFileSync(evidence,JSON.stringify({before,after,migrationRollbackVerified:true,
    pointersPreserved:true,legacySnapshotsPreserved:true,explicitResolutionVerified:true,backupRestored:true},null,2)+'\n');
});
