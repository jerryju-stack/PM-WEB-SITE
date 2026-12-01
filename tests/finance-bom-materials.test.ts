import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../lib/database.ts';
import {backupSnapshot,restoreSnapshot} from '../lib/snapshots.ts';
import {financeService,financeDigest} from '../lib/finance.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';
import type {BomReview} from '../lib/finance-bom-inventory.ts';
import {bomWorkspace} from '../lib/finance-bom-workspace.ts';
import {addBusinessRecord} from '../lib/finance-business.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import type {FinanceSnapshot} from '../lib/finance-contracts.ts';
import {bomFixed,bomPeriod,bomScenario} from './fixtures/finance-bom.ts';

const period=bomPeriod,range={from:period,to:period},part='CLP-008';
const measure=(s:FinanceSnapshot)=>bomWorkspace(s,calculateFinance(s));
const apply=(s:FinanceSnapshot,command:unknown)=>applyFinanceChanges(s,[command],range).candidate;
const migration=(s:FinanceSnapshot)=>({collection:'bomMigrate',review:inventoryBom(s).review});
const migrated=(s=bomScenario())=>apply(s,migration(s));
const clips=(s:FinanceSnapshot)=>measure(s).lines.filter(l=>l.part===part);
const clip=(s:FinanceSnapshot)=>measure(s).materials.find(l=>l.part===part)!;
const edit=(s:FinanceSnapshot,product='fdm20')=>({collection:'bomQuote',key:clips(s).find(l=>l.product===product)!.sharedQuote!.key,
  value:bomFixed('0.58'),periodKey:period});
const price=(s:FinanceSnapshot,product:string)=>s.inputs.find(r=>r.productKey===product&&r.conversion.partNumber===part&&r.metricKey==='p08.part_price')!;

test('A1 · reviewed migration, repeat, exact KPIs and assembly positions',()=>{
  const s=bomScenario(),command=migration(s),b=apply(s,command),model=b.materialBom!,v=measure(b);
  assert.equal(model.usages.length,40);assert.equal(model.materials.length,32);assert.equal(model.selections.length,32);
  assert.equal(v.materials.filter(m=>m.lines.length>1).length,8);
  assert.equal(clips(b)[0].sharedQuote!.key,clips(b)[1].sharedQuote!.key);
  assert.deepEqual([v.metrics.direct,v.metrics.piece,v.metrics.ratio,v.metrics.tooling],['6462080.00','323.10','53.85','164260.00']);
  assert.deepEqual(apply(b,command),b);
  const position=apply(b,{collection:'bomUsage',selection:edit(b).key,periodKey:period,productKey:'fdm20',marketKey:'eu',
    position:'bracket-2',quantity:bomFixed('1'),adjustment:bomFixed('0.02')});
  assert.equal(clip(position).demand,'76000');assert.equal(position.materialBom!.quotes.length,32);
});
test('A2 · project material totals, original source, product contributions',()=>{
  const b=migrated(),m=clip(b);
  assert.deepEqual([m.demand,m.unit,m.purchase,m.direct,m.priceCount],['64000','pieces','30720.00','32000.00',1]);
  assert.deepEqual(clips(b).map(l=>[l.product,l.usage[0].demand]).sort(),[['ec20','16000'],['fdm20','48000']]);
  assert.ok(clips(b).every(l=>l.reference==='Q27-CLP-008'&&l.price?.readOnly&&l.quantity?.source));
});
test('A3 · shared price from either parent, finance report and project impacts',()=>{
  const b=migrated(),c=apply(b,edit(b)),v=measure(c);
  assert.deepEqual(c,apply(b,edit(b,'ec20')));
  assert.equal(v.metrics.direct,'6468480.00');assert.equal(clip(c).demand,'64000');
  assert.deepEqual(v.products.map(p=>[p.key,p.direct]).sort(),[['ec20','1046880.00'],['fdm20','5421600.00']]);
  assert.equal(measure(b).metrics.direct,'6462080.00');assert.equal(c.materialBom!.quotes.length,33);
  const old=b.materialBom!.selections.find(sel=>sel.key===edit(b).key)!;
  const restored=apply(c,{collection:'bomSelect',key:old.key,quote:old.quote,periodKey:period});
  assert.equal(clip(restored).purchase,'30720.00');assert.equal(restored.materialBom!.quotes.length,33);
  assert.notDeepEqual(calculateFinance(c).products.fdm20.periodic,calculateFinance(b).products.fdm20.periodic);
  assert.throws(()=>apply(b,{collection:'inputs',key:clips(b)[0].price!.key,value:bomFixed('0.9'),periodKey:period}),/reference only/);
});
test('A4 · parent usage only',()=>{
  const b=migrated(),c=apply(b,{collection:'inputs',key:clips(b).find(l=>l.product==='fdm20')!.quantity!.key,periodKey:period,value:bomFixed('5')});
  assert.deepEqual(clips(c).map(l=>l.usage[0].demand).sort(),['16000','60000']);
  assert.deepEqual([clip(c).demand,clip(c).purchase,measure(c).metrics.direct],['76000','36480.00','6468080.00']);
  assert.deepEqual(b.materialBom!.quotes,c.materialBom!.quotes);
});
test('A5 · separate market demands, contracts and future period selections',()=>{
  const s=bomScenario();s.markets.push({key:'na',label:'North America',metadata:{productKey:'fdm20'}});
  for(const r of s.inputs.filter(r=>r.conversion.partNumber===part&&r.productKey==='fdm20'))r.marketKey=null;
  s.inputs.find(r=>r.productKey==='fdm20'&&r.metricKey==='p08.vehicles')!.value=bomFixed('7000');
  addBusinessRecord(s,{collection:'business',recordType:'commercial',productKey:'fdm20',marketKey:'na',reference:'Test forecast',currency:'CNY',
    values:{vehicles:bomFixed('5000'),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed('800')}},[period]);
  const shared=migrated(s);
  assert.equal(clip(shared).demand,'64000');
  assert.deepEqual(clips(shared).find(l=>l.product==='fdm20')!.usage.map(u=>u.demand).sort(),['20000','28000']);
  assert.equal(clip(apply(shared,edit(shared))).purchase,'37120.00');
  const separate=bomScenario(),ec=price(separate,'ec20');separate.sources.find(r=>r.key===ec.sourceKey)!.externalKey='Contract EC';
  assert.equal(inventoryBom(separate).unresolved,2);
  for(const r of separate.inputs.filter(r=>r.conversion.partNumber===part))r.conversion.procurementScope='Plant contract '+r.productKey;
  const next='year-2';separate.periods.push({key:next,label:'2028',metadata:{ordinal:2,calendarYear:2028}});
  addBusinessRecord(separate,{collection:'business',recordType:'bom',productKey:'fdm20',marketKey:'eu',reference:'Q27-CLP-008',currency:'CNY',
    partNumber:part,partUnit:'pieces',supplier:'久川冲压',values:{part_quantity:bomFixed('4'),part_price:bomFixed('0.7'),landed_adjustment:bomFixed('0.02')}},[next]);
  const c=migrated(separate),first=clips(c).find(l=>l.product==='fdm20'&&l.period===period)!;
  const result=apply(c,{...edit(c),key:first.sharedQuote!.key});
  assert.deepEqual(clips(result).filter(l=>l.sharedQuote!.key!==first.sharedQuote!.key).map(l=>l.price!.value.coefficient).sort(),['480000000000','700000000000']);
  assert.equal(clip(result).purchase,'35520.00');
});
test('A6 · exact unit conversion, identity and price conflicts, missing versus zero',()=>{
  const s=bomScenario();
  for(const r of s.inputs.filter(r=>r.productKey==='fdm20'&&r.conversion.partNumber===part))r.conversion.priceUnit='thousand pieces';
  price(s,'fdm20').value=bomFixed('480');
  const b=migrated(s);assert.equal(clip(b).purchase,'30720.00');
  const diff=bomScenario();price(diff,'ec20').value=bomFixed('0.60');
  const report=inventoryBom(diff),candidates=report.rows.filter(r=>r.rawPart===part);
  assert.equal(report.unresolved,2);assert.ok(candidates.every(r=>r.material&&!r.selection&&r.quoteCandidates.length===2));
  assert.throws(()=>migrated(diff),/need review/);
  const selected=candidates.find(r=>r.product==='fdm20')!;
  const review:BomReview={fingerprint:report.fingerprint,decisions:Object.fromEntries(candidates.map(r=>[r.key,{select:selected.key,reason:'Approved synthetic PO quote'}]))};
  const resolved=apply(diff,{collection:'bomMigrate',review});assert.equal(clip(resolved).purchase,'30720.00');
  price(diff,'ec20').value=bomFixed('0.59');assert.throws(()=>inventoryBom(diff,review),/fingerprint/);
  const currency=bomScenario(),foreign=price(currency,'ec20');
  foreign.currency='EUR';foreign.value=bomFixed('0.06');
  assert.equal(inventoryBom(currency).unresolved,2);
  const late=bomScenario();price(late,'ec20').effectiveFrom='2027-07-01';assert.equal(inventoryBom(late).unresolved,2);
  const codes=bomScenario();
  for(const r of codes.inputs.filter(r=>r.conversion.partNumber===part))r.conversion.partNumber=r.productKey==='ec20'?'00008':'8';
  assert.equal(inventoryBom(codes).rows.filter(r=>['00008','8'].includes(r.rawPart??'')).length,2);
  assert.equal(migrated(codes).materialBom!.materials.length,33);
  for(const spec of [{partUnit:'kg'},{specification:'different steel'},{partNumber:null}]){
    const conflict=bomScenario();
    for(const r of conflict.inputs.filter(r=>r.productKey==='ec20'&&r.conversion.partNumber===part))Object.assign(r.conversion,spec);
    assert.ok(inventoryBom(conflict).rows.some(r=>r.product==='ec20'&&!r.material));
  }
  const missing=bomScenario(),key=price(missing,'ec20').key;missing.inputs=missing.inputs.filter(r=>r.key!==key);
  assert.deepEqual([clip(missing).demand,clip(missing).purchase],['64000','23040.00']);assert.ok(clip(missing).issues.includes('Missing quote'));
  price(missing,'fdm20').value=bomFixed('0');assert.equal(clip(missing).purchase,'0.00');
  missing.inputs=missing.inputs.filter(r=>r.metricKey!=='p08.part_price'||r.conversion.partNumber!==part);
  let pending=migrated(missing);
  assert.deepEqual([clip(pending).demand,clip(pending).priceCount,clip(pending).purchase],['64000',0,null]);
  for(const l of clips(pending))pending=apply(pending,{collection:'bomSupply',periodKey:period,key:l.quantity!.key,
    value:bomFixed('480'),currency:'CNY',basis:'1000',reference:'Synthetic quote per thousand'});
  assert.deepEqual([clip(pending).priceCount,clip(pending).purchase],[1,'30720.00']);
  const summary=bomScenario();summary.inputs=summary.inputs.filter(r=>r.module!=='bom'||r.metricKey==='unit_material');
  assert.equal(inventoryBom(summary).kind,'summary');assert.throws(()=>migrated(summary),/aggregate cost/);
});
function storedCase(){
  const directory=mkdtempSync(join(tmpdir(),'bom-shared-'));process.env.ADMIN_PASSWORD='Synthetic-bom-local-2026';
  const store=openStore(directory),service=financeService(store),actor=store.get('users','admin');
  const ctx={actorId:actor.uid,actorUid:actor.uid,actorName:actor.name,requestId:'BOM test'};
  const cmd=()=>({requestKey:randomUUID(),reason:'Synthetic BOM verification'});
  store.put('projects',{id:'p',title:'Material test'});store.put('projects',{id:'other',title:'Other'});
  const seed=service.create(actor,'p',{...cmd(),snapshot:bomScenario()},ctx);
  service.freeze(actor,'p',seed.id,{...cmd(),revision:0,stateRevision:0},ctx);
  const {id}=service.openSharedDraft(actor,'p',cmd(),ctx),get=()=>service.get(actor,'p',id);
  const prepare=(command:unknown)=>{
    const body={...cmd(),changeSet:[command],revision:get().revision,effectivePeriod:range};
    const preview=service.preview(actor,'p',id,body,true);
    return {...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion};
  };
  const save=(body:ReturnType<typeof prepare>)=>service.save(actor,'p',id,body,ctx);
  return {store,service,actor,ctx,cmd,id,get,prepare,save,baseline:seed.id,directory};
}
test('A7 · approval lineage, current authorization, stale edits, snapshot guards and receipt',()=>{
  const f=storedCase();
  try{
    const approved=f.service.get(f.actor,'p',f.baseline).snapshot,oldHash=financeDigest(approved);
    const migrate=migration(f.get().snapshot);f.save(f.prepare(migrate));f.save(f.prepare(migrate));assert.equal(f.get().revision,1);
    const quote=edit(f.get().snapshot),body=f.prepare(quote),stale=f.prepare(quote);
    const account=accountService(f.store).create(f.actor,{id:'material-reader',role:'editor',password:'Synthetic-material-test'},f.ctx)!;
    const user=f.store.get('users','material-reader');policy(f.store).setMember(f.actor,'p',account.id,'finance-reader',f.ctx);
    assert.throws(()=>f.service.save(user,'p',f.id,body,f.ctx),(e:any)=>e.status===403);
    assert.throws(()=>f.service.get(user,'other',f.id),(e:any)=>e.status===404);
    policy(f.store).setMember(f.actor,'p',account.id,'finance-bom',f.ctx);
    const receipt=f.service.save(user,'p',f.id,body,f.ctx);assert.deepEqual(f.service.save(user,'p',f.id,body,f.ctx),receipt);
    const compared=f.service.compare(f.actor,'p',f.baseline,{...f.cmd(),revision:1,otherVersionId:f.id,otherRevision:2});
    const operating=compared.after.calculation.periods.indexOf(period);
    assert.equal(Number(compared.products.fdm20.periodic[operating].unit_material.delta.value),0.4);
    assert.equal(Number(compared.products.ec20.periodic[operating].unit_material.delta.value),0.2);
    assert.throws(()=>f.save(stale),(e:any)=>e.status===409);
    const modified=structuredClone(f.get().snapshot);delete modified.materialBom;
    assert.throws(()=>f.service.save(f.actor,'p',f.id,{...f.cmd(),revision:2,snapshot:modified},f.ctx),/BOM commands/);
    assert.equal(financeDigest(f.service.get(f.actor,'p',f.baseline).snapshot),oldHash);
    f.service.freeze(f.actor,'p',f.id,{...f.cmd(),revision:2,stateRevision:1},f.ctx);
    assert.throws(()=>f.service.preview(f.actor,'p',f.id,{...f.cmd(),changeSet:[quote],effectivePeriod:range,revision:3}),/Frozen/);
    const next=f.service.openSharedDraft(f.actor,'p',f.cmd(),f.ctx);
    assert.equal(clip(f.service.get(f.actor,'p',next.id).snapshot).purchase,'37120.00');
    assert.equal(clip(approved).purchase,'30720.00');verifyFinanceEvidence(f.store.db);
  }finally{f.store.db.close();}
});
test('A8 · mid-migration rollback, storage constraints, restart and historical evidence',()=>{
  const f=storedCase();let digest='';
  try{
    const before=f.get().snapshot,body=f.prepare(migration(before)),db=f.store.db;
    db.exec("CREATE TRIGGER test_bom_failure BEFORE INSERT ON finance_bom_usages BEGIN SELECT RAISE(ABORT,'test interruption'); END");
    assert.throws(()=>f.save(body),/test interruption/);assert.equal(f.get().revision,0);assert.deepEqual(f.get().snapshot,before);
    assert.equal(db.prepare('SELECT count(*) n FROM finance_bom_materials').get()!.n,0);
    db.exec('DROP TRIGGER test_bom_failure');f.save(body);
    const model=f.get().snapshot.materialBom!,q=model.quotes[0],sel=model.selections[0];
    const insert=(table:string,row:{key:string},project='p',version=f.id)=>db.prepare('INSERT INTO finance_bom_'+table+'(project_id,version_id,stable_key,record) VALUES(?,?,?,?)').run(project,version,row.key,JSON.stringify(row));
    assert.throws(()=>insert('quotes',{...q,key:'bad-quote',series:'invalid',baseQuantity:'0'} as typeof q),/CHECK/);
    assert.throws(()=>insert('selections',{...sel,key:'duplicate'}),/UNIQUE/);
    const other=f.service.create(f.actor,'other',{...f.cmd(),snapshot:bomScenario()},f.ctx);
    assert.throws(()=>insert('selections',sel,'other',other.id),/FOREIGN KEY/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);digest=financeDigest(f.get().snapshot);
  }finally{f.store.db.close();}
  const recovery=mkdtempSync(join(tmpdir(),'bom-restore-')),backup=join(recovery,'backup'),restore=join(recovery,'restored');
  backupSnapshot(f.directory,backup,'material-bom-acceptance');restoreSnapshot(backup,restore);
  const reopened=openStore(restore);
  try{verifyFinanceEvidence(reopened.db);assert.equal(financeDigest(financeService(reopened).get(f.actor,'p',f.id).snapshot),digest);}
  finally{reopened.db.close();}
});
