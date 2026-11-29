import {createHash} from 'node:crypto';
import {invalid} from './contracts.ts';
import {financeKey} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot} from './finance-contracts.ts';
import {capitalOrdinal,capitalRows,supportsCapital} from './finance-capital.ts';
import type {CapitalRow,TermsRecord} from './finance-capital.ts';
import {Decimal} from './finance-decimal.ts';

type Shared={kind:'shared';customer:string;contract:string|null;period:string;days:string;reference:string};
type Assignment={kind:'assignment';product:string;customer:string;contract:string|null;period:string;
  mode:'inherit'|'exception';days:string|null;legacySource:string|null;legacyDays:string|null;reference:string};
type Terms=Shared|Assignment;
type Row<T extends Terms=Terms>=FinanceInput&{conversion:{receivable:T}};
const fail=(message:string):never=>invalid('Receivable terms: '+message);
const keyOf=(kind:string,identity:string[])=>'ar:'+kind+':'+createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,32);
export const isReceivableInput=(row:FinanceInput)=>row.key.startsWith('ar:')||row.metricKey.startsWith('ar.');
export const isReceivableSource=(row:{key:string})=>row.key.startsWith('ar:');
const normalizedDays=(value:string)=>Decimal.from(value).text(8).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
const valueDays=(value:unknown):string=>{
  if(typeof value!=='string'||!/^\d{1,3}(?:\.\d{1,8})?$/.test(value)||Decimal.from(value).cmp(Decimal.from(730))>0)
    return fail('Enter receivable days from 0 to 730.');
  return normalizedDays(value);
};
const text=(value:unknown):string=>{
  if(typeof value!=='string'||!value.trim()||value.trim().length>220)return fail('Enter the contract or source evidence.');
  return value.trim();
};

export function receivableTermsIndex(s:FinanceSnapshot) {
  const rows=s.inputs.filter(isReceivableInput) as Row[];
  const order=new Map(s.periods.map(p=>[p.key,Number(p.metadata.ordinal)]));
  const newest=<T extends FinanceInput>(a:T,b:T)=>order.get(b.periodKey)!-order.get(a.periodKey)!;
  const shared=(rows.filter(row=>row.conversion.receivable.kind==='shared') as Row<Shared>[]).sort(newest);
  const assignments=(rows.filter(row=>row.conversion.receivable.kind==='assignment') as Row<Assignment>[]).sort(newest);
  const productTerms=(capitalRows(s).filter(row=>row.conversion.capital.kind==='terms') as CapitalRow<TermsRecord>[]).sort(newest);
  const archive=new Map(s.policy.rules.importFormat==='cqa-import-P05.1'?s.products.flatMap(product=>{
    const source=s.sources.find(row=>row.sheet===product.metadata.externalKey&&row.cell==='D447');
    const excel=source?.metadata.excel as {state?:string;value?:string}|undefined;
    return source&&excel?.state==='number'&&typeof excel.value==='string'?[[product.key,{key:source.key,reference:source.externalKey,days:excel.value}] as const]:[];
  }):[]);
  const date=(row:FinanceInput)=>order.get(row.periodKey)!;
  const legacy=(product:string,ordinal:number)=>{
    const term=productTerms.find(row=>row.productKey===product&&date(row)<=ordinal);
    return term?{key:term.sourceKey,days:normalizedDays(term.conversion.capital.receivableDays),reference:term.conversion.capital.reference}:archive.get(product)??null;
  };
  const defaultFor=(customer:string,contract:string|null,ordinal:number)=>{
    const active=shared.filter(row=>date(row)<=ordinal&&row.conversion.receivable.customer===customer);
    return (contract?active.find(row=>row.conversion.receivable.contract===contract):undefined)??
      active.find(row=>row.conversion.receivable.contract===null);
  };
  const at=(product:string,ordinal:number)=>{
    const assignment=assignments.find(row=>row.productKey===product&&date(row)<=ordinal);
    const prior=legacy(product,ordinal);
    const binding=assignment?.conversion.receivable;
    const base={assignment,prior};
    if(binding?.mode==='exception')return {...base,row:assignment,days:binding.days,mode:'exception' as const};
    if(binding&&binding.legacySource===(prior?.key??null)&&binding.legacyDays===(prior?.days??null)){
      const rule=defaultFor(binding.customer,binding.contract,ordinal);
      if(rule)return {...base,row:rule,days:rule.conversion.receivable.days,mode:'inherited' as const};
    }
    return {...base,row:null,days:prior?.days??null,mode:prior?'product-source' as const:'unassigned' as const};
  };
  return {shared,assignments,legacy,defaultFor,at};
}

export function applyReceivableChange(s:FinanceSnapshot,raw:unknown,selected:string[],seen:Set<string>) {
  if(!supportsCapital(s)||!raw||typeof raw!=='object'||Array.isArray(raw))return fail('Use a manufacturing forecast and a valid terms record.');
  const change=raw as Record<string,unknown>,data=change.record as Record<string,unknown>|undefined;
  const allowed=['kind','customer','contract','period','days','reference'];
  if(Object.keys(change).some(key=>!['collection','key','record'].includes(key))||!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(key=>!(data.kind==='assignment'?[...allowed,'product','mode','legacySource']:allowed).includes(key)))
    return fail('Invalid source fields.');
  const period=financeKey(data.period),ordinal=capitalOrdinal(s,period);
  if(!selected.includes(period))return fail('Effective period is outside the preview.');
  const customer=financeKey(data.customer),contract=data.contract==null||data.contract===''?null:financeKey(data.contract);
  const reference=text(data.reference),index=receivableTermsIndex(s);
  let record:Terms,productKey:string|null=null,key:string;
  if(data.kind==='shared'){
    record={kind:'shared',customer,contract,period,days:valueDays(data.days),reference};
    key=keyOf('shared',[customer,contract??'',period]);
  }else if(data.kind==='assignment'){
    productKey=financeKey(data.product);
    if(!s.products.some(row=>row.key===productKey&&row.metadata.active!==false))return fail('Choose an active product.');
    if(data.mode!=='inherit'&&data.mode!=='exception')return fail('Choose inheritance or an independent product exception.');
    const prior=index.legacy(productKey,ordinal);
    if(data.mode==='inherit'){
      if(!index.defaultFor(customer,contract,ordinal))return fail('Record applicable customer or contract terms before assigning them.');
      if((data.legacySource??null)!==(prior?.key??null))return fail('Select the verified source of the current product terms before linking it.');
    }
    record={kind:'assignment',product:productKey,customer,contract,period,mode:data.mode,
      days:data.mode==='exception'?valueDays(data.days):null,legacySource:data.mode==='inherit'?prior?.key??null:null,
      legacyDays:data.mode==='inherit'?prior?.days??null:null,reference};
    key=keyOf('assignment',[productKey,period]);
  }else return fail('Choose a customer term or product assignment.');
  const previous=s.inputs.find(row=>row.key===key) as Row|undefined;
  if(seen.has(key)||change.key!==undefined&&change.key!==key||previous&&change.key===undefined)
    return fail('Open the existing source to edit it, or select a new effective period.');
  seen.add(key);
  const sourceKey=key+':source',value={coefficient:BigInt(Decimal.from(record.days??'0').text(8).replace('.','')).toString(),scale:8};
  const row:Row={key,module:'returns',metricKey:'ar.'+record.kind,productKey,marketKey:null,lineKey:null,periodKey:period,sourceKey,value,
    valueKind:'quantity',unit:'days',currency:null,effectiveFrom:s.asOf,effectiveTo:null,conversion:{receivable:record}};
  s.inputs=s.inputs.filter(row=>row.key!==key).concat(row);
  s.sources=s.sources.filter(row=>row.key!==sourceKey).concat({key:sourceKey,owner:'returns',system:'Receivable terms',externalKey:reference,
    observation:'budget',mappingStatus:'mapped',originalUnit:'days',originalPeriod:period,fingerprint:null,sheet:null,cell:null,
    originalCurrency:null,effectiveFrom:s.asOf,effectiveTo:null,metadata:record.kind==='assignment'&&record.legacySource?{previousSource:record.legacySource}:{}});
  return {collection:'receivableTerms',key,metricKey:row.metricKey,period,sourceKey,productKey,unit:'days',currency:null,
    before:previous?.value??null,after:value,beforeLabel:previous?.conversion.receivable.days??(previous?'Inherited':null),afterLabel:record.days??'Inherited',
    customer,contract};
}

export function receivableTermsImpact(before:FinanceSnapshot,after:FinanceSnapshot,fields:{customer:string;contract:string|null;productKey:string|null;period:string}[]) {
  const old=receivableTermsIndex(before),next=receivableTermsIndex(after);
  return after.products.filter(product=>product.metadata.active!==false).flatMap(product=>after.periods.flatMap(period=>{
    const ordinal=Number(period.metadata.ordinal),a=old.at(product.key,ordinal),b=next.at(product.key,ordinal),assignment=b.assignment?.conversion.receivable;
    const included=fields.some(field=>ordinal>=capitalOrdinal(after,field.period)&&(field.productKey?field.productKey===product.key:
      assignment?.customer===field.customer&&(!field.contract||assignment.contract===field.contract)));
    if(!included)return [];
    const changed=a.days!==b.days||a.mode!==b.mode||a.row?.key!==b.row?.key;
    return changed||b.mode==='exception'||b.mode==='product-source'?[{product:product.key,period:period.key,before:a.days,after:b.days,
      mode:b.mode,changed}]:[];
  }));
}
