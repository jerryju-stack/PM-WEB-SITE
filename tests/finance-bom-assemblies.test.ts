import {test} from 'node:test';
import assert from 'node:assert/strict';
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
