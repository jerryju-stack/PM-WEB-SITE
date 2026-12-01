import {assemblyExpansion} from './finance-assembly-expansion.ts';
import type {CalculationReport,InputEvidence} from './finance-calculation-types.ts';
import type {FinanceInput,FinanceEvent,FinanceSnapshot,FinanceSource} from './finance-contracts.ts';
import type {CapitalRecord} from './finance-capital.ts';
import type {DevelopmentActual,DevelopmentCost} from './finance-development.ts';
import type {OperationsRecord} from './finance-operations.ts';
import {archived,businessFields,businessInputs,isBusiness} from './finance-business.ts';
import {Decimal} from './finance-decimal.ts';

type Kind='input'|'event'|'source'|'policy';
type Locator={kind:Kind;key:string;route:string;row:string|null;product:string|null;period:string|null;
  market:string|null;line:string|null;products:string[];periods:string[];metric:string;label:string;reference:string|null;unit:string|null};
export const financeComparisonModules=['commercial','bom','operations','factory-costs','engineering','prototypes','validation','investment','returns','budget'] as const;
type ComparisonScope={route?:string;product?:string|null;market?:string|null;period?:string|null};
const section=(module:string)=>module==='factory'?'factory-costs':module==='version'?'returns':module;
const findArchiveModule=(source:FinanceSource|undefined)=>
  source?.sheet==='AME'?'operations':source?.sheet==='BOM'?'bom':'returns';
const caption=(key:string)=>key.replace(/[_.]/g,' ');
const comparisonPolicy=(s:FinanceSnapshot)=>({model:s.policy.rules.model,budgetComplete:s.policy.rules.budgetComplete,
  budgetIncurredBasis:s.policy.rules.budgetIncurredBasis,periods:s.periods.map(row=>[row.key,row.metadata.ordinal,row.metadata.calendarYear]),
  products:s.products.filter(row=>row.metadata.active!==false).map(row=>row.key),origin:s.policy.cashFlowOriginPeriod,
  currency:s.currency,currencyScale:s.currencyScale,basis:s.basis});
const fixed=(value:FinanceInput['value'])=>Decimal.from(value).text(value.scale);
const normalized=(value:FinanceInput['value'])=>Decimal.from(value).text().replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
const unique=(items:(string|null|undefined)[])=>[...new Set(items.filter((key):key is string=>!!key))];

function recordScope(row:FinanceInput|undefined,costParent:FinanceInput|undefined){
  const {cost,actual,capital,p06Overrides}=row?.conversion as {cost?:DevelopmentCost;actual?:DevelopmentActual;
    capital?:CapitalRecord;p06Overrides?:Record<string,FinanceInput['value']>}??{};
  const parent=costParent?.conversion.cost as DevelopmentCost|undefined;
  const recovery=cost?.recovery;
  const products=unique([row?.productKey,...(cost??parent)?.allocations.map(item=>item.productKey)??[],
    ...(capital?.kind==='asset'?capital.allocations.map(item=>item.productKey):[]),
    capital?.kind==='recovery'?capital.piece?.productKey:null]);
  const periods=unique([row?.periodKey,cost?.paymentPeriod,parent?.period,actual?.incurred?.period,actual?.payment?.period,
    actual?.receipt?.period,recovery&&recovery.method!=='none'?recovery.earnedPeriod:null,
    recovery&&recovery.method!=='none'?recovery.receiptPeriod:null,...Object.keys(p06Overrides??{}),
    ...(capital?.kind==='asset'?[capital.orderPeriod,capital.servicePeriod,...capital.payments.map(item=>item.period)]:[]),
    ...(capital?.kind==='recovery'?[capital.agreementPeriod,capital.receiptPeriod,capital.receivable?.period,
      ...capital.receipts.map(item=>item.period),capital.piece?.first,capital.piece?.last]:[])]);
  return {products,periods,line:row?.lineKey??(capital?.kind==='asset'?capital.lineId:null)};
}

function inScope(location:Locator,scope:ComparisonScope){
  return (!scope.route||location.route===scope.route)&&(!scope.product||!location.products.length||location.products.includes(scope.product))&&
    (!scope.market||!location.market||location.market===scope.market)&&(!scope.period||!location.periods.length||location.periods.includes(scope.period));
}

export function financeSourceIndex(snapshot:FinanceSnapshot){
  const inputs=new Map(snapshot.inputs.map(row=>[row.key,row])),events=new Map(snapshot.events.map(row=>[row.key,row])),
    sources=new Map(snapshot.sources.map(row=>[row.key,row]));
  if(archived(snapshot)||snapshot.materialBom)for(const row of businessInputs(snapshot))if(!inputs.has(row.key))inputs.set(row.key,row);
  const bySource=new Map<string,FinanceInput>();
  for(const row of snapshot.inputs)if(!bySource.has(row.sourceKey))bySource.set(row.sourceKey,row);

  function locate(kind:Kind,key:string,evidence?:InputEvidence):Locator|null{
    if(kind==='policy'){
      if(!['discount_rate','operating_mapping','budget_policy','reporting_scope','version_metadata'].includes(key))return null;
      return {kind,key,route:key==='budget_policy'?'budget':'returns',row:null,product:null,market:null,period:null,
        line:null,products:[],periods:[],metric:key,label:caption(key),reference:evidence?.role??null,unit:key==='discount_rate'?'fraction':null};
    }
    const input=kind==='input'?inputs.get(key):undefined,event=kind==='event'?events.get(key):undefined;
    const inputOrEvent=input??event,source=sources.get(kind==='source'?key:inputOrEvent?.sourceKey??'');
    if(!inputOrEvent&&!(kind==='source'&&source))return null;
    const mapped=input??(kind==='source'?bySource.get(key):undefined),module=inputOrEvent?.module??mapped?.module??findArchiveModule(source);
    const record=mapped?.conversion as {actual?:DevelopmentActual;cost?:DevelopmentCost;capital?:CapitalRecord;operations?:OperationsRecord;
      scope?:{title:string}}|undefined;
    const parent=record?.actual?inputs.get(record.actual.costKey):undefined;
    const entry=event?source?.metadata.execution as {title?:string}|undefined:undefined;
    const metric=input?.metricKey??event?.kind??mapped?.metricKey??source?.externalKey??key;
    const route=section(module),label=mapped&&isBusiness(mapped)?businessFields[mapped.conversion.businessField][1]+' · '+mapped.conversion.label:
      evidence?.role??record?.cost?.title??(parent?String((parent.conversion.cost as DevelopmentCost).title)+' · Actuals':undefined)??
      (record?.capital&&'title' in record.capital?record.capital.title:undefined)??record?.scope?.title??entry?.title??
      (record?.operations?.type==='design'?'Route · '+record.operations.revision:record?.operations?.type==='actual'?'Batch · '+record.operations.batch:undefined)??caption(metric);
    const recordRoute=input&&(isBusiness(input)||!input.metricKey.startsWith('p')&&['commercial','bom','factory','operations'].includes(input.module)||
      input.metricKey==='p09.design'||input.metricKey==='p09.actual'||input.metricKey==='p10.cost'||record?.actual||record?.scope||record?.capital)?
      record?.actual?.costKey??input.key:event&&module==='budget'?event.key:null;
    const period=evidence?.periods.length===1?evidence.periods[0]:inputOrEvent?.periodKey??source?.originalPeriod??null;
    const scope=recordScope(mapped,parent);
    return {kind,key,route,row:recordRoute,product:inputOrEvent?.productKey??mapped?.productKey??null,
      market:inputOrEvent?.marketKey??mapped?.marketKey??null,unit:input?.unit??event?.currency??source?.originalUnit??null,period,label,
      line:scope.line??event?.lineKey??null,products:unique([...scope.products,event?.productKey]),periods:unique([period,...scope.periods]),metric,
      reference:[source?.sheet,source?.cell].filter(Boolean).join('!')||source?.externalKey||evidence?.cell||null};
  }
  function forEvidence(input:InputEvidence){
    if(input.inputKey&&inputs.has(input.inputKey))return locate('input',input.inputKey,input);
    if(input.inputKey&&events.has(input.inputKey))return locate('event',input.inputKey,input);
    if(input.sourceKey)return locate('source',input.sourceKey,input);
    if(input.id==='policy:discount_rate')return locate('policy','discount_rate',input);
    return null;
  }
  function details(kind:Kind,key:string,period:string|null){
    const link=locate(kind,key);
    if(!link)return null;
    const input=kind==='input'?inputs.get(key):undefined,event=kind==='event'?events.get(key):undefined;
    const source=sources.get(kind==='source'?key:input?.sourceKey??event?.sourceKey??'');
    const overrides=input?.conversion.p06Overrides as Record<string,FinanceInput['value']>|undefined;
    const excel=source?.metadata.excel as {state?:string;value?:unknown;formula?:unknown}|undefined;
    const value=input?fixed(overrides?.[period??input.periodKey]??input.value)+' '+input.unit:event?fixed(event.amount)+' '+event.currency:
      excel?.state==='number'?String(excel.value)+' '+source?.originalUnit:null;
    const policy=kind==='policy'?key==='discount_rate'?{discountRate:snapshot.policy.rules.discountRate,reference:snapshot.policy.rules.discountSource}:
      key==='operating_mapping'?{operatingMapping:snapshot.policy.rules.operatingMapping}:
      key==='reporting_scope'?comparisonPolicy(snapshot):
      {name:snapshot.name,asOf:snapshot.asOf}:null;
    return {link,record:{value,period:period??link.period,product:link.product,market:link.market,rowKey:key,
      sourceKey:source?.key??null,reference:link.reference,system:source?.system??null,owner:source?.owner??null,
      externalReference:source?.externalKey!==link.reference?source?.externalKey??null:null,
      observation:source?.observation??null,formula:typeof excel?.formula==='string'?excel.formula:null,
      fields:input?.conversion.operations??input?.conversion.cost??input?.conversion.actual??input?.conversion.capital??
        input?.conversion.scope??input?.conversion.policy??source?.metadata.execution??policy??null}};
  }
  return {inputs,events,sources,locate,forEvidence,details};
}

const entries=(v:unknown,prefix=''):Record<string,string>=>{
  if(v==null)return {};
  if(typeof v!=='object')return {[prefix]:String(v)};
  const items=Object.entries(v);
  // Schedule and allocation rows retain their business identities when items are inserted or reordered.
  const identities=Array.isArray(v)?items.map(([,item])=>{
    if(!item||typeof item!=='object')return null;
    const id=item.id??item.key??item.productKey??item.provider??item.station??item.line;
    return typeof id==='string'?id:null;
  }):[];
  const keyed=identities.length&&identities.every(key=>key!==null)&&new Set(identities).size===identities.length;
  return Object.fromEntries(items.flatMap(([key,item],index)=>Object.entries(entries(item,
    prefix+(keyed?'['+identities[index]+']':(prefix?'.':'')+key)))));
};
const fieldNumber=/(?:^|\.)(?:rate|quantity|hours|personHours|goodPieces|seconds|cycleSeconds|headcount|operators|cyclesPerUnit|unitsPerCycle|gross|residual|share|amount|receivableDays|payableDays|inventoryDays|discount|tax|oee|efficiency)(?:$|\.)|(?:^|\.)(?:components|times|capacityFactors)\./;
const compareFields=(before:unknown,after:unknown,unit:string|null)=>{
  const a=entries(before),z=entries(after);
  const read=(value:string|null)=>{try{return value===null?null:Decimal.from(value);}catch{return null;}};
  return [...new Set([...Object.keys(a),...Object.keys(z)])].filter(key=>{
    if(a[key]===z[key])return false;
    if(!fieldNumber.test(key))return true;
    const old=read(a[key]??null),next=read(z[key]??null);
    return !old||!next||old.cmp(next)!==0;
  })
    .map(key=>{
      const before=a[key]??null,after=z[key]??null;
      const rate=/(?:^|\.)(discount|tax|configuration|oee|efficiency|share)$/.test(key)||
        unit==='fraction'&&(key==='value'||key.startsWith('overrides.'));
      const original=rate?read(before):null,revised=rate?read(after):null;
      const percentagePoints=original&&revised?revised.sub(original).mul(Decimal.from(100)).text(2):null;
      return {key,before,after,percentagePoints};
    });
};
const inputFields=(row:FinanceInput|undefined,source:FinanceSource|undefined)=>{
  if(!row)return undefined;
  const {conversion,sourceKey,...rest}=row;
  const scope={currency:row.currency,product:row.productKey,market:row.marketKey,line:row.lineKey,period:row.periodKey};
  const evidence=sourceFields(source);
  if(isBusiness(row))return {...scope,value:normalized(row.value),source:evidence,partNumber:conversion.partNumber,assetKey:conversion.assetKey};
  const structured=conversion.operations??conversion.cost??conversion.actual??conversion.capital??conversion.policy??conversion.scope;
  if(structured)return {...scope,record:structured,source:evidence};
  const overrides=conversion.p06Overrides as Record<string,FinanceInput['value']>|undefined;
  return {...rest,value:normalized(row.value),source:evidence,overrides:overrides&&Object.fromEntries(Object.entries(overrides)
    .filter(([,value])=>Decimal.from(value).cmp(Decimal.from(row.value))!==0).map(([period,value])=>[period,Decimal.from(value).text()]))};
};
const eventFields=(event:FinanceEvent|undefined,source:FinanceSource|undefined)=>
  event&&{...event,sourceKey:undefined,amount:normalized(event.amount),record:source?.metadata.execution,source:sourceFields(source)};
const sourceFields=(source:FinanceSource|undefined)=>source&&{
  reference:source.externalKey,system:source.system,sheet:source.sheet,cell:source.cell,owner:source.owner,observation:source.observation,
  mapping:source.mappingStatus,period:source.originalPeriod,currency:source.originalCurrency,unit:source.originalUnit,
  excel:source.metadata.excel
};
const metadataPath=/(?:^|\.)(?:reference|owner|observation|title|stage|reviewer|revision|operation|role|group|system|sheet|cell|externalKey|purchaseReference|meReference|allocationBasis|basis|documentId|evidenceKey|decisionReference|date|eventDate)(?:$|\.)/i;
const operationalPath=/(?:^|\.)(?:oee|shifts|hours|days|allocation|capacityFactors|times)(?:$|\.)/;

export function comparisonSources(before:FinanceSnapshot,after:FinanceSnapshot,left:CalculationReport,right:CalculationReport,scope:ComparisonScope={}){
  const a=financeSourceIndex(before),z=financeSourceIndex(after);
  type Change={before:Locator|null;after:Locator|null;fields:ReturnType<typeof compareFields>;scope:'evidence'|'capacity'|'driver';
    status:'added'|'modified'|'removed'};
  const changes:Change[]=[],changed=new Set<string>();
  function compare(kind:Kind,key:string,old:unknown,next:unknown,scope?:Change['scope']){
    const oldLink=a.locate(kind,key),newLink=z.locate(kind,key);
    if(![oldLink,newLink].some(location=>location&&inScope(location,viewScope)))return;
    const fields=compareFields(old,next,newLink?.unit??oldLink?.unit??null);
    if(!fields.length)return;
    changed.add(kind+':'+key);
    const effective=scope??(fields.every(field=>metadataPath.test(field.key))?'evidence':
      [oldLink?.route,newLink?.route].includes('operations')&&fields.every(field=>metadataPath.test(field.key)||operationalPath.test(field.key))?'capacity':'driver');
    changes.push({before:oldLink,after:newLink,fields,scope:effective,status:oldLink?newLink?'modified':'removed':'added'});
  }
  const viewScope=scope;
  const keys=(a:Map<string,unknown>,z:Map<string,unknown>)=>[...new Set([...a.keys(),...z.keys()])].sort();
  function assemblyFields(s:FinanceSnapshot){
    const expand=assemblyExpansion(s),roots=new Map<string,Record<string,unknown>>();
    if(!expand)return roots;
    const visited=new Set<string>();
    for(const u of s.materialBom!.usages){
      const markets=u.market?[u.market]:s.markets.filter(m=>!m.metadata.productKey||m.metadata.productKey===u.product).map(m=>m.key);
      for(const market of markets.length?markets:[null]){
        const scope=JSON.stringify([u.product,market,u.period]);
        if(visited.has(scope))continue;
        visited.add(scope);
        for(const p of expand(u.product,market,u.period).paths){
          const fields=roots.get(p.root)??{};
          fields[JSON.stringify([market,...p.slots])]={revision:p.child,mode:p.mode,material:p.material,quantity:p.quantity?.exact(),
            purchase:p.purchased,selectedQuote:p.selection,quoteRevision:p.quote,direct:p.direct?.exact(),issue:p.issue};
          roots.set(p.root,fields);
        }
      }
    }
    return roots;
  }
  const beforeAssembly=assemblyFields(before),afterAssembly=assemblyFields(after);
  const mappedSources=new Set<string>();
  for(const key of keys(a.inputs,z.inputs)){
    const old=a.inputs.get(key),next=z.inputs.get(key);
    if(old)mappedSources.add(old.sourceKey);
    if(next)mappedSources.add(next.sourceKey);
    const prior=inputFields(old,a.sources.get(old?.sourceKey??'')),current=inputFields(next,z.sources.get(next?.sourceKey??''));
    compare('input',key,beforeAssembly.has(key)?{...prior,assembly:beforeAssembly.get(key)}:prior,
      afterAssembly.has(key)?{...current,assembly:afterAssembly.get(key)}:current);
  }
  for(const key of keys(a.events,z.events)){
    const old=a.events.get(key),next=z.events.get(key);
    if(old)mappedSources.add(old.sourceKey);
    if(next)mappedSources.add(next.sourceKey);
    compare('event',key,eventFields(old,a.sources.get(old?.sourceKey??'')),eventFields(next,z.sources.get(next?.sourceKey??'')));
  }
  // Keep changes to imported cells that have no stored input or event of their own.
  const used=new Set([...Object.values(left.inputs),...Object.values(right.inputs)].map(input=>input.sourceKey).filter(Boolean));
  for(const key of used)if(key&&!mappedSources.has(key))compare('source',key,sourceFields(a.sources.get(key)),sourceFields(z.sources.get(key)));
  compare('policy','discount_rate',{discount:before.policy.rules.discountRate,reference:before.policy.rules.discountSource},
    {discount:after.policy.rules.discountRate,reference:after.policy.rules.discountSource});
  compare('policy','operating_mapping',before.policy.rules.operatingMapping,after.policy.rules.operatingMapping);
  compare('policy','version_metadata',{name:before.name,asOf:before.asOf},{name:after.name,asOf:after.asOf},'evidence');
  compare('policy','reporting_scope',comparisonPolicy(before),comparisonPolicy(after));
  const links=(side:'before'|'after',ids:string[],period:string)=>{
    const report=side==='before'?left:right,index=side==='before'?a:z;
    const selected=new Map<string,{location:Locator;changed:boolean}>();
    for(const id of ids){
      const item=report.inputs[id],location=item&&index.forEvidence(item);
      if(!location)continue;
      const key=location.kind+':'+location.key+':'+(location.period??period);
      const isChanged=changed.has(location.kind+':'+location.key)||!!item.sourceKey&&changed.has('source:'+item.sourceKey);
      if(!selected.has(key))selected.set(key,{location,changed:isChanged});
    }
    const all=[...selected.values()];
    return all.filter(item=>!all.some(row=>row.changed)||item.changed).map(item=>item.location);
  };
  return {changes,links};
}
