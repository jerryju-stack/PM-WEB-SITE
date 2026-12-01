import type {AssemblyResult} from './finance-assembly-expansion.ts';
import type {MaterialBom} from './finance-bom-model.ts';
import {Decimal,ZERO,sum} from './finance-decimal.ts';

export type AssemblyScope={product:string;market:string|null;period:string;volume:Decimal|null;result:AssemblyResult};
const number=(n:Decimal|null)=>n?.text(12).replace(/\.?0+$/,'')??null;
const times=(q:Decimal|null,volume:Decimal|null)=>volume?.n===0n?ZERO:q&&volume?q.mul(volume):null;
const complete=(values:(Decimal|null)[])=>values.some(v=>v===null)?null:sum(values as Decimal[]);
export function assemblyView(model:MaterialBom,scopes:AssemblyScope[],scale:number){
  const paths=scopes.flatMap(({product,market,period,volume,result})=>result.paths.map(p=>({
    product,market,period,root:p.root,position:p.position,slots:p.slots,material:p.material,mode:p.mode,child:p.child,
    source:p.source,selection:p.selection,quote:p.quote,issue:p.issue,charged:p.purchased,
    engineering:times(p.quantity,volume),procurement:p.purchased?times(p.quantity,volume):ZERO,
    purchase:times(p.purchase,volume),direct:times(p.direct,volume),parent:times(p.parentQuantity,volume),perPiece:p.direct
  })));
  const grouped=new Map<string,typeof paths>();
  for(const p of paths){const list=grouped.get(p.material)??[];list.push(p);grouped.set(p.material,list);}
  const materials=model.materials.map(m=>{
    const rows=grouped.get(m.key)??[],purchase=rows.map(r=>r.purchase),direct=rows.map(r=>r.direct);
    return {key:m.key,part:m.part??m.key,unit:m.unit,demand:number(complete(rows.map(r=>r.engineering))),
      procurement:number(complete(rows.map(r=>r.procurement))),purchase:complete(purchase)?.text(scale)??null,direct:complete(direct)?.text(scale)??null,
      knownPurchase:sum(purchase.flatMap(v=>v?[v]:[])).text(scale),knownDirect:sum(direct.flatMap(v=>v?[v]:[])).text(scale),
      priceCount:new Set(rows.filter(r=>r.charged&&r.selection).map(r=>r.selection)).size,
      issues:[...new Set(rows.flatMap(r=>r.issue?[r.issue]:[]))],roots:[...new Set(rows.map(r=>r.root))]};
  });
  const purchase=paths.map(p=>p.purchase);
  const costs=scopes.map(({product,market,period,volume,result})=>({product,market,period,volume:number(volume),
    direct:times(result.direct,volume)?.text(scale)??null}));
  return {materials,costs,purchase:complete(purchase)?.text(scale)??null,paths:paths.map(p=>({...p,engineering:number(p.engineering),procurement:number(p.procurement),
    parent:number(p.parent),purchase:p.purchase?.text(scale)??null,direct:p.direct?.text(scale)??null,perPiece:number(p.perPiece)}))};
}
