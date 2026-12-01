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
  if(inventory.kind==='summary'&&inventory.aggregates.length)invalid('Legacy BOM retained: only aggregate cost evidence is available.');
  if(inventory.unresolved)invalid('Legacy BOM retained: '+inventory.unresolved+' source rows need review.');
  const model:MaterialBom={fingerprint:inventory.fingerprint,materials:[],quotes:[],usages:[],selections:[]};
  const prices=new Set<string>(),index=new Map(inventory.rows.map(r=>[r.key,r]));
  for(const r of inventory.rows){
    const material=r.material!,selection=r.selection!,chosen=index.get(r.selectedSource!)!;
    const source=r.evidence.find(e=>e.input===r.key)!.source.key;
    if(!model.materials.some(m=>m.key===material)){
      const official=inventory.rows.find(o=>o.rawPart&&o.scheme&&'material-'+businessSlug(JSON.stringify([o.scheme,o.rawPart]))===material)??r;
      model.materials.push({key:material,catalog:official.decision?.material&&!official.decision.material.startsWith('material-')?'review-'+material:official.scheme??'review',
        part:official.rawPart,name:official.name,spec:official.spec,unit:r.unit!,external:null});
    }
    if(r.pendingPrice){
      model.usages.push({key:r.key,product:r.product,market:r.market,period:r.period,parentMaterial:null,material,selection:null,
        priceKey:r.key.replace(':part_quantity:',':part_price:'),source,reason:r.quoteReason});
      continue;
    }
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
  const reselect=change.collection==='bomSelect';
  if(Object.keys(change).some(k=>!['collection','key','periodKey',...(reselect?['quote']:['value','currency'])].includes(k)))invalid('Unknown purchase quote field.');
  const model=s.materialBom,selection=model?.selections.find(sel=>sel.key===change.key);
  if(!model||!selection||change.periodKey!==selection.period||!periods.includes(selection.period))return invalid('Case selection outside the requested period.');
  const previous=model.quotes.find(r=>r.key===selection.quote)!;
  let next=previous;
  if(reselect){
    const target=model.quotes.find(q=>q.key===change.quote&&q.material===selection.material&&q.condition===selection.condition&&q.period===selection.period);
    if(!target||target.key===previous.key)return invalid('Choose another applicable quote revision in this Case.');
    next=target;
  }else{
    const amount=fixedDecimal(change.value),currency=String(change.currency??previous.currency);
    if(Decimal.from(amount).n<0n||!Object.hasOwn(s.policy.currencyScales,currency)||!businessFx(s,currency,selection.period))invalid('Invalid purchase amount or Case FX.');
    const revision=1+Math.max(...model.quotes.filter(r=>r.series===previous.series).map(r=>r.revision));
    next={...previous,key:previous.series+'-'+revision,amount,currency,revision};model.quotes.push(next);
  }
  selection.quote=next.key;
  return {key:selection.key,collection:change.collection,metricKey:'p08.part_price',sourceKey:next.source,unit:next.priceUnit,
    period:selection.period,beforeCurrency:previous.currency,currency:next.currency,before:previous.amount,after:next.amount,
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

export function supplyMaterialQuote(s:FinanceSnapshot,change:Record<string,unknown>,periods:string[]){
  const model=s.materialBom,use=model?.usages.find(u=>u.key===change.key);
  if(!model||!use||use.selection!==null||change.periodKey!==use.period||!periods.includes(use.period))return invalid('Choose an unpriced material usage in this Case.');
  if(Object.keys(change).some(k=>!['collection','key','periodKey','value','currency','reference','basis'].includes(k)))invalid('Unknown purchase quote field.');
  const reference=typeof change.reference==='string'?change.reference.trim():'',currency=String(change.currency),amount=fixedDecimal(change.value),basis=String(change.basis??'1');
  if(!reference||reference.length>200||!Object.hasOwn(s.policy.currencyScales,currency)||!businessFx(s,currency,use.period)||
    Decimal.from(amount).n<0n||!/^\d{1,20}(\.\d{1,12})?$/.test(basis)||Decimal.from(basis).n<=0n)invalid('Enter a quote reference, currency, positive base quantity and nonnegative amount.');
  const anchor=s.inputs.find(r=>r.key===use.key)!,material=model.materials.find(m=>m.key===use.material)!,supplier=String(anchor.conversion.supplier??'')||null;
  const condition=JSON.stringify([anchor.conversion.procurementScope??reference,supplier]);
  const existing=model.selections.find(sel=>sel.material===use.material&&sel.condition===condition&&sel.period===use.period);
  if(existing){
    const q=model.quotes.find(q=>q.key===existing.quote)!;
    if(q.currency!==currency||Decimal.from(q.amount).div(Decimal.from(q.baseQuantity)).cmp(Decimal.from(amount).div(Decimal.from(basis)))!==0||
      s.sources.find(src=>src.key===q.source)?.externalKey!==reference)invalid('Conflicting quote for this condition. Review the existing quote.');
    use.selection=existing.key;
  }else{
    const series='quote-'+businessSlug(use.key),selection='selection-'+businessSlug(use.key),source='p08-entry:'+businessSlug('quote:'+use.key);
    const evidence=s.sources.find(r=>r.key===use.source)!;
    s.sources.push({...evidence,key:source,system:'p08_business_entry',externalKey:reference,sheet:null,cell:null,fingerprint:null,
      originalCurrency:currency,originalUnit:material.unit,metadata:{usage:use.key}});
    model.quotes.push({key:series+'-1',series,revision:1,material:use.material,condition,period:use.period,supplier,source,currency,amount,basis,
      priceUnit:material.unit,baseQuantity:basis,from:anchor.effectiveFrom,to:anchor.effectiveTo});
    model.selections.push({key:selection,material:use.material,condition,period:use.period,quote:series+'-1'});use.selection=selection;
  }
  return {collection:'bomSupply',key:use.selection,metricKey:'p08.part_price',period:use.period,productKey:use.product,currency,
    before:null,after:amount,relatedKeys:[use.priceKey]};
}

export function registerNewMaterial(s:FinanceSnapshot,rows:BusinessInput[]){
  const model=s.materialBom!,anchor=rows.find(r=>r.metricKey==='p08.part_quantity')!,meta=anchor.conversion;
  const part=String(meta.partNumber),unit=meta.partUnit;
  if(typeof unit!=='string'||!unit||model.materials.some(m=>m.part===part))invalid('Select the existing material and quote, or supply a new part and base unit.');
  const catalog=String(meta.partSystem??'project-catalog'),material='material-'+businessSlug(JSON.stringify([catalog,part]));
  model.materials.push({key:material,catalog,part,name:String(meta.partName??'')||null,spec:String(meta.specification??'')||null,unit:String(unit),external:null});
  for(const price of rows.filter(r=>r.metricKey==='p08.part_price')){
    const quantity=rows.find(r=>r.periodKey===price.periodKey&&r.metricKey==='p08.part_quantity')!,source=s.sources.find(r=>r.key===price.sourceKey)!;
    const condition=JSON.stringify([meta.procurementScope??source.externalKey,meta.supplier??null]),series='quote-'+businessSlug(price.key),quote=series+'-1',selection='selection-'+businessSlug(price.key);
    model.quotes.push({key:quote,series,revision:1,material,condition,period:price.periodKey,supplier:String(meta.supplier??'')||null,source:source.key,
      currency:price.currency!,amount:price.value,basis:'1',baseQuantity:'1',priceUnit:String(unit),from:price.effectiveFrom,to:price.effectiveTo});
    model.selections.push({key:selection,material,condition,period:price.periodKey,quote});
    model.usages.push({key:quantity.key,material,parentMaterial:null,product:price.productKey!,market:price.marketKey,period:price.periodKey,
      selection,priceKey:price.key,source:source.key,reason:source.externalKey});
    s.inputs=s.inputs.filter(r=>r!==price);
  }
}
