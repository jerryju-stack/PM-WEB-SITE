import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {operationsWorkspace} from '../lib/finance-operations-calculation.ts';
import {financeService} from '../lib/finance.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {laborScenario} from './fixtures/finance-p06.ts';
import {capitalChange,capitalRange,p11Scenario,t5Asset} from './fixtures/finance-p11.ts';

const effectivePeriod={from:'year-1',to:'year-1'};
const evidence={reviewer:'Review owner',reference:'Synthetic work study'};
const command=(record:Record<string,unknown>,productKey='product-a')=>({collection:'operations',productKey,record:{...evidence,...record}});
const line={line:'shared-line',shifts:'1',hours:'8',days:'30',allocation:'0.6',oee:'0.8'};
const station={line:line.line,station:'S10',operation:'Join',people:'2',ct:'30',output:'2',repeats:'1',efficiency:'0.75'};
const design=(revision:string,repeats='1')=>({type:'design',revision,lines:[line],stations:[{...station,repeats}]});
const select=(sourceKey:string,mode='design')=>({type:'selection',sourceKey,mode});
const rate={type:'rate',rate:'60'};

test('Manufacturing previews annual rates as one consecutive schedule for a single product',()=>{
  const original=p11Scenario(),range={from:'year-1',to:'year-2'};
  const annual=(periodKey:string,value:string)=>({...command({type:'rate',rate:value}),periodKey});
  const first=annual('year-1','48'),next=annual('year-2','49.44');
  const changed=applyFinanceChanges(original,[first,next],range);
  assert.equal(changed.fields.length,2);
  const rates=changed.candidate.inputs.filter(row=>row.metricKey==='p09.rate').sort((a,b)=>a.periodKey!.localeCompare(b.periodKey!));
  assert.deepEqual(rates.map(row=>[row.productKey,row.periodKey,(row.conversion.operations as typeof rate).rate]),
    [['product-a','year-1','48'],['product-a','year-2','49.44']]);
  for(const bad of [[next,first],[first,first],[first],[first,{...next,productKey:'product-b'}]]){
    assert.throws(()=>applyFinanceChanges(original,bad,range),/consecutive periods for one product/);
  }
  assert.equal(original.inputs.some(row=>row.metricKey==='p09.rate'),false);
});

test('A tooling forecast can retain its unit cost while payments move from pending to a year',()=>{
  const base=p11Scenario(),tool={...t5Asset,category:'in_house_tooling',unitPrice:'5000',quantity:'2'};
  const pending=applyFinanceChanges(base,[capitalChange({...tool,paymentPending:true,payments:[]})],capitalRange);
  assert.equal(calculateFinance(pending.candidate).metrics.capital_payments.displayValue,'0.00');
  const key=pending.fields[0].key;
  assert.throws(()=>applyFinanceChanges(pending.candidate,[capitalChange({...tool,quantity:'3'},key)],capitalRange),/unit price times quantity/);
  const scheduled=applyFinanceChanges(pending.candidate,[capitalChange(tool,key)],capitalRange).candidate;
  assert.equal(scheduled.inputs.filter(row=>row.metricKey==='p11.asset').length,1);
  assert.equal(calculateFinance(scheduled).metrics.capital_payments.displayValue,'10000.00');
  assert.equal(calculateFinance(scheduled).periodic[1].depreciation.displayValue,'5000.00');
});

test('Manufacturing registers one investment per physical item and respects bundled quotes in both directions',()=>{
  const route=applyFinanceChanges(p11Scenario(),[command(design('ME'))],effectivePeriod).candidate;
  const item={...t5Asset,lineId:line.line,actualInvestment:true,stationItem:{kind:'fixture',station:station.station}};
  const quote=(coverage:string)=>({collection:'operationsQuote',productKey:'product-a',record:{...evidence,line:line.line,
    station:station.station,kind:'fixture',model:'Fixture',amount:'10000',currency:route.currency,coverage}});
  const bundled=applyFinanceChanges(route,[quote('line')],effectivePeriod).candidate;
  assert.throws(()=>applyFinanceChanges(bundled,[capitalChange(item)],capitalRange),/included in another purchase/);
  const separate=applyFinanceChanges(bundled,[quote('standalone')],effectivePeriod).candidate;
  const registered=applyFinanceChanges(separate,[capitalChange(item)],capitalRange);
  const base=registered.candidate,key=registered.fields[0].key;
  assert.throws(()=>applyFinanceChanges(base,[quote('tooling')],effectivePeriod),/already has a separately registered/);
  assert.throws(()=>applyFinanceChanges(base,[capitalChange({...item,assetId:'duplicate'})],capitalRange),/existing investment for this physical item/);
  assert.throws(()=>applyFinanceChanges(base,[capitalChange({...item,stationItem:{...item.stationItem,station:'unknown'}})],capitalRange),/Choose a station/);
  const updated=applyFinanceChanges(base,[capitalChange({...item,gross:'10500'},key)],capitalRange).candidate;
  assert.equal(updated.inputs.filter(row=>row.metricKey==='p11.asset').length,1);
  assert.equal(calculateFinance(updated).metrics.capital_payments.displayValue,'10500.00');
  assert.equal(calculateFinance(updated).periodic[1].depreciation.displayValue,'5250.00');
});

test('P09 cycle output, repeat count, shared time, OEE and labor efficiency are independently scoped',()=>{
  let snapshot=laborScenario();
  snapshot.products.push({key:'product-b',label:'Double product',metadata:{active:true}});
  for(const row of snapshot.inputs.filter(row=>row.productKey==='product-a'))snapshot.inputs.push({...row,key:row.key+':b',productKey:'product-b'});
  const apply=(record:Record<string,unknown>,product?:string)=>{
    const change=applyFinanceChanges(snapshot,[command(record,product)],effectivePeriod);
    snapshot=change.candidate;
    return change.fields[0].key;
  };
  const single=apply(design('single')),double=apply(design('double','2'),'product-b');
  apply(rate);apply(rate,'product-b');apply(select(single));
  let report=calculateFinance(snapshot),scopes=operationsWorkspace(snapshot,report,'year-1',null)!;
  const route=scopes.find(scope=>scope.productKey==='product-a')!.records[0];
  assert.equal(route.lines[0].stations[0].normalized,'15.00');
  assert.equal(route.lines[0].takt,'51.84');
  assert.equal(route.lines[0].capacity,'27648');
  assert.equal(route.modeledLabor,'0.6667');
  assert.equal(scopes.find(scope=>scope.productKey==='product-b')!.records[0].modeledLabor,'1.3333');
  apply(select(double),'product-b');
  report=calculateFinance(snapshot);
  assert.match(report.issues.find(issue=>issue.outputId==='product-a:year-1:route_labor')!.message,/exceeds 100%/);
  assert.match(report.issues.find(issue=>issue.outputId==='product-b:year-1:route_labor')!.message,/exceeds 100%/);
});

test('P09 service gates finance calibration, persists revisions, and refuses adoption of a missing station',()=>{
  process.env.ADMIN_PASSWORD='Synthetic-P09-Verification';
  const store=openStore(mkdtempSync(join(tmpdir(),'finance-p09-'))),service=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'p09-test'};
  try {
    store.put('projects',{id:'demo',title:'P09 tests'});
    const draft=service.create(admin,'demo',{requestKey:'p09-create',reason:'Synthetic baseline',snapshot:laborScenario()},context);
    const member=accountService(store).create(admin,{id:'p09-me',name:'ME',role:'editor',password:'Synthetic-P09-ME'},context)!;
    policy(store).setMember(admin,'demo',member.id,'finance-operations',context);
    const me=store.get('users',member.loginName);
    let revision=0;
    const request=(record:Record<string,unknown>)=>({requestKey:'preview-'+revision,revision,reason:'P09 work study',effectivePeriod,changeSet:[command(record)]});
    const commit=(record:Record<string,unknown>,actor:any=me)=>{
      const body=request(record),preview=service.preview(actor,'demo',draft.id,body);
      assert.equal(preview.saveBlocked,false);
      const save={...body,requestKey:'save-'+revision,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion};
      const result=service.save(actor,'demo',draft.id,save,context);
      assert.equal(result.calculationSha256,preview.calculationSha256);
      assert.deepEqual(service.save(actor,'demo',draft.id,save,context),result);
      revision=result.revision;
      return {key:preview.fields[0].key,preview};
    };
    assert.throws(()=>service.preview(me,'demo',draft.id,request(rate)),(error:any)=>error.status===403);
    commit(rate,admin);
    const d=commit(design('D1'));
    assert.throws(()=>service.preview(me,'demo',draft.id,request(design('D1'))),/already exists/);
    commit(select(d.key));
    const actual={type:'actual',designKey:d.key,batch:'B1',date:'2026-11-18',revision:'1',stage:'pilot',personHours:'2',goodPieces:'100',capacityFactors:{}};
    const incomplete=commit({...actual,times:{}});
    const blocked=request(select(incomplete.key,'actual')),preview=service.preview(me,'demo',draft.id,blocked);
    assert.ok(preview.saveBlocked);
    assert.ok(preview.errors.some(issue=>issue.phase==='candidate'&&issue.message.includes('Missing cycle time at S10')));
    assert.throws(()=>service.save(me,'demo',draft.id,{...blocked,requestKey:'blocked',candidateSha256:preview.candidateSha256,
      previewCalculationVersion:preview.calculationVersion},context),/Missing cycle time at S10/);
    const corrected=commit({...actual,revision:'2',times:{S10:'36'}});
    const selected=commit(select(corrected.key,'actual'));
    assert.equal(selected.preview.candidate.products['product-a'].periodic[1].unit_labor.displayValue,'1.2000');
    const workspace=service.workspace(me,'demo',new URLSearchParams({version:draft.id,module:'operations'}));
    assert.equal(workspace.canOperate,true);
    assert.equal(workspace.canCalibrate,false);
    assert.equal(workspace.operations![0].records.length,3);
    assert.equal(workspace.operations![0].records.find(row=>row.key===corrected.key)!.lines[0].capacity,null);
    const forged=service.get(me,'demo',draft.id).snapshot;
    forged.inputs.find(input=>input.metricKey==='p09.rate')!.value.coefficient='1';
    assert.throws(()=>service.save(me,'demo',draft.id,{requestKey:'forge',reason:'Injection test',revision,snapshot:forged},context),/revision-bound/);
    assert.equal(service.get(me,'demo',draft.id).revision,revision);
  } finally {store.db.close();}
});

test('P09 atomically revises and adopts a design, and keeps station quotes outside financial calculations',()=>{
  process.env.ADMIN_PASSWORD='Synthetic-P09-Verification';
  const store=openStore(mkdtempSync(join(tmpdir(),'finance-p09-atomic-'))),service=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'p09-atomic-test'};
  const project='m03',operations=new URLSearchParams({period:'year-1',module:'operations'});
  try{
    store.put('projects',{id:project,title:'M03 checks'});
    const version=service.create(admin,project,{requestKey:'create',reason:'Synthetic baseline',snapshot:laborScenario()},context).id;
    const member=accountService(store).create(admin,{id:'m03-me',name:'Manufacturing',role:'editor',password:'Synthetic-M03-ME'},context)!;
    policy(store).setMember(admin,project,member.id,'finance-operations',context);
    const me=store.get('users',member.loginName);
    const request=(revision:number,changes:ReturnType<typeof command>[])=>({requestKey:'review-'+revision,revision,
      reason:'Synthetic manufacturing check',effectivePeriod,changeSet:changes});
    const prepare=(body:ReturnType<typeof request>,actor=me)=>{
      const preview=service.panelPreview(actor,project,version,body);
      return {preview,body:{...body,requestKey:'write-'+body.revision,
        candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion}};
    };
    service.save(admin,project,version,prepare(request(0,[command(rate)]),admin).body,context);
    const combo=[command(design('D1')),command(select('new-design'))];
    const wrong=[combo[0],command(select('new-design'),'product-b')];
    assert.throws(()=>service.preview(me,project,version,request(1,wrong)),/same product and period/);
    assert.throws(()=>service.preview(me,project,version,request(1,[combo[0],command(rate)])),(error:any)=>error.status===403);
    const draftOnly=prepare(request(1,[command(design('For review'))]));
    assert.deepEqual(draftOnly.preview.operations!.before,draftOnly.preview.operations!.after);
    service.save(me,project,version,draftOnly.body,context);
    assert.throws(()=>service.preview(me,project,version,request(1,combo)),(error:any)=>error.status===409);
    const adoption=prepare(request(2,combo));
    assert.equal(adoption.preview.fields.length,2);
    const rejected={...adoption.body,candidateSha256:'0'.repeat(64)};
    assert.throws(()=>service.save(me,project,version,rejected,context),(error:any)=>error.status===409);
    assert.equal(service.get(me,project,version).snapshot.inputs.filter(row=>row.metricKey==='p09.design').length,1);
    const result=service.save(me,project,version,adoption.body,context);
    assert.equal(result.revision,3);
    assert.deepEqual(service.save(me,project,version,adoption.body,context),result);
    operations.set('version',version);
    assert.equal(service.workspace(me,project,operations).operations![0].selectedKey,adoption.preview.fields[0].key);
    const quote={collection:'operationsQuote',productKey:'product-a',record:{...evidence,line:line.line,station:station.station,
      kind:'fixture',model:'Fixture 1',amount:'0',currency:'USD',coverage:'line'}};
    const quoteChange=prepare(request(3,[quote]));
    assert.deepEqual(quoteChange.preview.operations!.before,quoteChange.preview.operations!.after);
    const receipt=service.save(me,project,version,quoteChange.body,context);
    assert.equal(receipt.calculationSha256,adoption.preview.calculationSha256);
    assert.equal(service.workspace(me,project,operations).operations![0].quotes[0].amount,'0.00');
    assert.equal(service.save(me,project,version,prepare(request(4,[quote])).body,context).revision,4);
    const forged=service.get(me,project,version).snapshot;
    delete forged.sources.find(row=>row.metadata.stationQuote)!.metadata.stationQuote;
    assert.throws(()=>service.save(me,project,version,{requestKey:'forged',reason:'Injection test',revision:4,snapshot:forged},context),
      /revision-bound/);
    const prepared=prepare(request(4,[command(design('After approval'))]));
    const state=service.project(admin,project);
    const approval=service.freeze(admin,project,version,{requestKey:'freeze',reason:'Synthetic approval',revision:4,stateRevision:state.stateRevision},context);
    assert.throws(()=>service.save(me,project,version,prepared.body,context),(error:any)=>error.status===409);
    assert.equal(service.get(me,project,version).revision,approval.revision);
  }finally{store.db.close();}
});
