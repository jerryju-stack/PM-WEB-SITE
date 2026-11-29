import {test} from 'node:test';
import assert from 'node:assert/strict';
import {httpFixture} from './http-fixture.ts';
import {laborScenario,laborChange} from './fixtures/finance-p06.ts';
import {commercialScheduleScenario,fixedValue} from './fixtures/finance-p08.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';

test('Annual commercial schedule uses one revision, restricts authorization and retains old sources',async()=>{
  const f=await httpFixture();
  try {
    const project=(await f.call('projects',{title:'Annual sales HTTP'},f.cookie)).data.id;
    const base='projects/'+project+'/finance';
    const store=openStore(f.directory);
    try {
      const admin=store.get('users','admin'),context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'sales-http'};
      for(const [id,role,group] of [['salesviewer','viewer','finance-reader'],['saleseditor','editor','finance-commercial']]){
        const user=accountService(store).create(admin,{id,role,password:'Synthetic-Sales-HTTP'},context)!;
        policy(store).setMember(admin,project,user.id,group,context);
      }
    } finally {store.db.close();}
    const authenticate=async(id:string)=>(await f.call('login',{id,password:'Synthetic-Sales-HTTP'})).cookie;
    const reader=await authenticate('salesviewer'), editor=await authenticate('saleseditor');
    const created=await f.call(base+'/versions',{requestKey:'sales-draft',reason:'Synthetic draft',snapshot:commercialScheduleScenario()},f.cookie);
    assert.equal(created.status,201);
    const id=created.data.id,path=base+'/versions/'+id;
    const workspace=base+'/workspace?shape=screen&module=commercial&version='+id;
    assert.equal((await f.call(workspace,undefined,reader)).data.commercialEntry,undefined);
    assert.equal((await f.call(workspace,undefined,editor)).data.commercialEntry.rows.length,2);
    const common={collection:'commercial',productKey:'product-a',marketKey:'eu',currency:'CNY'};
    const numbers={configuration:fixedValue(8,1),units_per_vehicle:fixedValue(2)};
    const update={...common,action:'update',periodKey:'year-1',reference:'Customer forecast V2',
      values:{...numbers,vehicles:fixedValue(10000),sales_price:fixedValue(101)}};
    const add={...common,action:'add',periodKey:'year-3',reference:'Customer forecast V3',
      values:{...numbers,vehicles:fixedValue(14000),annual_reduction:fixedValue(2,2)}};
    const body={requestKey:'sales-preview',revision:0,reason:'Preview annual changes',changeSet:[add,update],effectivePeriod:{from:'year-1',to:'year-3'}};
    const previewPath=path+'/preview?view=panel';
    assert.equal((await f.call(previewPath,body,reader)).status,403);
    assert.equal((await f.call(previewPath,{...body,changeSet:[add,{...update,marketKey:'unknown'}]},editor)).status,400);
    const preview=await f.call(previewPath,body,editor);
    assert.equal(preview.status,200,JSON.stringify(preview.data.error));
    assert.equal(preview.data.saveBlocked,false,JSON.stringify(preview.data.errors));
    const markets=preview.data.comparison.products['product-a'].periodic;
    assert.deepEqual(markets.slice(1).map(row=>Number(row.market_revenue_eu.after.value)),[1616000,1900416,2172808.96]);
    assert.equal((await f.call(workspace,undefined,editor)).data.current.details.revision,0);
    const save={...body,requestKey:'sales-save',candidateSha256:preview.data.candidateSha256,previewCalculationVersion:preview.data.calculationVersion};
    const committed=await f.call(path,save,editor,'PUT');
    assert.equal(committed.status,200,JSON.stringify(committed.data.error));assert.equal(committed.data.revision,1);
    assert.equal(committed.data.calculationSha256,preview.data.calculationSha256);
    assert.deepEqual((await f.call(path,save,editor,'PUT')).data,committed.data);
    assert.equal((await f.call(path,{...save,requestKey:'stale'},editor,'PUT')).status,409);
    const reread=(await f.call(workspace,undefined,editor)).data;
    assert.equal(reread.commercialEntry.rows.find(row=>row.period==='year-1').reference,'Customer forecast V2');
    assert.equal(reread.commercialEntry.rows.find(row=>row.period==='year-2').reference,'Customer forecast year-2');
    const freeze=await f.call(path+'/freeze',{requestKey:'sales-freeze',reason:'Freeze sales evidence',revision:1,stateRevision:0},f.cookie);
    assert.equal(freeze.status,200,JSON.stringify(freeze.data.error));
    assert.equal((await f.call(previewPath,{...body,revision:2},editor)).status,409);
    assert.equal((await f.call(workspace,undefined,editor)).data.commercialEntry,undefined);
  } finally {await f.stop();}
});

test('P06 HTTP calculation, preview, compact save, clone and comparison reuse the same authorized service',async()=>{
  const f=await httpFixture();try {
    const p=(await f.call('projects',{title:'Synthetic P06 HTTP'},f.cookie)).data.id,base='projects/'+p+'/finance';
    const created=await f.call(base+'/versions',{requestKey:'create',reason:'Synthetic T2',snapshot:laborScenario()},f.cookie);assert.equal(created.status,201);
    const path=base+'/versions/'+created.data.id;
    assert.equal((await f.call(path+'/calculation')).status,401);
    assert.equal((await f.call(base+'/calculations',undefined,f.cookie)).data.baseline,null);
    const preview=await f.call(path+'/preview',laborChange,f.cookie);assert.equal(preview.status,200);assert.equal(preview.data.clientSequence,1);assert.equal(preview.data.comparison.metrics.npv.delta.displayValue,'-1818.18');
    const save={requestKey:'save',reason:'T2',revision:0,changeSet:laborChange.changeSet,effectivePeriod:laborChange.effectivePeriod,candidateSha256:preview.data.candidateSha256,previewCalculationVersion:preview.data.calculationVersion};
    const saved=await f.call(path,save,f.cookie,'PUT');assert.equal(saved.status,200);
    const after=await f.call(path+'/calculation',undefined,f.cookie);assert.equal(after.data.calculationSha256,preview.data.calculationSha256);
    assert.equal((await f.call(path+'/preview',laborChange,f.cookie)).status,409);
    const approved=await f.call(path+'/freeze',{requestKey:'approve',reason:'Approve persisted version',revision:1,stateRevision:0},f.cookie);
    assert.equal(approved.status,200);
    const copy=await f.call(base+'/versions',{requestKey:'clone',reason:'Copy persisted version',parentId:created.data.id,parentRevision:approved.data.revision,name:'Copy'},f.cookie);assert.equal(copy.status,201);
    const compared=await f.call(path+'/compare',{requestKey:'compare',reason:'Same inputs',revision:approved.data.revision,otherVersionId:copy.data.id,otherRevision:0},f.cookie);assert.equal(compared.status,200);assert.equal(compared.data.metrics.npv.delta.displayValue,'0.00');
    const outside=(await f.call('projects',{title:'Other P06'},f.cookie)).data.id;
    assert.equal((await f.call('projects/'+outside+'/finance/versions/'+created.data.id+'/calculation',undefined,f.cookie)).status,404);
    assert.equal((await f.call(path+'/preview',{...laborChange,revision:approved.data.revision,effectivePeriod:{from:'unknown',to:'year-1'}},f.cookie)).status,400);
  }finally{await f.stop();}
});
