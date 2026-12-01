import {invalid} from './contracts.ts';
import {inventoryBom} from './finance-bom-inventory.ts';
import type {BomReview} from './finance-bom-inventory.ts';
import {addBusinessRecord,archived,businessFx,businessSlug} from './finance-business.ts';
import {financeKey,fixedDecimal} from './finance-contracts.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import type {MaterialBom} from './finance-bom-model.ts';
import type {BusinessInput} from './finance-business.ts';
import {Decimal} from './finance-decimal.ts';

export function migrateMaterialBom(s:FinanceSnapshot,review:BomReview){
  if(s.materialBom){
    if(review?.fingerprint!==s.materialBom.fingerprint)invalid('Already migrated from a different inventory.');
    return;
  }
  if(!review||archived(s)||s.policy.rules.model!=='manufacturing')invalid('A reviewed native manufacturing draft is required.');
  const inventory=inventoryBom(s,review);
  if(inventory.unresolved)invalid('Legacy BOM retained: '+inventory.unresolved+' source rows need review.',409);
  const model:MaterialBom={fingerprint:inventory.fingerprint,materials:[],quotes:[],usages:[],selections:[]};
  const prices=new Set<string>(),index=new Map(inventory.rows.map(r=>[r.key,r]));
  for(const r of inventory.rows){
    const material=r.material!,selection=r.selection!,chosen=index.get(r.selectedSource!)!;
    const source=r.evidence.find(e=>e.input===r.key)!.source.key;
    if(!model.materials.some(m=>m.key===material))model.materials.push({key:material,
      catalog:r.decision?.material?'review-'+material:r.scheme!,part:r.rawPart,name:r.name,spec:r.spec,unit:r.unit!,external:null});
    if(!model.selections.some(q=>q.key===selection)){
      const condition=JSON.stringify([r.decision?.purchase??r.condition,r.supplier]);
      const series='quote-'+businessSlug(selection),quote=series+'-1';
      model.quotes.push({key:quote,series,revision:1,material,condition,period:r.period,supplier:chosen.supplier,
        source:chosen.evidence.find(e=>e.input===chosen.priceKey)!.source.key,currency:chosen.currency!,amount:chosen.amount!,
        basis:chosen.basis,priceUnit:chosen.priceUnit!,baseQuantity:chosen.baseQuantity!,from:chosen.from,to:chosen.to});
      model.selections.push({key:selection,material,condition,period:r.period,quote});
    }
    const priceKey=r.priceKey??r.key.replace(':part_quantity:',':part_price:');
    model.usages.push({key:r.key,product:r.product,market:r.market,period:r.period,parentMaterial:null,material,selection,
      priceKey,source,reason:r.decision?.reason??r.quoteReason});
    prices.add(priceKey);
  }
  s.inputs=s.inputs.filter(row=>!prices.has(row.key));s.materialBom=model;
}

export function changeMaterialQuote(s:FinanceSnapshot,change:Record<string,unknown>,periods:string[]){
  if(Object.keys(change).some(k=>!['collection','key','value','currency','periodKey'].includes(k)))invalid('Unknown purchase quote field.');
  const model=s.materialBom,selection=model?.selections.find(sel=>sel.key===change.key);
  if(!model||!selection||change.periodKey!==selection.period||!periods.includes(selection.period))return invalid('Case selection outside the requested period.');
  const previous=model.quotes.find(r=>r.key===selection.quote)!,amount=fixedDecimal(change.value),currency=String(change.currency??previous.currency);
  if(Decimal.from(amount).n<0n||!Object.hasOwn(s.policy.currencyScales,currency)||!businessFx(s,currency,selection.period))invalid('Invalid purchase amount or Case FX.');
  const revision=1+Math.max(...model.quotes.filter(r=>r.series===previous.series).map(r=>r.revision));
  const next={...previous,key:previous.series+'-'+revision,amount,currency,revision};
  model.quotes.push(next);selection.quote=next.key;
  return {key:selection.key,collection:'bomQuote',metricKey:'p08.part_price',sourceKey:next.source,unit:next.priceUnit,
    period:selection.period,beforeCurrency:previous.currency,currency,before:previous.amount,after:amount,
    relatedKeys:model.usages.filter(r=>r.selection===selection.key).map(r=>r.priceKey)};
}

export function addMaterialUsage(s:FinanceSnapshot,change:Record<string,unknown>,period:string){
  const model=s.materialBom;
  if(!model||Object.keys(change).some(k=>!['collection','selection','productKey','marketKey','periodKey','position','quantity','adjustment','assetKey'].includes(k)))return invalid('Choose a Case material quote and BOM position.');
  const selection=model.selections.find(sel=>sel.key===change.selection&&sel.period===period);
  if(!selection)return invalid('Selected quote is outside this Case or period.');
  const quote=model.quotes.find(q=>q.key===selection.quote)!,m=model.materials.find(m=>m.key===selection.material)!;
  const position=financeKey(change.position);
  const rows=addBusinessRecord(s,{collection:'business',recordType:'bom',position,productKey:change.productKey,marketKey:change.marketKey,
    partNumber:m.part??m.key,partName:m.name??'',partUnit:m.unit,supplier:quote.supplier??'',reference:s.sources.find(r=>r.key===quote.source)!.externalKey,
    currency:quote.currency,...(change.assetKey?{assetKey:change.assetKey}:{}),
    values:{part_quantity:change.quantity,part_price:quote.amount,landed_adjustment:change.adjustment}},[period]);
  const anchor=rows.find(r=>r.metricKey==='p08.part_quantity')!,price=rows.find(r=>r.metricKey==='p08.part_price')!;
  model.usages.push({key:anchor.key,material:m.key,parentMaterial:null,product:anchor.productKey!,market:anchor.marketKey,period,
    selection:selection.key,priceKey:price.key,source:anchor.sourceKey,reason:'Selected existing quote at '+position});
  s.inputs=s.inputs.filter(r=>r!==price);
  return rows.filter(r=>r!==price);
}

export function registerNewMaterial(s:FinanceSnapshot,rows:BusinessInput[]){
  const model=s.materialBom!,anchor=rows.find(r=>r.metricKey==='p08.part_quantity')!,meta=anchor.conversion;
  const part=String(meta.partNumber),unit=meta.partUnit;
  if(typeof unit!=='string'||!unit||model.materials.some(m=>m.part===part))invalid('Select the existing material and quote, or supply a new part and base unit.');
  const material='material-'+businessSlug(JSON.stringify(['project-catalog',part]));
  model.materials.push({key:material,catalog:'project-catalog',part,name:String(meta.partName??'')||null,spec:null,unit:String(unit),external:null});
  for(const price of rows.filter(r=>r.metricKey==='p08.part_price')){
    const quantity=rows.find(r=>r.periodKey===price.periodKey&&r.metricKey==='p08.part_quantity')!,source=s.sources.find(r=>r.key===price.sourceKey)!;
    const condition=JSON.stringify([source.externalKey,meta.supplier??null]),series='quote-'+businessSlug(price.key),quote=series+'-1',selection='selection-'+businessSlug(price.key);
    model.quotes.push({key:quote,series,revision:1,material,condition,period:price.periodKey,supplier:String(meta.supplier??'')||null,source:source.key,
      currency:price.currency!,amount:price.value,basis:'1',baseQuantity:'1',priceUnit:String(unit),from:price.effectiveFrom,to:price.effectiveTo});
    model.selections.push({key:selection,material,condition,period:price.periodKey,quote});
    model.usages.push({key:quantity.key,material,parentMaterial:null,product:price.productKey!,market:price.marketKey,period:price.periodKey,
      selection,priceKey:price.key,source:source.key,reason:source.externalKey});
    s.inputs=s.inputs.filter(r=>r!==price);
  }
}

