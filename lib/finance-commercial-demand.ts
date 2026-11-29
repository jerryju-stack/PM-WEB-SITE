import {archived,businessSlug} from './finance-business.ts';
import {financeKey,fixedDecimal,sharedDemandMetric} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot,FinanceSource,FixedDecimal} from './finance-contracts.ts';
import {Decimal} from './finance-decimal.ts';
import {invalid} from './contracts.ts';

export type CommercialScopeCommand={collection:'commercialScope';dimension:'products'|'markets';key:string;label:string};
export type CommercialDemandCommand={collection:'commercialDemand';key:string;marketKey:string;periodKey:string;
  vehicle:string;reference:string;value:FixedDecimal};

const fold=(text:string)=>text.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();

function text(value:unknown,limit:number,label:string) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>limit)return invalid('Enter '+label+'.');
  return value.trim();
}

function native(s:FinanceSnapshot) {
  if(archived(s)||s.policy.rules.model!=='manufacturing')invalid('Use a native manufacturing draft to maintain commercial setup.');
}

export function applyCommercialScopes(s:FinanceSnapshot,commands:Record<string,unknown>[]) {
  native(s);
  return commands.map(command=>{
    const {collection,dimension,key,label}=command;
    if(Object.keys(command).length!==4||collection!=='commercialScope'||(dimension!=='products'&&dimension!=='markets'))
      return invalid('Choose a product or market to create.');
    const name=text(label,120,dimension==='products'?'a product name':'a market name');
    const id=financeKey(key);
    if(s[dimension].some(item=>item.key===id||fold(item.label)===fold(name)))
      invalid('A '+(dimension==='products'?'product':'market')+' with this name or key already exists. Select the saved item.');
    const item={key:id,label:name,metadata:dimension==='products'?{active:true}:{}};
    s[dimension].push(item);
    return {collection:dimension,key:id,before:null,after:item};
  });
}

export function applyCommercialDemands(s:FinanceSnapshot,commands:Record<string,unknown>[],periods:string[]) {
  native(s);
  const seen=new Set<string>();
  return commands.map(command=>{
    const allowed=['collection','key','marketKey','periodKey','vehicle','reference','value'];
    if(Object.keys(command).some(key=>!allowed.includes(key))||command.collection!=='commercialDemand')
      invalid('Enter a shared vehicle demand record.');
    const key=financeKey(command.key),marketKey=financeKey(command.marketKey),periodKey=financeKey(command.periodKey);
    if(!key.startsWith('demand-')||seen.has(key))invalid('Duplicate or invalid shared demand key.');
    seen.add(key);
    if(!periods.includes(periodKey)||!s.periods.some(p=>p.key===periodKey&&Number(p.metadata.ordinal)>0&&p.metadata.salesForecastClosed!==true))
      invalid('Choose an open forecast period for shared vehicle demand.');
    if(!s.markets.some(m=>m.key===marketKey))invalid('Choose a market from this version for shared vehicle demand.');
    const vehicle=text(command.vehicle,120,'a vehicle or programme name'),reference=text(command.reference,200,'the shared demand source');
    const value=fixedDecimal(command.value);
    const demand=Decimal.from(value);
    if(demand.n<0n||demand.d!==1n)invalid('Vehicle demand must be a nonnegative whole number.');
    const previous=s.inputs.find(row=>row.key===key);
    if(previous&&(previous.metricKey!==sharedDemandMetric||previous.marketKey!==marketKey||previous.periodKey!==periodKey))
      invalid('The shared demand is outside this market or period.');
    if(s.inputs.some(row=>row.key!==key&&row.metricKey===sharedDemandMetric&&row.marketKey===marketKey&&row.periodKey===periodKey&&
      fold(String(row.conversion.vehicle))===fold(vehicle)))invalid('This vehicle already has a demand source for this market and year. Select it from the list.');
    const sourceKey='p08-entry:'+businessSlug(JSON.stringify([key,vehicle,reference]));
    if(!s.sources.some(source=>source.key===sourceKey)){
      const source:FinanceSource={key:sourceKey,system:'p08_business_entry',externalKey:reference,fingerprint:null,sheet:null,cell:null,
        owner:'Commercial forecast',observation:'budget',mappingStatus:'mapped',originalCurrency:null,originalUnit:'vehicles',
        originalPeriod:periodKey,effectiveFrom:s.asOf,effectiveTo:null,metadata:{vehicle,marketKey}};
      s.sources.push(source);
    }
    const next:FinanceInput={key,module:'commercial',metricKey:sharedDemandMetric,productKey:null,marketKey,lineKey:null,periodKey,sourceKey,
      value:{coefficient:demand.text(0),scale:0},valueKind:'quantity',unit:'vehicles',currency:null,effectiveFrom:s.asOf,effectiveTo:null,
      conversion:{vehicle,label:vehicle}};
    if(previous)s.inputs[s.inputs.indexOf(previous)]=next;else s.inputs.push(next);
    return {collection:'inputs',key,metricKey:sharedDemandMetric,period:periodKey,marketKey,sourceKey,unit:'vehicles',
      before:previous?.value??null,after:next.value,referenceBefore:s.sources.find(source=>source.key===previous?.sourceKey)?.externalKey??null,sharedDemandReference:reference};
  });
}
