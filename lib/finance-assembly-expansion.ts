import {invalid} from './contracts.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import {caseFinanceRate} from './finance-fx.ts';
import type {AssemblyPosition} from './finance-assembly-model.ts';
import {Decimal,ONE,ZERO,sum} from './finance-decimal.ts';

export type AssemblyPath={root:string;position:string|null;slots:string[];material:string;child:string|null;mode:'make'|'buy';
  source:string;selection:string|null;quote:string|null;quantity:Decimal|null;parentQuantity:Decimal|null;
  purchased:boolean;subtree:Decimal|null;purchase:Decimal|null;direct:Decimal|null;costIssue:string|null;issue:string|null};
const key=(...values:(string|null)[])=>JSON.stringify(values);
export function assemblyExpansion(s:FinanceSnapshot,basis=s,targetCurrency=basis.currency){
  const bom=s.materialBom,a=bom?.assembly;
  if(!bom||!a)return null;
  const byKey=<T extends {key:string}>(rows:T[])=>new Map(rows.map(r=>[r.key,r]));
  const inputs=byKey(s.inputs),materials=byKey(bom.materials),quotes=byKey(bom.quotes),selections=byKey(bom.selections),revisions=byKey(a.revisions);
  const conditions=new Map(bom.selections.map(r=>[key(r.material,r.period,r.condition),r]));
  const roots=new Map<string,typeof bom.usages>();
  for(const u of bom.usages){
    const scope=key(u.product,u.period,u.market),list=roots.get(scope)??[];list.push(u);roots.set(scope,list);
  }
  const bindings=new Map(a.bindings.map(b=>[key(b.usage,b.market),b]));
  const positions=new Map<string,AssemblyPosition[]>();
  for(const p of [...a.positions].sort((a,b)=>a.order-b.order||a.slot.localeCompare(b.slot))){
    const items=positions.get(p.owner)??[];items.push(p);positions.set(p.owner,items);
  }
  const group=(i:FinanceSnapshot['inputs'][number])=>key(i.productKey,i.marketKey,i.periodKey,String(i.conversion.businessGroup));
  const adjustments=new Map(s.inputs.filter(i=>i.metricKey==='p08.landed_adjustment').map(i=>[group(i),i]));
  const rates=new Map<string,Decimal|null>();
  function rate(currency:string,period:string){
    const k=key(currency,period);
    if(!rates.has(k))rates.set(k,caseFinanceRate(basis,currency,targetCurrency,period));
    return rates.get(k)??null;
  }
  let visited=0;
  return (product:string,market:string|null,period:string)=>{
    const paths:AssemblyPath[]=[];
    const converted=(amount:Decimal,code:string)=>{const fx=rate(code,period);return fx?amount.mul(fx):null;};
    const shared=roots.get(key(product,period,null))??[],specific=market?roots.get(key(product,period,market))??[]:[];
    for(const u of [...shared,...specific]){
      const anchor=inputs.get(u.key)!,binding=bindings.get(key(u.key,market))??bindings.get(key(u.key,null));
      const rootSel=u.selection?selections.get(u.selection):null;
      function walk(material:string,child:string|null,mode:'make'|'buy',qty:Decimal|null,parent:Decimal|null,
        purchasable:boolean,adjustment:Decimal|null,pos:AssemblyPosition|null,slots:string[]):Decimal|null{
        if(++visited>150000||slots.length>64)invalid('Assembly expansion limit at '+[product,market,period,u.key,...slots].join(' / '));
        const purchased=purchasable&&mode==='buy',revision=child?revisions.get(child):null;
        const children=revision?positions.get(revision.key)??[]:[];
        const condition=binding?.condition??pos?.condition;
        const sel=condition?conditions.get(key(material,period,condition)):pos?null:rootSel;
        const q=sel&&quotes.get(sel.quote);
        const valid=q&&q.from<=anchor.effectiveFrom&&(q.to===null||anchor.effectiveTo!==null&&q.to>=anchor.effectiveTo);
        const fx=valid?rate(q.currency,period):null;
        const unit=valid&&fx?Decimal.from(q.amount).div(Decimal.from(q.baseQuantity)).mul(fx):null;
        const landed=unit&&adjustment?unit.add(adjustment):null;
        const missingStructure=!children.length&&(mode==='make'||!!child||!pos&&!!binding);
        const costIssue=purchased?(!qty?'Missing unit conversion':!q?'Missing quote for purchase condition':!valid?'Quote outside effective scope':
          !fx?'Missing quote FX':!landed?'Missing landed adjustment or FX':landed.n<0n?'Invalid landed cost':null):
          purchasable&&mode==='make'&&!children.length?'Missing make structure':null;
        const path:AssemblyPath={root:u.key,position:pos?.key??null,slots,material,child,mode,quantity:qty,parentQuantity:parent,purchased,
          subtree:null,source:pos?.source??u.source,selection:sel?.key??null,quote:q?.key??null,
          purchase:purchased?(qty&&unit?qty.mul(unit):null):costIssue?null:ZERO,direct:purchased?(qty&&landed&&!costIssue?qty.mul(landed):null):costIssue?null:ZERO,
          costIssue,issue:costIssue??(!qty?'Missing unit conversion':missingStructure?'Internal structure unavailable':null)};
        paths.push(path);
        let subtotal=path.direct;
        for(const p of children){
          const factor=p.unit===materials.get(p.material)!.unit?ONE:p.factor?Decimal.from(p.factor):null;
          const quantity=qty&&factor?qty.mul(Decimal.from(p.quantity)).mul(factor).div(Decimal.from(revision!.base)):null;
          const childCost=walk(p.material,p.child,p.mode,quantity,qty,purchasable&&!purchased,converted(Decimal.from(p.adjustment),p.adjustmentCurrency??s.currency),p,[...slots,revision!.key+'/'+p.slot]);
          subtotal=subtotal&&childCost?subtotal.add(childCost):null;
        }
        path.subtree=subtotal;
        return subtotal;
      }
      const landing=adjustments.get(group(anchor));
      walk(u.material,binding?.child??null,binding?.mode??'buy',Decimal.from(anchor.value),ONE,true,landing?converted(Decimal.from(landing.value),landing.currency??s.currency):null,null,[]);
    }
    const known=sum(paths.flatMap(p=>p.direct?[p.direct]:[]));
    return {paths,known,direct:paths.length&&paths.every(p=>p.direct!==null)?known:null};
  };
}
export type AssemblyResult=ReturnType<NonNullable<ReturnType<typeof assemblyExpansion>>>;
