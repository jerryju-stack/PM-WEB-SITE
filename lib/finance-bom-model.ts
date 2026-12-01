import {validateBomMappings} from './finance-bom-mappings.ts';
import {validateAssemblies,type AssemblyBom} from './finance-assembly-model.ts';
import {invalid} from './contracts.ts';
import {createHash} from 'node:crypto';
import type {FinanceSnapshot,FixedDecimal} from './finance-contracts.ts';
import {financeKey,fixedDecimal} from './finance-contracts.ts';
import {Decimal} from './finance-decimal.ts';
import type {BusinessInput} from './finance-business.ts';

export type Material={key:string;catalog:string;part:string|null;name:string|null;spec:string|null;unit:string;external:{system:string;client:string;part:string}|null};
export type PurchaseQuote={key:string;series:string;revision:number;material:string;condition:string;period:string;supplier:string|null;
  source:string;currency:string;amount:FixedDecimal;basis:string;priceUnit:string;baseQuantity:string;from:string;to:string|null};
export type Selection={key:string;material:string;condition:string;period:string;quote:string};
export type Usage={key:string;material:string;parentMaterial:string|null;product:string;market:string|null;period:string;
  selection:string|null;priceKey:string;source:string;reason:string};
export type MaterialBom={fingerprint:string;materials:Material[];quotes:PurchaseQuote[];selections:Selection[];usages:Usage[];assembly?:AssemblyBom};

export const bomFingerprint=(value:unknown):string=>createHash('sha256').update(JSON.stringify(value,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)).digest('hex');

export function validateMaterialBom(s:FinanceSnapshot,model:MaterialBom){
  if(!model||!/^[a-f\d]{64}$/.test(model.fingerprint))invalid('Invalid BOM migration fingerprint.');
  for(const rows of [model.materials,model.quotes,model.selections,model.usages]){
    if(!Array.isArray(rows)||rows.length>50000)invalid('Invalid material BOM records.');
    const seen=new Set<string>();
    for(const r of rows){financeKey(r.key);if(seen.has(r.key))invalid('Duplicate material BOM key.');seen.add(r.key);}
    rows.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  }
  const materials=new Map(model.materials.map(r=>[r.key,r])),quotes=new Map(model.quotes.map(r=>[r.key,r])),selections=new Map(model.selections.map(r=>[r.key,r]));
  const sources=new Set(s.sources.map(r=>r.key)),periods=new Set(s.periods.map(r=>r.key)),inputs=new Map(s.inputs.map(r=>[r.key,r]));
  for(const m of materials.values())if(!m.catalog||!m.unit)invalid('Material catalog and unit required.');
  for(const q of quotes.values()){
    if(!materials.has(q.material)||!periods.has(q.period)||!sources.has(q.source)||!q.condition||!Object.hasOwn(s.policy.currencyScales,q.currency)||
      !/^\d+(\.\d{1,12})?$/.test(q.baseQuantity)||Decimal.from(q.baseQuantity).n<=0n||Decimal.from(fixedDecimal(q.amount)).n<0n||
      !Number.isSafeInteger(q.revision)||q.revision<1||!q.from||q.to!==null&&q.to<q.from)invalid('Invalid material quote or pricing basis.');
  }
  const scopes=new Set<string>();
  for(const sel of selections.values()){
    const q=quotes.get(sel.quote),scope=JSON.stringify([sel.material,sel.condition,sel.period]);
    if(!q||q.material!==sel.material||q.condition!==sel.condition||q.period!==sel.period||scopes.has(scope))invalid('Invalid or duplicate Case quote selection.');
    scopes.add(scope);
  }
  const priceKeys=new Set<string>();
  for(const u of model.usages){
    const row=inputs.get(u.key),sel=u.selection===null?null:selections.get(u.selection),q=sel&&quotes.get(sel.quote);
    if(!row||row.metricKey!=='p08.part_quantity'||row.productKey!==u.product||row.marketKey!==u.market||row.periodKey!==u.period||
      !sources.has(u.source)||!materials.has(u.material)||u.selection!==null&&(!sel||sel.material!==u.material||sel.period!==u.period)||
      q&&(q.from>row.effectiveFrom||q.to!==null&&(row.effectiveTo===null||q.to<row.effectiveTo))||
      inputs.has(u.priceKey)||priceKeys.has(u.priceKey))invalid('Invalid material usage or effective selection.');
    priceKeys.add(u.priceKey);
  }
  const usageKeys=new Set(model.usages.map(r=>r.key));
  if(s.inputs.some(r=>r.metricKey==='p08.part_price'||r.metricKey==='p08.part_quantity'&&!usageKeys.has(r.key)))invalid('Use material BOM commands to change these rows.');
  if(model.assembly!==undefined)validateAssemblies(s,model);
  validateBomMappings(model);
  return model;
}

const projectedPrices=new WeakMap<BusinessInput,Decimal>();
export function selectedPriceRows(s:FinanceSnapshot,stored:BusinessInput[]):BusinessInput[]{
  if(!s.materialBom)return stored;
  const model=s.materialBom,quotes=new Map(model.quotes.map(r=>[r.key,r])),selections=new Map(model.selections.map(r=>[r.key,r]));
  const anchors=new Map(stored.map(r=>[r.key,r]));
  const projected=model.usages.flatMap(u=>{
    const anchor=anchors.get(u.key),sel=u.selection&&selections.get(u.selection),q=sel&&quotes.get(sel.quote);
    if(!anchor||!q||!sel)return [];
    const unit=Decimal.from(q.amount).div(Decimal.from(q.baseQuantity));
    const price:BusinessInput={...anchor,key:u.priceKey,metricKey:'p08.part_price',currency:q.currency,sourceKey:q.source,
      unit:q.currency+'/part',valueKind:'unit_price' as const,value:{coefficient:BigInt(unit.text(12).replace('.','')).toString(),scale:12},
      conversion:{...anchor.conversion,businessField:'part_price' as const,selectionKey:sel.key,quoteAmount:q.amount,
        baseQuantity:q.baseQuantity,referenceOnly:true}};
    projectedPrices.set(price,unit);
    return [price];
  });
  return [...stored,...projected];
}
export const originalUnitPrice=(row:BusinessInput)=>projectedPrices.get(row)??Decimal.from(row.value);
