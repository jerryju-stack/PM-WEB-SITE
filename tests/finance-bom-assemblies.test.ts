import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../lib/database.ts';
import {financeService,financeDigest} from '../lib/finance.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {backupSnapshot,restoreSnapshot} from '../lib/snapshots.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {makeCommands,range} from './fixtures/finance-assemblies.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assemblyExpansion} from '../lib/finance-assembly-expansion.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {bomWorkspace} from '../lib/finance-bom-workspace.ts';
import {addBusinessRecord} from '../lib/finance-business.ts';
import {financeSnapshot} from '../lib/finance-contracts.ts';
import {bomFixed} from './fixtures/finance-bom.ts';
import {apply,assembly,flatAssemblyFixture,keys,madeFixture,migrate,mixedFixture,period} from './fixtures/finance-assemblies.ts';

const measure=(s:ReturnType<typeof madeFixture>,baseline?:typeof s)=>bomWorkspace(s,calculateFinance(s),baseline);
const edit=(s:ReturnType<typeof madeFixture>,owner='bracket-r1',quantity='400')=>{
  const p=s.materialBom!.assembly!.positions.find(p=>p.owner===owner&&p.slot==='S10')!;
  return assembly('position',p.key,{...p,quantity});
};
const numbers=(s:ReturnType<typeof madeFixture>)=>{
  const v=measure(s),e=v.expansion!,m=(part:string)=>e.materials.find(m=>m.part===part)!;
  return [m('SCREW').demand,m('SCREW').procurement,m('BLANK').procurement,m('BRACKET').procurement,e.purchase,v.metrics.direct];
};
test('B2 · shared batch yield, independent direct and nested screw contributions',()=>{
  const s=madeFixture(),view=measure(s),e=view.expansion!;
  assert.deepEqual(numbers(s),['1250','1250','250','0','1125.00','1150.00']);
  assert.equal(e.materials.find(m=>m.part==='BRACKET')!.demand,'250');
  assert.deepEqual(e.paths.filter(p=>p.material===keys(s).screw).map(p=>[p.product,p.position,p.engineering]).sort(),
    [['ec20',null,'100'],['ec20','inner-screws','150'],['fdm20',null,'400'],['fdm20','inner-screws','600']].sort());
  assert.equal(view.metrics.knownTooling,'150.00');assert.equal(view.metrics.tooling,'150.00');
  assert.ok(s.materialBom!.assembly!.positions.some(p=>p.origin&&!s.inputs.some(i=>i.key===p.origin)));
});
test('B3 · purchased assembly cuts off spend, preserves engineering paths',()=>{
  const s=mixedFixture(),v=measure(s),r=calculateFinance(s);
  assert.deepEqual(numbers(s),['1250','1100','200','50','1150.00','1177.00']);
  assert.deepEqual(v.products.map(p=>p.direct).sort(),['257.00','920.00']);
  assert.equal(Number(r.products.ec20.periodic[1].unit_material.value),5.14);
  const opaque=apply(s,assembly('bind','ec',{usage:keys(s).ec,child:null,mode:'buy'})),view=measure(opaque);
  assert.equal(view.metrics.direct,'1177.00');assert.ok(view.expansion!.paths.some(p=>p.issue==='Internal structure unavailable'));
});
test('B4 · shared price, shared revision and scoped derivative revalue independently',()=>{
  const made=madeFixture(),mixed=mixedFixture(made),k=keys(made);
  const raised=apply(mixed,{collection:'bomQuote',key:k.sel.key,value:bomFixed('0.60'),periodKey:period});
  const view=measure(raised,mixed);assert.equal(view.metrics.delta,'110.00');
  assert.deepEqual(view.products.map(p=>p.direct).sort(),['1020.00','267.00']);
  assert.deepEqual(numbers(raised).slice(4),['1260.00','1287.00']);
  assert.deepEqual(numbers(apply(made,edit(made))),['1500','1500','250','0','1250.00','1280.00']);
  const derived=apply(made,assembly('derive','bracket-r2',{usage:k.fdm}));
  assert.equal(measure(apply(derived,edit(derived,'bracket-r2')),made).metrics.delta,'104.00');
  assert.equal(measure(made).metrics.direct,'1150.00');
});
test('B4/B5 · Case FX and pricing basis apply only to purchased positions',()=>{
  const s=mixedFixture(),sel=keys(s).sel,q=s.materialBom!.quotes.find(q=>q.key===sel.quote)!;
  q.currency='EUR';q.baseQuantity='1000';q.amount=bomFixed('62.50');q.priceUnit='thousand pieces';
  assert.deepEqual(numbers(s),['1250','1100','200','50','1150.00','1177.00']);
  const current=structuredClone(s),fx=current.inputs.find(i=>i.metricKey==='fx_to_base'&&i.unit==='CNY/EUR')!;
  fx.value=bomFixed('10');
  const v=measure(current,s);
  assert.equal(v.metrics.direct,'1314.50');assert.equal(v.metrics.delta,'0.00');
  assert.equal(Number(calculateFinance(current).products.ec20.periodic[1].unit_material.value),5.39);
  current.inputs=current.inputs.filter(i=>i!==fx);
  assert.equal(measure(current).metrics.direct,null);
  assert.ok(measure(current).expansion!.paths.some(p=>p.issue==='Missing quote FX'));
});
test('B5 · exact market binding overrides common binding once per forecast',()=>{
  const s=madeFixture(),k=keys(s);
  s.markets.push({key:'na',label:'North America',metadata:{productKey:'fdm20'}});
  s.inputs.find(i=>i.productKey==='fdm20'&&i.metricKey==='p08.vehicles')!.value=bomFixed('60');
  addBusinessRecord(s,{collection:'business',recordType:'commercial',productKey:'fdm20',marketKey:'na',reference:'40 vehicles',currency:'CNY',
    values:{vehicles:bomFixed('40'),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed('800')}},[period]);
  assert.deepEqual(numbers(s),numbers(madeFixture()));
  const split=apply(s,assembly('bind','na',{usage:k.fdm,market:'na',child:'bracket-r1',mode:'buy'}));
  assert.equal(measure(split).metrics.direct,'1193.20');
  const unresolved=apply(s,assembly('bind','na',{usage:k.fdm,market:'na',child:'bracket-r1',mode:'make',condition:'Other contract'}));
  const v=measure(unresolved);assert.equal(v.metrics.direct,null);assert.ok(v.expansion!.paths.some(p=>p.market==='na'&&p.position&&p.issue?.includes('condition')));
});
test('B6 · path-local cycles, invalid references, missing unit and quote with known subtotals',()=>{
  const s=madeFixture(),k=keys(s),a=s.materialBom!.assembly!;
  const cycle=assembly('position','loop',{owner:'bracket-r1',material:k.bracket,quantity:'1',unit:'pieces',mode:'buy',child:'bracket-r1'});
  assert.throws(()=>apply(s,cycle),/cycle.*bracket-r1\/loop/i);
  assert.throws(()=>apply(s,assembly('retire','bracket-r1')),/child revision/);
  assert.throws(()=>apply(s,assembly('removeRevision','bracket-r1')),/child revision/);
  const bad=structuredClone(s);bad.materialBom!.assembly!.revisions[0].base='0';assert.throws(()=>financeSnapshot(bad),/base yield/);
  const p=a.positions.find(p=>p.key==='inner-screws')!;
  const missing=measure(apply(s,assembly('position',p.key,{...p,unit:'box'})));
  assert.equal(missing.metrics.direct,null);assert.equal(missing.metrics.knownDirect,'760.00');
  assert.ok(missing.expansion!.paths.some(p=>p.issue==='Missing unit conversion'));
  const pending=measure(apply(s,assembly('position',p.key,{...p,condition:'unconfirmed'})));
  assert.equal(pending.expansion!.materials.find(m=>m.part==='SCREW')!.procurement,'1250');
  assert.equal(pending.metrics.knownDirect,'760.00');
  assert.throws(()=>apply(s,assembly('bind','other',{usage:k.ec,child:'foreign-case-rev',mode:'buy'})),/foreign-case-rev/);
  assert.throws(()=>apply(migrate(flatAssemblyFixture()),assembly('create','new',{usage:k.ec,move:[k.fdm]})),/flat position/);
});
test('B5 · future-period quote requires its own complete period and condition',()=>{
  const flat=flatAssemblyFixture(),next='year-2';
  flat.periods.push({key:next,label:'2028',metadata:{ordinal:2,calendarYear:2028}});
  addBusinessRecord(flat,{collection:'business',recordType:'commercial',productKey:'fdm20',marketKey:'eu',currency:'CNY',reference:'Next forecast',
    values:{vehicles:bomFixed('10'),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed('800')}},[next]);
  addBusinessRecord(flat,{collection:'business',recordType:'bom',productKey:'fdm20',marketKey:null,currency:'CNY',reference:'Fixture PO BRACKET',
    supplier:'Fixture supplier',partNumber:'BRACKET',partUnit:'pieces',values:{part_quantity:bomFixed('2'),part_price:bomFixed('5'),landed_adjustment:bomFixed('0.10')}},[next]);
  const flatBom=migrate(flat),s=apply(flatBom,...makeCommands(flatBom)),k=keys(s);
  const root=s.materialBom!.usages.find(u=>u.material===k.bracket&&u.period===next)!;
  const r=measure(s);assert.equal(r.metrics.direct,'1252.00');
  s.materialBom!.assembly!.bindings.push({key:'future',usage:root.key,market:null,mode:'make',child:'bracket-r1',condition:null});
  const changed=measure(s);assert.equal(changed.metrics.direct,null);
  assert.deepEqual(changed.products.map(p=>p.years.find(y=>y.key===period)?.direct).sort(),['230.00','920.00']);
  assert.ok(changed.expansion!.paths.some(p=>p.period===next&&p.position&&p.issue?.includes('condition')));
});
test('B7 · protected draft round trip, rollback, retries, version comparison and disaster recovery',()=>{
  const directory=mkdtempSync(join(tmpdir(),'assembly-case-'));process.env.ADMIN_PASSWORD='Local-fixture-2026!';
  const store=openStore(directory),service=financeService(store),actor=store.get('users','admin'),db=store.db;
  const ctx={actorId:actor.uid,actorUid:actor.uid,actorName:actor.name,requestId:'assembly-test'},cmd=()=>({reason:'Assembly acceptance',requestKey:randomUUID()});
  store.put('projects',{id:'p',title:'Assembly test'});
  const legacy=service.create(actor,'p',{...cmd(),snapshot:flatAssemblyFixture()},ctx);
  service.freeze(actor,'p',legacy.id,{...cmd(),revision:0,stateRevision:0},ctx);
  const old=service.get(actor,'p',legacy.id).snapshot,priorHash=financeDigest(old);
  const {id}=service.openSharedDraft(actor,'p',cmd(),ctx),get=()=>service.get(actor,'p',id);
  const prepare=(changeSet:unknown[])=>{
    const body={...cmd(),changeSet,effectivePeriod:range,revision:get().revision};
    const preview=service.preview(actor,'p',id,body,true);
    assert.equal(preview.saveBlocked,false);
    return {...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion};
  };
  const save=(body:ReturnType<typeof prepare>)=>service.save(actor,'p',id,body,ctx);
  let digest='';
  try{
    save(prepare([{collection:'bomMigrate',review:{fingerprint:migrate(get().snapshot).materialBom!.fingerprint,decisions:{}}}]));
    const before=get(),body=prepare(makeCommands(before.snapshot)),stale=prepare(makeCommands(before.snapshot));
    const reader=accountService(store).create(actor,{id:'assembly-reader',password:'Local-Read-Only-2026!',role:'editor'},ctx)!;
    policy(store).setMember(actor,'p',reader.id,'finance-reader',ctx);
    assert.throws(()=>service.save(store.get('users','assembly-reader'),'p',id,body,ctx),(e:any)=>e.status===403);
    db.exec("CREATE TRIGGER fail_position BEFORE INSERT ON finance_bom_positions BEGIN SELECT RAISE(ABORT,'position failure'); END");
    assert.throws(()=>save(body),/position failure/);assert.deepEqual(get(),before);
    db.exec('DROP TRIGGER fail_position');
    const receipt=save(body);assert.deepEqual(save(body),receipt);assert.throws(()=>save(stale),(e:any)=>e.status===409);
    const made=get();assert.equal(measure(made.snapshot,old).metrics.delta,'-535.00');
    const compare=service.compare(actor,'p',legacy.id,{...cmd(),revision:1,otherVersionId:id,otherRevision:made.revision});
    assert.equal(Number(compare.products.fdm20.periodic[1].unit_material.delta.value),-5.08);
    service.freeze(actor,'p',id,{...cmd(),revision:made.revision,stateRevision:1},ctx);
    assert.throws(()=>db.prepare('DELETE FROM finance_bom_positions WHERE version_id=?').run(id),/Read-only/);
    const next=service.openSharedDraft(actor,'p',cmd(),ctx);
    const nextDraft=service.get(actor,'p',next.id),derive=assembly('derive','bracket-local',{usage:keys(nextDraft.snapshot).fdm});
    const local={...cmd(),revision:nextDraft.revision,effectivePeriod:range,changeSet:[derive,edit(apply(nextDraft.snapshot,derive),'bracket-local')]};
    const preview=service.preview(actor,'p',next.id,local,true);
    assert.equal(preview.bom!.before.metrics.direct,'1150.00');assert.equal(preview.bom!.after.metrics.direct,'1254.00');
    service.save(actor,'p',next.id,{...local,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},ctx);
    assert.equal(measure(get().snapshot).metrics.direct,'1150.00');
    assert.equal(measure(service.get(actor,'p',next.id).snapshot,get().snapshot).metrics.delta,'104.00');
    assert.equal(financeDigest(service.get(actor,'p',legacy.id).snapshot),priorHash);
    digest=financeDigest(get().snapshot);verifyFinanceEvidence(db);
  }finally{db.close();}
  const root=mkdtempSync(join(tmpdir(),'assembly-restore-')),copy=join(root,'backup'),restore=join(root,'restored');
  backupSnapshot(directory,copy,'assembly-test');restoreSnapshot(copy,restore);
  const recovered=openStore(restore);
  try{verifyFinanceEvidence(recovered.db);assert.equal(financeDigest(financeService(recovered).get(actor,'p',id).snapshot),digest);}
  finally{recovered.db.close();}
});
test('B2/B6/B8 · four-tier diamond, fractional usage and 40 repeated positions',t=>{
  const s=madeFixture(),a=s.materialBom!.assembly!,base=a.revisions[0],k=keys(s);
  // Different positions can use the same physical material and the same child revision.
  for(const name of ['middle','bottom']){
    s.materialBom!.materials.push({...s.materialBom!.materials[0],key:name,part:name,unit:'pieces'});
    a.revisions.push({...base,key:name,definition:name,material:name,base:'1'});
  }
  const sample=a.positions.find(p=>p.key==='inner-screws')!;
  a.positions=a.positions.filter(p=>p!==sample);
  for(const [owner,child,quantity,count] of [['bracket-r1','middle','50',2],['middle','bottom','0.5',2],['bottom',null,'0.075',40]] as const){
    for(let i=0;i<count;i++)a.positions.push({...sample,key:owner+'-'+i,slot:'P'+i,owner,child,material:child??k.screw,
      mode:child?'make':'buy',quantity});
  }
  const start=performance.now(),expand=assemblyExpansion(s)!;
  const paths=['fdm20','ec20'].flatMap(product=>expand(product,'eu',period).paths),elapsed=performance.now()-start;
  const v=measure(s);assert.equal(paths.length,338);
  assert.equal(v.metrics.direct,'1150.00');
  assert.equal(v.expansion!.materials.find(m=>m.part==='SCREW')!.procurement,'1250');
  assert.equal(v.expansion!.paths.length,338);
  t.diagnostic(JSON.stringify({revisions:a.revisions.length,positions:a.positions.length,paths:v.expansion!.paths.length,page:25,elapsedMs:Math.round(elapsed)}));
  a.positions.push({...sample,key:'back',slot:'back',owner:'bottom',child:'bracket-r1',material:k.bracket});
  assert.throws(()=>financeSnapshot(s),/cycle.*bottom\/back.*middle/i);
});
