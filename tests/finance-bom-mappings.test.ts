import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../lib/database.ts';
import {financeService,financeDigest} from '../lib/finance.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {bomWorkspace} from '../lib/finance-bom-workspace.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {backupSnapshot,restoreSnapshot} from '../lib/snapshots.ts';
import {createMappingSchema} from '../lib/finance-bom-mappings.ts';
import {assembly,flatAssemblyFixture,makeCommands,keys,range} from './fixtures/finance-assemblies.ts';

const [forward,reverseMaterial,positionsOfHeader]=readFileSync(new URL('../docs/sql/finance-bom-external-v1.sql',import.meta.url),'utf8')
  .replace(/^--.*$/gm,'').split(';').map(statement=>statement.trim()).filter(Boolean);
const request=()=>({requestKey:randomUUID(),reason:'Offline synthetic query contract'});
function setup(){
  const directory=mkdtempSync(join(tmpdir(),'external-bom-'));process.env.ADMIN_PASSWORD='Synthetic-Offline-2026!';
  const store=openStore(directory),service=financeService(store),user=store.get('users','admin'),p='test';
  const ctx={actorId:user.uid,actorUid:user.uid,actorName:user.name,requestId:'mapping-fixture'};
  store.put('projects',{id:p,title:'Offline test'});
  const {id}=service.create(user,p,{...request(),snapshot:flatAssemblyFixture()},ctx);
  const get=()=>service.get(user,p,id);
  function save(changeSet:unknown[]){
    const body={...request(),revision:get().revision,effectivePeriod:range,changeSet};
    const preview=service.preview(user,p,id,body,true);
    service.save(user,p,id,{...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},ctx);
  }
  const map=(records:unknown[])=>service.saveOfflineBomMappings(user,p,id,{...request(),revision:get().revision,records},ctx);
  save([{collection:'bomMigrate',review:inventoryBom(get().snapshot).review}]);
  save(makeCommands(get().snapshot));
  const k=keys(get().snapshot);
  const pos=get().snapshot.materialBom!.assembly!.positions.find(p=>p.key==='inner-screws')!;
  save([assembly('position',pos.key,{...pos,quantity:'100'}),assembly('position','second',{...pos,key:'second',slot:'S20',quantity:'200'}),
    assembly('derive','alt-r1',{usage:k.ec})]);
  return {directory,store,service,user,ctx,p,id,get,save,map,k,db:store.db};
}
const material=(key:string,client:string)=>({kind:'material',key,external:{system:'SYN',client,part:'00000018'}});
const header=(key:string,alternative:string)=>({kind:'header',key,external:{system:'SYN',client:'100',category:'M',bom:'0000042',alternative}});
const position=(key:string,node:string,owner='bracket-r1')=>({kind:'position',key,external:{owner,node}});
const mappings=(f:ReturnType<typeof setup>)=>[material(f.k.screw,'100'),material(f.k.blank,'200'),header('bracket-r1','01'),header('alt-r1','02'),
  position('inner-screws','0010'),position('second','0020')];

test('C1 · exact external text, both clients, incomplete and conflicting material identities',()=>{
  const f=setup();
  try{
    f.map([material(f.k.screw,'100'),material(f.k.blank,'200')]);
    const scope={project:f.p,version:f.id},local=f.db.prepare(forward);
    assert.equal(local.get({...scope,material:f.k.screw})!.external_material_no,'00000018');
    const reverse=f.db.prepare(reverseMaterial),find=(client:string)=>reverse.get({...scope,system:'SYN',client,part:'00000018'})!.material_id;
    for(const [client,key] of [['100',f.k.screw],['200',f.k.blank]])assert.equal(find(client),key);
    const insert=f.db.prepare('INSERT INTO finance_bom_materials(project_id,version_id,stable_key,record) VALUES(?,?,?,?)');
    const raw=(external:unknown)=>insert.run(f.p,f.id,'other',JSON.stringify({key:'other',catalog:'offline',part:'OTHER',unit:'pieces',external}));
    assert.throws(()=>raw(material('x','100').external),/UNIQUE/);assert.throws(()=>raw({system:'SYN',part:'00000018'}),/Incomplete/);
    assert.throws(()=>raw({system:'SYN',client:'100',part:18}),/Incomplete/);
    assert.throws(()=>f.map([material(f.k.blank,'100')]),/Duplicate external/);
    assert.equal(find('200'),f.k.blank);
  }finally{f.db.close();}
});
test('C1 · migration preflight reports original conflicting values before creating any index',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('CREATE TABLE finance_bom_materials(project_id,version_id,stable_key,record)');
    const insert=db.prepare("INSERT INTO finance_bom_materials VALUES('p','v',?,?)");
    for(const key of ['original','conflict'])insert.run(key,JSON.stringify({external:material(key,'100').external}));
    insert.run('partial',JSON.stringify({external:{system:'SYN',part:'00012'}}));
    assert.throws(()=>createMappingSchema(db),(e:Error)=>['original','conflict','00000018','partial','00012'].every(s=>e.message.includes(s)));
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='index'").get()!.n,0);
  }finally{db.close();}
});
test('C2 · alternatives and repeated positions retain identity across reorder and reject cross-scope targets',()=>{
  const f=setup();
  try{
    const batch=mappings(f);f.map(batch);const rev=f.get().revision;f.map(batch);assert.equal(f.get().revision,rev);
    const db=f.db;
    const heads=db.prepare('SELECT alternative,plant FROM finance_external_header_v1 WHERE project_id=? AND case_version_id=? ORDER BY alternative').all(f.p,f.id);
    assert.deepEqual(heads.map(h=>[h.alternative,h.plant]),[['01',null],['02',null]]);
    const example=db.prepare(positionsOfHeader).all({project:f.p,version:f.id,revision:'bracket-r1'});
    assert.equal(example.length,3);assert.ok(example.every(p=>p.alternative==='01'&&p.product==='fdm20'));
    const nodes=db.prepare("SELECT position_id,child_material_id,external_node,product,market,period FROM finance_external_position_v1 WHERE project_id=? AND case_version_id=? AND alternative='01' AND mapped ORDER BY display_order,slot");
    const order=()=>nodes.all(f.p,f.id).map(r=>[r.position_id,r.external_node,r.product,r.market,r.period]);
    const before=order();assert.deepEqual(before.map(r=>r[1]).sort(),['0010','0020']);
    const reverse=db.prepare('SELECT DISTINCT position_id FROM finance_external_position_v1 WHERE project_id=? AND case_version_id=? AND revision_id=? AND external_node=?');
    assert.equal(reverse.get(f.p,f.id,'bracket-r1','0010')!.position_id,'inner-screws');
    for(const [key,index] of [[String(before[0][0]),200],[String(before[1][0]),1]] as const){
      const pos=f.get().snapshot.materialBom!.assembly!.positions.find(p=>p.key===key)!;
      f.save([assembly('position',key,{...pos,order:index})]);
    }
    assert.deepEqual(order(),before.reverse());
    assert.throws(()=>f.map([header('alt-r1','01')]),/conflicting external header/);
    assert.throws(()=>f.map([position('second','0010')]),/conflicting external position/);
    const insert=db.prepare('INSERT INTO finance_bom_external_nodes VALUES(?,?,?,?,?)');
    assert.throws(()=>insert.run(f.p,f.id,'alt-r1','second','OTHER'),/FOREIGN KEY/);
    assert.throws(()=>insert.run(f.p,f.id,'missing','second','OTHER'),/FOREIGN KEY/);
    f.store.put('projects',{id:'other',title:'Other Case'});
    const other=f.service.create(f.user,'other',{...request(),snapshot:flatAssemblyFixture()},f.ctx);
    assert.throws(()=>insert.run('other',other.id,'bracket-r1','second','OTHER'),/FOREIGN KEY/);
    assert.throws(()=>insert.run(f.p,other.id,'bracket-r1','second','OTHER'),/Read-only Case/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{f.db.close();}
});
test('C3 · no mappings required, both purchase boundaries unchanged after mapping, restore SQL and evidence',()=>{
  const f=setup(),totals=()=>{const s=f.get().snapshot;return bomWorkspace(s,calculateFinance(s)).metrics.direct;};
  const toggle=(mode:string)=>f.save([assembly('bind','ec',{usage:f.k.ec,child:'alt-r1',mode})]);
  const query="SELECT revision_id,position_id,alternative,external_node,product,market,period FROM finance_external_position_v1 WHERE project_id=? AND case_version_id=? ORDER BY revision_id,position_id,product,market,period";
  let expected:unknown,digest='';
  try{
    assert.equal(totals(),'1150.00');assert.ok(f.db.prepare(query).all(f.p,f.id).every(r=>r.external_node===null));
    toggle('buy');assert.equal(totals(),'1177.00');
    f.map(mappings(f));assert.equal(totals(),'1177.00');toggle('make');assert.equal(totals(),'1150.00');
    const v=f.get();f.service.freeze(f.user,f.p,f.id,{...request(),revision:v.revision,stateRevision:0},f.ctx);
    assert.throws(()=>f.db.prepare('DELETE FROM finance_bom_external_nodes WHERE version_id=?').run(f.id),/Read-only/);
    verifyFinanceEvidence(f.db);digest=financeDigest(f.get().snapshot);expected=f.db.prepare(query).all(f.p,f.id);
  }finally{f.db.close();}
  const root=mkdtempSync(join(tmpdir(),'mapped-recovery-')),snapshot=join(root,'backup'),restore=join(root,'restored');
  backupSnapshot(f.directory,snapshot,'C3');restoreSnapshot(snapshot,restore);
  const reopened=openStore(restore);
  try{assert.deepEqual(reopened.db.prepare(query).all(f.p,f.id),expected);verifyFinanceEvidence(reopened.db);
    assert.equal(financeDigest(financeService(reopened).get(f.user,f.p,f.id).snapshot),digest);}
  finally{reopened.db.close();}
});
