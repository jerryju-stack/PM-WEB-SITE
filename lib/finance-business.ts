import {createHash} from 'node:crypto';
import {originalUnitPrice,selectedPriceRows} from './finance-bom-model.ts';
import {financeKey,fixedDecimal,sharedDemandMetric} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot,FinanceSource,FixedDecimal} from './finance-contracts.ts';
import type {CalculationBuilder,Value} from './finance-calculation-types.ts';
import {Decimal,ONE,ZERO,sum} from './finance-decimal.ts';
import {fxRate} from './finance-fx.ts';
import {invalid} from './contracts.ts';

export const BUSINESS_VERSION='P08.1';
export const businessFields={
  vehicles:['commercial','Vehicle demand','vehicles','quantity'],
  planned_volume:['commercial','Entered forecast volume','pieces','quantity'],
  configuration:['commercial','Configuration rate','fraction','rate'],
  units_per_vehicle:['commercial','Units per vehicle','pieces/vehicle','quantity'],
  sales_price:['commercial','Selling price','unit','unit_price'],
  annual_reduction:['commercial','Annual price reduction','fraction','rate'],
  future_annual_reduction:['commercial','Annual reduction from next year','fraction','rate'],
  part_quantity:['bom','Quantity per product','parts/piece','quantity'],
  part_price:['bom','Supplier unit price','unit','unit_price'],
  landed_adjustment:['bom','Landed adjustment per part','unit','unit_price'],
  tooling:['bom','Supplier tooling','money','money'],
  variable:['factory','Variable manufacturing overhead','unit','unit_price'],
  fixed:['factory','Fixed manufacturing overhead','unit','unit_price'],
  scrap:['factory','Scrap rate','fraction','rate'],
  warranty:['factory','Warranty rate','fraction','rate'],
  packaging:['factory','Packaging and freight','unit','unit_price'],
  launch:['factory','Launch cost','money','money'],
  allocation:['factory','Division allocation','money','money']
} as const;
export type BusinessField=keyof typeof businessFields;
export type BusinessInput=FinanceInput&{conversion:FinanceInput['conversion']&{businessField:BusinessField;businessGroup:string;label:string;origin?:FixedDecimal;marketSlot?:number;assetKey?:string;toolingAssetKey?:string}};
export const isBusiness=(row:FinanceInput):row is BusinessInput=>row.metricKey.startsWith('p08.')&&Object.hasOwn(businessFields,row.metricKey.slice(4));
export const hasBusinessModel=(snapshot:FinanceSnapshot)=>snapshot.inputs.some(isBusiness);
export const archived=(s:FinanceSnapshot)=>s.policy.rules.importFormat==='cqa-import-P05.1';
export const businessSlug=(key:string)=>createHash('sha256').update(key).digest('hex').slice(0,24);
function fixed(q:Decimal,scale=12):FixedDecimal {
  return {coefficient:BigInt(q.text(scale).replace('.','')).toString(),scale};
}
const amount=(source:FinanceSource|undefined)=>{
  const cached=source?.metadata.excel as {state?:string;value?:string}|undefined;
  return cached?.state==='number'&&typeof cached.value==='string'?Decimal.from(cached.value):null;
};
export function makeBusinessInput(s:FinanceSnapshot,spec:{field:BusinessField;group:string;label:string;product:string;market:string|null;period:string;
  source:FinanceSource;value:Decimal;currency?:string;metadata?:Record<string,unknown>}):BusinessInput {
  const [module,,fieldUnit,fieldKind]=businessFields[spec.field];
  const absoluteFixed=spec.field==='fixed'&&!archived(s);
  const unit=absoluteFixed?'money':fieldUnit,kind=absoluteFixed?'money':fieldKind;
  const currency=unit==='unit'||unit==='money'?spec.currency??(archived(s)?'CNY':s.currency):null;
  const year=s.periods.find(p=>p.key===spec.period)?.metadata.calendarYear;
  const start=Number.isInteger(year)?year+'-01-01':spec.source.effectiveFrom;
  const end=Number.isInteger(year)?year+'-12-31':spec.source.effectiveTo;
  const value=fixed(spec.value,kind==='money'?s.policy.currencyScales[currency!]:12);
  return {key:'p08:'+businessSlug(spec.group)+':'+spec.field+':'+spec.period,module,metricKey:'p08.'+spec.field,productKey:spec.product,marketKey:spec.market,
    lineKey:null,periodKey:spec.period,sourceKey:spec.source.key,value,valueKind:kind,unit:unit==='unit'?currency+(module==='bom'?'/part':'/piece'):unit==='money'?currency!:unit,
    currency,effectiveFrom:start,effectiveTo:end,conversion:{businessField:spec.field,businessGroup:spec.group,label:spec.label,...spec.metadata}};
}

export function businessFx(s:FinanceSnapshot,currency:string,period:string) {
  const base=archived(s)?'CNY':s.currency;
  if(s.policy.fx&&!archived(s)){
    const rate=fxRate(s.policy.currencyScales,s.policy.fx,currency,base);
    return rate?{rate,source:null,input:null}:null;
  }
  if(currency===base)return {rate:ONE,source:null,input:null};
  if(archived(s)) {
    const cell=currency==='USD'?'C8':currency==='EUR'?'C9':null;
    const source=cell?s.sources.find(row=>row.sheet==='Input'&&row.cell===cell):undefined;
    const rate=amount(source);
    return rate&&rate.n>0n?{rate,source,input:null}:null;
  }
  // A native forecast carries one explicit, period-specific FX input per currency pair.
  const matches=s.inputs.filter(row=>row.metricKey==='fx_to_base'&&row.periodKey===period&&row.unit===base+'/'+currency&&!row.productKey&&!row.marketKey&&!row.lineKey);
  const input=matches[0],rate=input&&Decimal.from(input.value);
  const source=input&&s.sources.find(row=>row.key===input.sourceKey);
  return matches.length===1&&rate.n>0n&&source&&!['to_collect','pending_inputs'].includes(source.mappingStatus)?{rate,source,input}:null;
}

/** Project the editable rows already mapped by P05. Only changed rows are persisted in a draft. */
export function businessInputs(s:FinanceSnapshot):BusinessInput[] {
  const stored=s.inputs.filter(isBusiness);
  if(!archived(s))return selectedPriceRows(s,stored.filter(row=>!row.conversion.origin));
  const existing=new Map(stored.map(row=>[row.key,row])),sources=new Map(s.sources.map(row=>[row.sheet+'|'+row.cell,row]));
  const markets=s.markets.filter(m=>typeof m.metadata.productKey==='string');
  const rows:BusinessInput[]=[];
  function add(field:BusinessField,group:string,label:string,product:string,market:string|null,period:string,source:FinanceSource|undefined,
    value:Decimal|null,currency?:string,metadata?:Record<string,unknown>) {
    if(!source||value===null)return;
    const row=makeBusinessInput(s,{field,group,label,product,market,period,source,value,currency,metadata});
    row.conversion.origin=row.value;
    rows.push(existing.get(row.key)??row);
  }
  const at=(sheet:string,cell:string)=>sources.get(sheet+'|'+cell);
  for(const p of s.products.filter(product=>product.metadata.active!==false)) {
    const sheet=String(p.metadata.externalKey),productMarkets=markets.filter(m=>m.metadata.productKey===p.key);
    for(const period of s.periods) {
      const ordinal=Number(period.metadata.ordinal);
      if(ordinal>10)continue;
      const col=String.fromCharCode(68+ordinal),get=(cell:string)=>at(sheet,col+cell);
      if(ordinal)for(const market of productMarkets) {
        const slot=['EU','ROW','US','EU/ROW/US'].indexOf(String(market.metadata.volumeMarket));
        if(slot<0)continue;
        const columnSlot=slot===3?0:slot,marketGroup='sales:'+p.key+':'+market.key;
        const unit=get(String(370+columnSlot)),quote=get(String(377+columnSlot)),yearReduction=get('413');
        const inputCell=/^Input!\$?([A-Z]+\$?\d+)$/.exec(String((unit?.metadata.excel as any)?.formula??''))?.[1].replace('$','');
        const ref=inputCell?at('Input',inputCell):undefined;
        const volumeCell=/Vol_SBS_Updated!\$?([A-Z]+\$?\d+)/.exec(String((ref?.metadata.excel as any)?.formula??''))?.[1].replace('$','');
        const volumeSource=volumeCell?at('Vol_SBS_Updated',volumeCell):undefined;
        const demand=/^([A-Z]+\d+)\*\$C\$(\d+)$/.exec(String((volumeSource?.metadata.excel as any)?.formula??''));
        const vehicles=demand?at('Vol_SBS_Updated',demand[1]):undefined,configuration=demand?at('Vol_SBS_Updated','C'+demand[2]):undefined;
        const v=amount(vehicles),units=amount(configuration);
        const baseQuantity=amount(unit)?.mul(Decimal.from(1000));
        if(!baseQuantity||!quote)continue;
        const exactSource=v&&units&&v.mul(units).sub(baseQuantity).abs().cmp(Decimal.from('0.000001'))<=0;
        const metadata={marketSlot:columnSlot,adjustedFrom:unit?.key};
        const demandMetadata={...metadata,normalizedDemand:!exactSource};
        add('vehicles',marketGroup,market.label,p.key,market.key,period.key,exactSource?vehicles:unit,exactSource?v:baseQuantity,undefined,demandMetadata);
        add('units_per_vehicle',marketGroup,market.label,p.key,market.key,period.key,exactSource?configuration:unit,exactSource?units:ONE,undefined,demandMetadata);
        add('configuration',marketGroup,market.label,p.key,market.key,period.key,unit,ONE,undefined,{...metadata,normalized:true});
        add('sales_price',marketGroup,market.label,p.key,market.key,period.key,quote,amount(quote),undefined,metadata);
        if(ordinal>1)add('annual_reduction',marketGroup,market.label,p.key,market.key,period.key,yearReduction,amount(yearReduction)?.neg()??null,undefined,metadata);
      }
      const factoryGroup='factory:'+p.key;
      const group=(field:BusinessField,cell:number,shift=1)=>{const source=get(String(cell));add(field,factoryGroup,p.label,p.key,null,period.key,source,amount(source)?.mul(Decimal.from(shift))??null);};
      group('variable',107);group('fixed',108);group('scrap',418);group('warranty',424);group('launch',428,1000);group('allocation',209,1000);
      const pack=get('421'),freight=get('422'),a=amount(pack),b=amount(freight);
      if(a&&b)add('packaging',factoryGroup,p.label,p.key,null,period.key,pack,a.add(b),undefined,{pairedSource:freight?.key});
    }
  }
  const byKey=new Map(s.inputs.map(row=>[row.key,row]));
  for(const base of s.inputs.filter(row=>row.metricKey==='cqa.bom.landed_contribution'&&row.productKey&&row.marketKey)) {
    const market=s.markets.find(m=>m.key===base.marketKey),sheet=String(market?.metadata.externalKey);
    const row=/^bom:.+:(\d+):landed_contribution$/.exec(base.key)?.[1];
    if(!row||!market)continue;
    const group='part:'+market.key+':'+row,qty=byKey.get('bom:'+market.key+':'+row+':quantity'),price=byKey.get('bom:'+market.key+':'+row+':piece_price');
    const code=String((at(sheet,'J'+row)?.metadata.excel as any)?.value??'').trim(),part=code||'BOM line '+row;
    const sourceQty=at(sheet,'M'+row),sourcePrice=at(sheet,'AA'+row),sourceLanded=at(sheet,'AC'+row),sourceTooling=at(sheet,'AD'+row);
    const landed=amount(sourceLanded),q=amount(sourceQty),unitPrice=amount(sourcePrice),tooling=amount(sourceTooling);
    if(!qty||!q||!landed)continue;
    const assetKey='supplier-tooling:'+businessSlug(market.key+':'+row);
    const metadata={partNumber:part,archiveContribution:landed.text(),archiveQuantity:q.text(),referenceOnly:!price||!unitPrice||q.n<=0n};
    const fx=price?.currency?businessFx(s,price.currency,base.periodKey):null;
    const canQuote=!!(fx&&unitPrice&&q.n>0n);
    for(const period of s.periods.filter(p=>Number(p.metadata.ordinal)>0)) {
      add('part_quantity',group,part,base.productKey!,base.marketKey!,period.key,sourceQty,q,undefined,{...metadata,referenceOnly:!canQuote});
      if(canQuote) {
        add('part_price',group,part,base.productKey!,base.marketKey!,period.key,sourcePrice,unitPrice,price!.currency!,metadata);
        // AC already includes M. Keep the archival per-part landing residual as the documented starting adjustment.
        add('landed_adjustment',group,part,base.productKey!,base.marketKey!,period.key,sourceLanded,landed.div(q).sub(unitPrice!.mul(fx!.rate)),undefined,metadata);
      }
    }
    if(tooling?.n)add('tooling',group,part,base.productKey!,base.marketKey!,base.periodKey,sourceTooling,tooling,undefined,{assetKey,archiveCapitalized:true,referenceOnly:true});
  }
  return [...rows,...stored.filter(row=>!row.conversion.origin)];
}

export function validateBusinessChange(s:FinanceSnapshot,row:BusinessInput,value:FixedDecimal,currency?:string) {
  const field=row.conversion.businessField,q=Decimal.from(value);
  if(row.module==='commercial'&&s.periods.some(p=>p.key===row.periodKey&&p.metadata.salesForecastClosed===true))
    invalid('Reopen the sales forecast year before editing its inputs.');
  if(row.conversion.referenceOnly)invalid('This archival row is reference only. A confirmed quantity, quote, currency and FX basis are required.');
  if(field!=='landed_adjustment'&&q.n<0n)invalid('Enter a nonnegative business value.');
  if(field==='vehicles'&&q.d!==1n)invalid('Vehicle demand must be a whole count.');
  if(field==='planned_volume'&&q.d!==1n)invalid('Forecast volume must be a whole number of pieces.');
  if(['configuration','annual_reduction','future_annual_reduction','scrap','warranty'].includes(field)&&q.cmp(ONE)>0)invalid('Enter a fraction from 0 to 1.');
  if((field==='annual_reduction'||field==='future_annual_reduction')&&q.cmp(ONE)===0)invalid('Annual price reduction must be below 100%.');
  if(currency!==undefined&&(!row.currency||archived(s)&&!['part_price','sales_price'].includes(field)||!Object.hasOwn(s.policy.currencyScales,currency)))invalid('Source currency must be configured for this version.');
  const quoteCurrency=currency??row.currency;
  if(quoteCurrency&&!businessFx(s,quoteCurrency,row.periodKey))invalid('Missing approved FX for '+quoteCurrency+' in '+row.periodKey+'.');
}

export const isBusinessSource=(source:FinanceSource)=>source.system==='p08_business_entry'&&/^p08-entry:[a-f0-9]{24}$/.test(source.key);
export function addBusinessRecord(s:FinanceSnapshot,raw:Record<string,unknown>,periods:string[],replacing:BusinessInput[]=[],forecastInput=false):BusinessInput[] {
  const type=raw.recordType;
  if(!['commercial','bom','factory'].includes(String(type)))invalid('Unknown business record type.');
  if(!archived(s)&&s.policy.rules.model!=='manufacturing')invalid('Business inputs require a manufacturing forecast.');
  const recordFields=['collection','recordType','productKey','marketKey','reference','partNumber','assetKey','currency','values'];
  if(type==='bom')recordFields.push('partName','supplier','partUnit','toolingCurrency','partSystem','specification','procurementScope');
  if(s.materialBom&&type==='bom')recordFields.push('position');
  if(Object.keys(raw).some(key=>!recordFields.includes(key)))invalid('Unknown business record field.');
  if(archived(s)&&type!=='bom')invalid('Use the mapped source rows to edit archived commercial and factory schedules.');
  const product=financeKey(raw.productKey);
  const market=raw.marketKey===null?null:financeKey(raw.marketKey);
  if(!s.products.some(p=>p.key===product&&p.metadata.active!==false))invalid('Select an active product.');
  if(type==='commercial'&&!market||type==='factory'&&market||type==='bom'&&archived(s)&&!market)invalid('Select the required market scope.');
  if(market&&!s.markets.some(m=>m.key===market&&(!m.metadata.productKey||m.metadata.productKey===product)))invalid('The market is outside this product.');
  const part=typeof raw.partNumber==='string'?raw.partNumber.trim():'';
  if(type==='bom'&&(!part||part.length>100))invalid('Enter a stable part number of 1–100 characters.');
  if(typeof raw.reference!=='string'||(!forecastInput&&!raw.reference.trim())||raw.reference.length>200)invalid('Enter the quote or planning reference.');
  const reference=String(raw.reference).trim();
  const values=raw.values;
  if(!values||typeof values!=='object'||Array.isArray(values))invalid('Enter the business record values.');
  const entries=Object.entries(values as Record<string,unknown>);
  if(!entries.length||entries.some(([key])=>!Object.hasOwn(businessFields,key)||businessFields[key as BusinessField][0]!==type))invalid('A business record has fields outside its module.');
  const fields=new Set(entries.map(([field])=>field));
  const required=type==='commercial'?['vehicles','configuration','units_per_vehicle']:type==='bom'?['part_quantity','part_price','landed_adjustment']:[];
  const fixed=fields.has('sales_price'),reduced=fields.has('annual_reduction');
  if((!forecastInput&&(required.some(key=>!fields.has(key))||type==='commercial'&&fixed===reduced))||
    fixed&&reduced||fields.has('future_annual_reduction')&&(!forecastInput||!fixed))
    invalid('Complete the required fields and use one selling price or annual reduction.');
  if(periods.includes(s.policy.cashFlowOriginPeriod)&&type!=='factory')invalid('Commercial and BOM entries require an operating period.');
  const currency=String(raw.currency??(archived(s)?'CNY':s.currency));
  if(!Object.hasOwn(s.policy.currencyScales,currency))invalid('Select a configured currency.');
  const knownRows=businessInputs(s);
  const assetKey=fields.has('tooling')||type==='bom'&&raw.assetKey!==undefined?financeKey(raw.assetKey):undefined;
  const existingQuote=assetKey&&knownRows.find(row=>row.conversion.businessField==='tooling'&&row.conversion.assetKey===assetKey);
  if(fields.has('tooling')&&(periods.length!==1||existingQuote))invalid('Supplier tooling requires one period and a unique asset reference.');
  if(assetKey&&!fields.has('tooling')&&!existingQuote)invalid('Select an existing supplier tooling quote for this asset reference.');
  const toolingCurrency=String(raw.toolingCurrency??currency);
  if(!Object.hasOwn(s.policy.currencyScales,toolingCurrency))invalid('Select a configured tooling currency.');
  const partMetadata:Record<string,unknown>={partNumber:part,archiveContribution:'0',...(assetKey?{toolingAssetKey:assetKey}:{})};
  for(const field of ['partName','supplier','partUnit','partSystem','specification','procurementScope']){
    const value=raw[field];
    if(value===undefined)continue;
    if(typeof value!=='string'||value.trim().length>(field==='partUnit'?30:120))return invalid('Enter a valid BOM '+field+'.');
    if(value.trim())partMetadata[field]=value.trim();
  }
  const position=raw.position===undefined?'':':'+financeKey(raw.position);
  const group=type==='commercial'?'sales:'+product+':'+market:type==='factory'?'factory:'+product:'part:new:'+product+':'+market+':'+businessSlug(part.toLowerCase()+position);
  const replacedKeys=new Set(replacing.map(row=>row.key));
  const known=knownRows.filter(row=>!replacedKeys.has(row.key));
  const previousKeys=[...new Set(replacing.map(row=>row.sourceKey))].sort();
  const previousSource=previousKeys.length===1?s.sources.find(source=>source.key===previousKeys[0]):undefined;
  const candidate:BusinessInput[]=[];
  for(const period of periods) {
    const existing=known.filter(row=>row.productKey===product&&row.periodKey===period&&
      (row.marketKey===market||type==='bom'&&(!row.marketKey||!market)));
    if(existing.some(row=>row.conversion.businessGroup===group||!position&&type==='bom'&&String(row.conversion.partNumber).toLowerCase()===part.toLowerCase()))
      invalid('A record with this business key and period already exists in this or an overlapping shared market.');
    if(type==='commercial'&&fields.has('annual_reduction')) {
      const ordinal=Number(s.periods.find(p=>p.key===period)?.metadata.ordinal);
      const previous=s.periods.find(p=>p.metadata.ordinal===ordinal-1)?.key;
      if(!known.some(row=>row.conversion.businessGroup===group&&row.periodKey===previous)&&!candidate.some(row=>row.periodKey===previous))invalid('A price reduction requires a quote or reduction in the previous period.');
    }
    const identity=replacing.length?JSON.stringify([group,period,reference,previousKeys]):group+':'+period;
    const key='p08-entry:'+businessSlug(identity);
    const sameReference=previousSource&&(previousSource.metadata.pendingReference===true?!reference:previousSource.externalKey===reference);
    const source:FinanceSource=sameReference?previousSource:{key,system:'p08_business_entry',externalKey:reference||'Source pending',fingerprint:null,sheet:null,cell:null,owner:'Finance business entry',
      observation:'budget',mappingStatus:'mapped',originalCurrency:null,originalUnit:'business assumptions',originalPeriod:period,
      effectiveFrom:s.asOf,effectiveTo:null,metadata:{businessGroup:group,...(!reference?{pendingReference:true}:{}),...(previousKeys.length?{previousSourceKeys:previousKeys}:{})}};
    const label=type==='bom'?part:type==='commercial'?s.markets.find(m=>m.key===market)!.label:s.products.find(p=>p.key===product)!.label;
    for(const [name,value] of entries) {
      const field=name as BusinessField,normalized=fixedDecimal(value);
      const qty=Decimal.from(normalized);
      const row=makeBusinessInput(s,{field,group,label,product,market,period,source,value:qty,
        currency:field==='tooling'?toolingCurrency:field==='part_price'||field==='sales_price'||raw.recordType==='factory'?currency:undefined,
        metadata:{...(forecastInput?{forecastInput:true}:{}),...(type==='bom'?partMetadata:{}),...(field==='tooling'?{assetKey}:{})}});
      if(row.valueKind==='money'&&qty.cmp(Decimal.from(row.value))!==0)invalid('Currency amount exceeds the configured money precision.');
      validateBusinessChange(s,row,normalized);
      candidate.push(row);
    }
    if(source!==previousSource) {
      if(s.sources.some(row=>row.key===source.key))invalid('The business source already exists.');
      s.sources.push(source);
    }
  }
  s.inputs.push(...candidate);
  return candidate;
}

export function applyCommercialSchedule(s:FinanceSnapshot,raw:unknown[],selected:string[],allowUnchanged=false) {
  if(archived(s)||s.policy.rules.model!=='manufacturing')invalid('Use a native manufacturing draft for annual forecast entry.');
  const periods=[...s.periods].sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal));
  const order=new Map(periods.map((period,index)=>[period.key,index]));
  const identities=new Set<string>();
  const rows=raw.map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))invalid('Enter an annual forecast record.');
    const row=item as Record<string,unknown>;
    if(row.collection!=='commercial'||Object.keys(row).some(key=>!['collection','action','productKey','marketKey','periodKey','reference','currency','values','useCalculatedVolume','forecastInput','sharedDemandKey'].includes(key))||
      Object.hasOwn(row,'forecastInput')&&row.forecastInput!==true)
      invalid('Submit annual forecast records in a separate changeSet.');
    if(Object.hasOwn(row,'useCalculatedVolume')&&(row.useCalculatedVolume!==true||!row.values||typeof row.values!=='object'||Object.hasOwn(row.values,'planned_volume')))
      invalid('Choose either entered volume or calculated volume.');
    const product=financeKey(row.productKey),market=financeKey(row.marketKey),period=financeKey(row.periodKey);
    if(!selected.includes(period)||period===s.policy.cashFlowOriginPeriod)invalid('Select an operating period within the effective range.');
    if(periods[order.get(period)!]?.metadata.salesForecastClosed===true)
      invalid('Reopen the sales forecast year before editing forecast assumptions.');
    if(row.action!=='add'&&row.action!=='update')invalid('Choose whether to add or update this annual forecast.');
    const identity=JSON.stringify([product,market,period]);
    if(identities.has(identity))invalid('Duplicate annual forecast for this product, market and period.');
    identities.add(identity);
    return {row,product,market,period,index:order.get(period)!};
  }).sort((a,b)=>a.index-b.index);
  type Change={before:BusinessInput|null;after:BusinessInput|null;referenceBefore:string|null;referenceAfter:string|null};
  const changes:Change[]=[];
  for(const {row,product,market,period,index} of rows) {
    const group='sales:'+product+':'+market;
    const current=s.inputs.filter(isBusiness).filter(input=>input.module==='commercial'&&input.productKey===product&&input.marketKey===market);
    const previous=current.filter(input=>input.periodKey===period&&input.conversion.businessGroup===group);
    const sourceCount=s.sources.length;
    try {
      if((row.action==='update')!==!!previous.length)invalid('This annual forecast changed. Reload and review the record.');
      if(previous.some(input=>input.conversion.referenceOnly))invalid('This forecast source is reference only.');
      if(typeof row.currency!=='string'||!Object.hasOwn(s.policy.currencyScales,row.currency))invalid('Select a configured currency.');
      if(row.values&&typeof row.values==='object'&&Object.hasOwn(row.values,'annual_reduction')) {
        let inherited:BusinessInput|undefined;
        for(let i=index-1;i>=0;i--) {
          const prior=current.filter(input=>input.periodKey===periods[i].key&&input.conversion.businessGroup===group);
          inherited=prior.find(input=>input.conversion.businessField==='sales_price');
          if(inherited||!prior.some(input=>input.conversion.businessField==='annual_reduction'))break;
        }
        if(!inherited?.currency||!businessFx(s,inherited.currency,inherited.periodKey))invalid('A price reduction requires an effective quote in the previous period.');
        if(row.currency!==inherited?.currency)invalid('Use the previous effective quote currency for an annual reduction.');
      }
      let values=row.values;
      let forecastInput=row.forecastInput===true;
      const previousDemand=previous.find(input=>input.conversion.businessField==='configuration')?.conversion.sharedDemandKey;
      const demandKey=Object.hasOwn(row,'sharedDemandKey')?row.sharedDemandKey:previousDemand;
      if(demandKey!=null){
        const demand=s.inputs.find(input=>input.key===financeKey(demandKey)&&input.metricKey===sharedDemandMetric);
        if(!demand||demand.marketKey!==market||demand.periodKey!==period)
          invalid('The shared demand must belong to this market and year.');
        if(!values||typeof values!=='object'||Array.isArray(values)||!Object.hasOwn(values,'configuration')||
          Object.hasOwn(values,'vehicles')||Object.hasOwn(values,'planned_volume'))
          invalid('Use Forecast volume to change a linked forecast. Shared demand and local volume inputs cannot be combined.');
      }
      const future=previous.find(input=>input.conversion.businessField==='future_annual_reduction');
      if(!forecastInput&&future&&values&&typeof values==='object'&&!Array.isArray(values)&&Object.hasOwn(values,'sales_price')&&
        !Object.hasOwn(values,'future_annual_reduction')){
        // Legacy source and batch clients cannot express the forward rule when updating an independent quote.
        values={...values,future_annual_reduction:future.value};forecastInput=true;
      }
      const entered=previous.find(input=>input.conversion.businessField==='planned_volume');
      if(entered&&!demandKey&&!row.useCalculatedVolume&&values&&typeof values==='object'&&!Array.isArray(values)&&!Object.hasOwn(values,'planned_volume')){
        // Older clients send complete pricing records without the optional volume. Preserve it on price-only edits.
        const submitted=values as Record<string,unknown>;
        const driversUnchanged=['vehicles','configuration','units_per_vehicle'].every(field=>{
          const old=previous.find(input=>input.conversion.businessField===field);
          return old&&Object.hasOwn(submitted,field)&&Decimal.from(fixedDecimal(submitted[field])).cmp(Decimal.from(old.value))===0;
        });
        if(driversUnchanged)values={...submitted,planned_volume:entered.value};
      }
      const added=addBusinessRecord(s,{collection:'business',recordType:'commercial',productKey:product,marketKey:market,
        reference:row.reference,currency:row.currency,values},[period],previous,forecastInput);
      if(demandKey)added.find(input=>input.conversion.businessField==='configuration')!.conversion.sharedDemandKey=demandKey;
      const old=new Map(previous.map(input=>[input.key,input]));
      const updated=new Map(added.map(input=>[input.key,input]));
      const replaced=new Set([...old.keys(),...updated.keys()]);
      const reference=(input:BusinessInput|null)=>input?s.sources.find(source=>source.key===input.sourceKey)?.externalKey??null:null;
      const changed:Change[]=[];
      for(const key of replaced){
        const before=old.get(key)??null,after=updated.get(key)??null;
        if(before&&after&&before.sourceKey===after.sourceKey&&before.currency===after.currency&&
          before.conversion.sharedDemandKey===after.conversion.sharedDemandKey&&Decimal.from(before.value).cmp(Decimal.from(after.value))===0)
          updated.set(key,before);
        else {
          if(after)after.conversion.annualForecastEntry=true;
          changed.push({before,after,referenceBefore:reference(before),referenceAfter:reference(after)});
        }
      }
      s.inputs.length-=added.length;
      if(changed.length) {
        if(row.forecastInput===true){
          const first=updated.values().next().value;
          if(first&&first.conversion.forecastInput!==true)updated.set(first.key,{...first,conversion:{...first.conversion,forecastInput:true}});
        }
        s.inputs=[...s.inputs.filter(input=>!old.has(input.key)),...updated.values()];
        changes.push(...changed);
      } else {
        s.sources.length=sourceCount;
      }
    } catch(error) {
      invalid((periods[index]?.label??period)+' / '+market+': '+(error instanceof Error?error.message:String(error)));
    }
  }
  if(changes.length>200)invalid('At most 200 changed forecast fields may be submitted together.');
  if(!changes.length&&!allowUnchanged)invalid('The forecast records already match the saved inputs.');
  return changes;
}

export function businessValue(b:CalculationBuilder,row:FinanceInput):Value {
  const id='input:'+row.key;
  const prior=b.values.get(id+':fx')??b.values.get(id+':converted')??b.values.get(id);
  if(prior)return prior;
  const src=b.snapshot.sources.find(source=>source.key===row.sourceKey),q=originalUnitPrice(row as BusinessInput);
  const label=String(row.conversion.label??row.metricKey);
  if(row.currency&&!archived(b.snapshot))return b.money({id,sourceKey:row.sourceKey,inputKey:row.key,role:label,
    unit:row.unit,currency:row.currency,periods:[row.periodKey],value:q.text(),status:'ok',sheet:src?.sheet,cell:src?.cell},q,b.snapshot.currency,row.periodKey);
  const fx=row.currency?businessFx(b.snapshot,row.currency,row.periodKey):null;
  const input=b.input({id,sourceKey:row.sourceKey,inputKey:row.key,role:label,unit:row.unit,currency:row.currency,
    periods:[row.periodKey],value:q.text(),status:'ok',sheet:src?.sheet,cell:src?.cell},q);
  if(!row.currency||fx?.rate.cmp(ONE)===0&&!fx.source)return input;
  const fxInput=b.input({id:'fx:'+row.currency+':'+row.periodKey,sourceKey:fx?.source?.key??null,inputKey:fx?.input?.key??null,
    role:'Documented FX to calculation currency',unit:(archived(b.snapshot)?'CNY':b.snapshot.currency)+'/'+row.currency,currency:null,
    periods:[row.periodKey],value:fx?.rate.text()??null,status:fx?'ok':'missing_input',sheet:fx?.source?.sheet,cell:fx?.source?.cell},fx?.rate??null);
  return b.calc(id+':converted',row.metricKey,[input,fxInput],([value,rate])=>value.mul(rate),{periods:[row.periodKey],formula:'Quote × source FX'});
}

export function landedPartCost(count:Decimal,quote:Decimal,clearing:Decimal) {
  const landed=quote.add(clearing);
  if(landed.n<0n)throw Error('Landed unit cost cannot be negative.');
  return count.mul(landed);
}

export function businessPart(b:CalculationBuilder,period:string,group:string,rows:BusinessInput[],base:string):Value|null {
  const find=(field:BusinessField)=>rows.find(row=>row.conversion.businessField===field);
  const qty=find('part_quantity'),price=find('part_price'),landed=find('landed_adjustment');
  if(!qty||!price||!landed)return null;
  return b.calc('landed:'+period+':'+group,'landed_contribution',[qty,price,landed].map(row=>businessValue(b,row)),
    ([count,quote,clearing])=>landedPartCost(count,quote,clearing),
    {unit:base+'/piece',currency:base,periods:[period],productScope:[qty.productKey!],formula:'Quantity × (converted quote + landed adjustment per part)'});
}

export function businessGroups(rows:BusinessInput[]) {
  const groups=new Map<string,BusinessInput[]>();
  for(const row of rows) {
    const group=row.conversion.businessGroup,items=groups.get(group);
    if(items)items.push(row);else groups.set(group,[row]);
  }
  return groups;
}
