import {bomScenario,bomPeriod,bomFixed} from './finance-bom.ts';
import {addBusinessRecord} from '../../lib/finance-business.ts';
import {inventoryBom} from '../../lib/finance-bom-inventory.ts';
import {applyFinanceChanges} from '../../lib/finance-preview.ts';
import type {FinanceSnapshot} from '../../lib/finance-contracts.ts';

export const period=bomPeriod,range={from:period,to:period};
export const apply=(s:FinanceSnapshot,...commands:unknown[])=>applyFinanceChanges(s,commands,range).candidate;
export const assembly=(action:string,key:string,fields:Record<string,unknown>={})=>({collection:'bomAssembly',action,key,periodKey:period,...fields});
export function flatAssemblyFixture(){
  const s=bomScenario();
  s.name='FDM + EC · shared bracket';
  s.inputs=s.inputs.filter(i=>i.module!=='bom'||!i.metricKey.startsWith('p08.'));
  for(const [product,volume] of [['fdm20','100'],['ec20','50']]){
    s.inputs.find(i=>i.productKey===product&&i.metricKey==='p08.vehicles')!.value=bomFixed(volume);
    for(const [part,count,price,adjustment] of [['BRACKET',product==='fdm20'?'2':'1','4','0.10'],
      ['SCREW',product==='fdm20'?'4':'2','0.5','0.02'],...(product==='fdm20'?[['BLANK','2','2','0']]:[])]){
      addBusinessRecord(s,{collection:'business',recordType:'bom',productKey:product,marketKey:null,reference:'Fixture PO '+part,
        partNumber:part,partUnit:'pieces',supplier:'Fixture supplier',currency:'CNY',assetKey:'tool-'+part,toolingCurrency:'CNY',
        values:{part_quantity:bomFixed(count),part_price:bomFixed(price),landed_adjustment:bomFixed(adjustment),
          ...(product==='fdm20'?{tooling:bomFixed(part==='SCREW'?'150':'0',2)}:{})}},[period]);
    }
  }
  return s;
}
export const migrate=(s:FinanceSnapshot)=>apply(s,{collection:'bomMigrate',review:inventoryBom(s).review});
export function keys(s:FinanceSnapshot){
  const m=s.materialBom!;
  const material=(part:string)=>m.materials.find(m=>m.part===part)!.key;
  const use=(part:string,prod:string)=>m.usages.find(u=>u.material===material(part)&&u.product===prod)!.key;
  return {fdm:use('BRACKET','fdm20'),ec:use('BRACKET','ec20'),screw:material('SCREW'),bracket:material('BRACKET'),blank:material('BLANK'),
    sel:m.selections.find(sel=>sel.material===material('SCREW'))!,use};
}
export function makeCommands(s:FinanceSnapshot){
  const k=keys(s);
  return [assembly('create','bracket-r1',{usage:k.fdm,base:'100',mode:'make',move:[k.use('BLANK','fdm20')]}),
    assembly('position','inner-screws',{owner:'bracket-r1',material:k.screw,slot:'S10',order:10,quantity:'300',unit:'pieces',
      condition:k.sel.condition,adjustment:'0.02',mode:'buy',asset:'tool-SCREW'}),
    assembly('bind','ec-binding',{usage:k.ec,child:'bracket-r1',mode:'make'})];
}
export const madeFixture=()=>{const s=migrate(flatAssemblyFixture());return apply(s,...makeCommands(s));};
export const mixedFixture=(s=madeFixture())=>apply(s,assembly('bind','ec-binding',{usage:keys(s).ec,child:'bracket-r1',mode:'buy'}));
