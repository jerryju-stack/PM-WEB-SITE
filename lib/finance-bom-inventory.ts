import {createHash} from 'node:crypto';
import {archived,businessSlug,businessInputs} from './finance-business.ts';
import {calculateFinance} from './finance-calculation.ts';
import {bomWorkspace} from './finance-bom-workspace.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import {Decimal,ONE,sum} from './finance-decimal.ts';
import {invalid} from './contracts.ts';

export type BomReview={fingerprint:string;decisions:Record<string,{material?:string;purchase?:string;select?:string;defer?:boolean;reason:string}>};
const key=(prefix:string,...values:unknown[])=>prefix+'-'+businessSlug(JSON.stringify(values));
const present=(v:unknown)=>typeof v==='string'&&v.trim()?v:null;
export const bomFingerprint=(value:unknown):string=>createHash('sha256').update(JSON.stringify(value,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)).digest('hex');

export function inventoryBom(s:FinanceSnapshot,review?:BomReview){
  const fingerprint=bomFingerprint(s);
  if(review&&(review.fingerprint!==fingerprint||!review.decisions))invalid('Review fingerprint changed. Inventory this Case again.');
  const view=bomWorkspace(s,calculateFinance(s)),sources=new Map(s.sources.map(r=>[r.key,r])),inputs=new Map(businessInputs(s).map(r=>[r.key,r]));
  const persisted=new Set(s.inputs.map(r=>r.key));
  const rows=view.lines.map(line=>{
    const anchor=inputs.get((line.quantity??line.price??line.adjustment)!.key)!,meta=anchor.conversion;
    const price=line.price&&inputs.get(line.price.key),src=sources.get((price??anchor).sourceKey)!;
    const rawPart=archived(s)&&meta.origin?present((s.sources.find(r=>r.sheet===src.sheet&&r.cell==='J'+src.cell?.match(/\d+$/)?.[0])?.metadata.excel as any)?.value):present(meta.partNumber);
    const unit=present(meta.partUnit),scheme=present(meta.partSystem)??(src.system==='p08_business_entry'?'project-catalog':null);
    const spec=present(meta.specification),supplier=present(meta.supplier),reference=src.metadata.pendingReference?null:present(src.externalKey);
    const condition=present(meta.procurementScope)??reference;
    const amount=price?.value??null,currency=price?.currency??null;
    const priceUnit=present(meta.priceUnit)??unit;
    const basis=meta.priceQuantity===undefined?'1':String(meta.priceQuantity);
    const conversion=priceUnit===unit?ONE:priceUnit==='thousand pieces'&&unit==='pieces'?Decimal.from(1000):null;
    const baseQuantity=conversion&&/^\d+(\.\d{1,12})?$/.test(basis)?conversion.mul(Decimal.from(basis)):null;
    const unitPrice=amount&&baseQuantity?.n?Decimal.from(amount).div(baseQuantity):null;
    const usage=line.usage,knownDemand=sum(usage.flatMap(u=>u.demand===null?[]:[Decimal.from(u.demand)]));
    const demand=usage.length&&usage.every(u=>u.demand!==null)?knownDemand:null;
    const rate=line.rate&&Decimal.from(line.rate);
    const purchase=demand&&unitPrice&&rate?demand.mul(unitPrice).mul(rate):null;
    const evidence=[line.quantity,line.price,line.adjustment,line.tooling].flatMap(f=>f?[{input:f.key,source:sources.get(f.source)!,stored:persisted.has(f.key)}]:[]);
    const decision=review?.decisions[anchor.key];
    if(decision&&(!present(decision.reason)||[decision.material,decision.purchase,decision.select].some(v=>v!==undefined&&!present(v))))invalid('Each review decision needs a target and business evidence.');
    return {key:anchor.key,product:line.product,market:line.market,period:line.period,group:meta.businessGroup,priceKey:price?.key??null,
      rawPart,name:present(meta.partName),unit,scheme,spec,supplier,reference,condition,currency,priceUnit,basis,amount,baseQuantity:baseQuantity?.text(12)??null,
      unitPrice:unitPrice?.exact()??null,adjustment:line.adjustment?.value??null,quantity:line.quantity?.value??null,asset:line.asset,evidence,usage,
      from:anchor.effectiveFrom,to:anchor.effectiveTo,demand:demand?.text(12)??null,knownDemand:knownDemand.text(12),purchase:purchase?.text(view.scale)??null,
      rate:line.rate,material:null as string|null,selection:null as string|null,selectedSource:null as string|null,materialReason:'',quoteReason:'',
      candidates:[] as string[],quoteCandidates:[] as string[],delta:null as string|null,decision:decision??null};
  }).sort((a,b)=>a.key.localeCompare(b.key,'en'));
  if(review&&Object.keys(review.decisions).some(k=>!rows.some(r=>r.key===k)))invalid('Unknown review source.');
  for(const r of rows){
    const related=rows.filter(o=>o.rawPart!==null&&o.rawPart===r.rawPart&&o.scheme===r.scheme);
    r.candidates=related.map(o=>o.key);
    if(r.decision?.defer){r.materialReason='Deferred by reviewer';continue;}
    if(r.decision?.material&&r.unit){r.material=key('material','review',r.decision.material==='independent'?r.key:r.decision.material,r.unit);r.materialReason=r.decision.reason;}
    else if(r.rawPart&&r.scheme&&r.unit&&related.every(o=>o.unit===r.unit&&o.spec===r.spec)){r.material=key('material',r.scheme,r.rawPart);r.materialReason='Formal part in the same catalog, compatible specification and base unit';}
    else r.materialReason='Confirm part catalog, specification and base unit';
  }
  for(const r of rows){
    const purchaseScope=r.decision?.purchase??r.condition;
    if(!r.material||!purchaseScope||!r.reference||!r.quantity){r.quoteReason='Confirm identity, usage and procurement evidence';continue;}
    const candidates=rows.filter(o=>o.material===r.material&&o.period===r.period&&
      (o.decision?.purchase??o.condition)===purchaseScope&&o.supplier===r.supplier);
    r.quoteCandidates=candidates.map(o=>o.key);
    const selected=r.decision?.select?candidates.find(o=>o.key===r.decision!.select):candidates[0];
    if(!selected?.unitPrice||(!r.decision?.select&&candidates.some(o=>o.currency!==selected.currency||
      o.from!==selected.from||o.to!==selected.to||!o.unitPrice||o.unitPrice.numerator!==selected.unitPrice!.numerator||o.unitPrice.denominator!==selected.unitPrice!.denominator))){
      r.quoteReason='Missing price, incompatible pricing unit or conflicting original quotes';continue;
    }
    if(candidates.some(o=>o.from!==r.from||o.to!==r.to)){r.quoteReason='Review overlapping validity intervals';continue;}
    r.selection=key('selection',r.material,purchaseScope,r.supplier,r.period);r.selectedSource=selected.key;
    r.quoteReason=r.decision?.reason??'Same procurement evidence, period and original unit price';
    if(r.purchase&&r.demand&&selected.currency===r.currency&&r.rate){
      const q=new Decimal(BigInt(selected.unitPrice.numerator),BigInt(selected.unitPrice.denominator));
      r.delta=q.mul(Decimal.from(r.demand)).mul(Decimal.from(r.rate)).sub(Decimal.from(r.purchase)).text(view.scale);
    }
  }
  for(const r of rows)if(r.selection&&rows.some(o=>o.selection===r.selection&&o.selectedSource!==r.selectedSource)){
    invalid('Choose one evidence row for every use of the same purchasing condition.');
  }
  const aggregates=s.inputs.filter(r=>['unit_material','cqa.cqa_full.unit_material','cqa.bom.landed_contribution'].includes(r.metricKey))
    .map(({key,sourceKey,metricKey,productKey,marketKey,periodKey,value,unit})=>({key,sourceKey,metricKey,productKey,marketKey,periodKey,value,unit}));
  return {fingerprint,kind:archived(s)?'archive':rows.length?'native':'summary',metrics:view.metrics,products:view.products,aggregates,rows,
    unresolved:rows.filter(r=>!r.material||!r.selection).length,review:{fingerprint,decisions:review?.decisions??{}}};
}

