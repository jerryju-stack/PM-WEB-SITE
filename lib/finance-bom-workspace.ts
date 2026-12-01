import {assemblyExpansion} from './finance-assembly-expansion.ts';
import {assemblyView,type AssemblyScope} from './finance-assembly-workspace.ts';
import {archived,businessFx,businessInputs,businessSlug,landedPartCost,makeBusinessInput,validateBusinessChange} from './finance-business.ts';
import type {BusinessField,BusinessInput} from './finance-business.ts';
import type {CalculationOutput,CalculationReport} from './finance-calculation-types.ts';
import {fixedDecimal} from './finance-contracts.ts';
import type {FinanceSnapshot,FinanceSource} from './finance-contracts.ts';
import {invalid} from './contracts.ts';
import {Decimal,ZERO,sum} from './finance-decimal.ts';
import {bomFingerprint,originalUnitPrice} from './finance-bom-model.ts';

const scopeKey=(product:string,market:string|null,period:string)=>JSON.stringify([product,market,period]);
const exact=(output:CalculationOutput|undefined)=>output?.exact?
  new Decimal(BigInt(output.exact.numerator),BigInt(output.exact.denominator)):null;
const currencyOf=(s:FinanceSnapshot)=>archived(s)?'CNY':s.currency;
const fieldValue=(input:BusinessInput|undefined)=>input?originalUnitPrice(input):null;
const archiveAddress=(sheet:string|null|undefined,cell:string|null|undefined)=>{
  const row=/^[A-Z]+(\d+)$/.exec(cell??'')?.[1];
  return sheet&&row?sheet+'!'+row:null;
};
const append=<T>(index:Map<string,T[]>,key:string,item:T)=>{
  const list=index.get(key);
  if(list)list.push(item);else index.set(key,[item]);
};

function itemize(snapshot:FinanceSnapshot,inputs:BusinessInput[],basis:FinanceSnapshot,report?:CalculationReport) {
  const groups=new Map<string,BusinessInput[]>(),quotes=new Map<string,BusinessInput[]>(),sources=new Map(snapshot.sources.map(row=>[row.key,row]));
  const archiveQuotes=new Map<string,BusinessInput[]>();
  const old=archived(snapshot),originalPeriod=snapshot.periods.find(row=>row.metadata.ordinal===1)?.key;
  const currency=currencyOf(snapshot),basisCurrency=currencyOf(basis);
  const persisted=new Set(snapshot.inputs.map(row=>row.key));
  const activeProducts=new Set(snapshot.products.filter(product=>product.metadata.active!==false).map(product=>product.key));
  const basisPeriods=new Set(basis.periods.map(row=>row.key));
  const rates=new Map<string,Decimal|null>();
  const rateFor=(code:string,period:string)=>{
    const key=code+':'+period;
    if(!rates.has(key))rates.set(key,businessFx(basis,code,period)?.rate??null);
    return rates.get(key)??null;
  };
  for(const input of inputs){
    if(input.module!=='bom'||!input.productKey)continue;
    const meta=input.conversion;
    if(meta.businessField==='tooling'&&meta.assetKey){
      append(quotes,meta.assetKey,input);
      const source=sources.get(input.sourceKey),address=archiveAddress(source?.sheet,source?.cell);
      if(old&&address)append(archiveQuotes,JSON.stringify([input.productKey,input.marketKey,address]),input);
    }
    if(old&&meta.origin&&input.periodKey!==originalPeriod&&!persisted.has(input.key))continue;
    append(groups,JSON.stringify([input.productKey,input.marketKey,input.periodKey,meta.businessGroup]),input);
  }
  const lines=[...groups].flatMap(([id,rows])=>{
    const field=(key:BusinessField)=>rows.find(row=>row.conversion.businessField===key);
    const quantity=field('part_quantity'),price=field('part_price'),adjustment=field('landed_adjustment'),ownTooling=field('tooling');
    if(!quantity&&!price&&!adjustment)return [];
    const first=(quantity??price??adjustment)!,meta=first.conversion;
    const {productKey,marketKey:market,periodKey:period}=first,product=productKey!;
    const rate=price?.currency&&basisPeriods.has(period)?rateFor(price.currency,period):null;
    const baseRate=currency===basisCurrency?Decimal.from(1):rateFor(currency,period);
    const qty=fieldValue(quantity),unitPrice=fieldValue(price),landing=fieldValue(adjustment);
    const output=report?.outputs['landed:'+period+':'+meta.businessGroup];
    const fallback=old&&period===originalPeriod&&meta.origin&&meta.referenceOnly&&typeof meta.archiveContribution==='string'?
      Decimal.from(meta.archiveContribution):null;
    const convertedAdjustment=landing&&baseRate?landing.mul(baseRate):null;
    let cost=output?exact(output):null;
    if(!output&&qty&&unitPrice&&rate&&convertedAdjustment&&unitPrice.mul(rate).add(convertedAdjustment).n>=0n)
      cost=landedPartCost(qty,unitPrice.mul(rate),convertedAdjustment);
    if(fallback&&baseRate)cost??=fallback.mul(baseRate);
    const quantitySource=sources.get(first.sourceKey),address=archiveAddress(quantitySource?.sheet,quantitySource?.cell);
    const archiveMatches=old&&address?archiveQuotes.get(JSON.stringify([product,market,address])):undefined;
    const matched=archiveMatches&&archiveMatches.length>1?archiveMatches.filter(row=>row.periodKey===period):archiveMatches;
    const linked=meta.toolingAssetKey??ownTooling?.conversion.assetKey??(matched?.length===1?matched[0].conversion.assetKey:undefined);
    // A line without an explicit asset can receive one quote for its whole forecast horizon.
    const assetKey=linked??'bom-tool:'+businessSlug(JSON.stringify([product,market,meta.businessGroup]));
    const options=quotes.get(assetKey)??[];
    const asset=linked??(options.length?assetKey:null);
    const tooling=options.length===1?options[0]:undefined;
    const toolingEntry=!options.length&&(linked||!archiveMatches?.length)&&activeProducts.has(product)&&period!==snapshot.policy.cashFlowOriginPeriod?
      assetKey:null;
    const evidence=rows.map(row=>sources.get(row.sourceKey)).filter(source=>!!source);
    const source=sources.get((price??first).sourceKey);
    return [{id,product,market,period,part:String(meta.partNumber??meta.label),name:String(meta.partName??''),
      supplier:String(meta.supplier??''),unit:String(meta.partUnit??'pieces'),qty,rate,cost,asset,quantity,price,adjustment,tooling,toolingEntry,
      costIssue:cost!==null?null:!qty?'Missing usage':!unitPrice?'Missing supplier quote':!rate?'Missing quote FX':!landing?'Missing landed adjustment':'Invalid landed cost',
      reference:source?.externalKey??'',evidence:[...new Set(evidence.map(item=>item.externalKey))],archiveAddress:address,
      address:source?.sheet&&source.cell?source.sheet+'!'+source.cell:null}];
  });
  return {lines,quotes};
}

export function bomToolingEditor(snapshot:FinanceSnapshot){
  const {lines,quotes}=itemize(snapshot,businessInputs(snapshot),snapshot);
  const targets=new Map(lines.flatMap(line=>{
    const anchor=line.quantity??line.price??line.adjustment;
    return anchor&&line.toolingEntry?[[anchor.key,{anchor,asset:line.toolingEntry}] as const]:[];
  }));
  return (change:Record<string,unknown>,periods:string[])=>{
    if(Object.keys(change).some(key=>!['collection','key','periodKey','value'].includes(key)))invalid('Unknown supplier tooling field.');
    const target=targets.get(String(change.key));
    if(!target)return invalid('Select a BOM line without a supplier tooling quote.');
    const {anchor,asset}=target,period=anchor.periodKey;
    if(change.periodKey!==period||!periods.includes(period))invalid('The BOM line is outside the selected period.');
    if(quotes.has(asset))invalid('This supplier tooling asset already has a quote.');
    const value=fixedDecimal(change.value),currency=currencyOf(snapshot);
    if(value.scale!==snapshot.policy.currencyScales[currency])invalid('Tooling amount must match the project currency precision.');
    const group=anchor.conversion.businessGroup,part=String(anchor.conversion.partNumber??anchor.conversion.label);
    const source:FinanceSource={key:'p08-entry:'+businessSlug('bom-tooling:'+asset),system:'p08_business_entry',
      externalKey:'Supplier tooling · '+part,fingerprint:null,sheet:null,cell:null,owner:'Purchasing',observation:'budget',
      mappingStatus:'mapped',originalCurrency:currency,originalUnit:currency,originalPeriod:period,effectiveFrom:snapshot.asOf,effectiveTo:null,
      metadata:{businessGroup:group,bomLineKey:anchor.key}};
    const row=makeBusinessInput(snapshot,{field:'tooling',group,label:part,product:anchor.productKey!,market:anchor.marketKey,period,
      source,value:Decimal.from(value),currency,metadata:{assetKey:asset,partNumber:part}});
    validateBusinessChange(snapshot,row,value);
    if(snapshot.sources.some(item=>item.key===source.key)||snapshot.inputs.some(item=>item.key===row.key))invalid('This tooling entry already exists.');
    snapshot.sources.push(source);snapshot.inputs.push(row);quotes.set(asset,[row]);
    return row;
  };
}

export function bomWorkspace(snapshot:FinanceSnapshot,report:CalculationReport,baseline?:FinanceSnapshot|null,rows=businessInputs(snapshot)) {
  const currency=currencyOf(snapshot),scale=snapshot.policy.currencyScales[currency];
  const money=(value:Decimal|null)=>value?.text(scale)??null;
  const amount=(value:Decimal|null)=>value?.text(12).replace(/\.?0+$/,'')??null;
  const total=(values:(Decimal|null)[])=>values.some(value=>value===null)?null:sum(values as Decimal[]);
  const ratio=(numerator:Decimal|null,denominator:Decimal|null)=>numerator&&denominator?.n?numerator.div(denominator):null;
  const percent=(numerator:Decimal|null,denominator:Decimal|null)=>ratio(numerator,denominator)?.mul(Decimal.from(100)).text(2)??null;
  const products=snapshot.products.filter(item=>item.metadata.active!==false).map(({key,label})=>({key,label}));
  const markets=snapshot.markets.map(({key,label,metadata})=>({key,label,product:typeof metadata.productKey==='string'?metadata.productKey:null}));
  const periods=snapshot.periods.filter(period=>period.key!==snapshot.policy.cashFlowOriginPeriod)
    .sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal))
    .map(({key,label,metadata})=>({key,label,planned:metadata.commercialYear===true}));
  const basis=snapshot;
  const {lines,quotes}=itemize(snapshot,rows,basis,report);
  const prior=baseline?itemize(baseline,businessInputs(baseline),basis).lines:[];
  type Line=typeof lines[number];
  const currentScopes=new Map<string,Line[]>(),priorScopes=new Map<string,Line[]>();
  for(const line of lines)append(currentScopes,scopeKey(line.product,line.market,line.period),line);
  for(const line of prior)append(priorScopes,scopeKey(line.product,line.market,line.period),line);
  const applicable=(index:Map<string,Line[]>,product:string,market:string|null,period:string)=>[
    ...(index.get(scopeKey(product,null,period))??[]),...(market?index.get(scopeKey(product,market,period))??[]:[])
  ];
  const issues=new Set<string>();
  const usage=new Map<string,{market:string|null;volume:string|null;demand:string|null}[]>();
  const material=(items:Line[],volume:Decimal|null,known=false)=>{
    if(volume?.n===0n)return ZERO;
    if(!volume||!items.length)return known?ZERO:null;
    const cost=known?sum(items.flatMap(line=>line.cost?[line.cost]:[])):total(items.map(line=>line.cost));
    return cost?.mul(volume)??null;
  };
  const reportPeriod=new Map(report.periods.map((key,index)=>[key,index]));
  const plannedScopes=new Set(rows.filter(row=>row.module==='commercial').map(row=>JSON.stringify([row.productKey,row.periodKey])));
  const expand=assemblyExpansion(snapshot,basis),expandPrior=baseline&&assemblyExpansion(baseline,basis);
  const assemblyScopes:AssemblyScope[]=[],scopeCosts:{product:string;market:string|null;period:string;volume:string|null;direct:string|null}[]=[];
  const productResults=products.map(product=>{
    const years=periods.flatMap(period=>{
      const forecast=report.products[product.key]?.periodic[reportPeriod.get(period.key)??-1];
      const allowed=markets.filter(market=>!market.product||market.product===product.key);
      const forecastMarkets=allowed.filter(market=>forecast?.['market_volume_'+market.key]);
      const productVolume=exact(forecast?.volume);
      const hasForecastInputs=plannedScopes.has(JSON.stringify([product.key,period.key]));
      if(!productVolume&&!forecastMarkets.length&&!hasForecastInputs&&!period.planned)return [];
      const scopedVolumes=forecastMarkets.length?forecastMarkets.map(market=>({market:market.key as string|null,
        volume:exact(forecast?.['market_volume_'+market.key])})):
        [{market:allowed.length===1?allowed[0].key:null,volume:productVolume}];
      const pieces=total(scopedVolumes.map(scope=>scope.volume));
      const sales=exact(forecast?.revenue??forecast?.reported_revenue);
      const costs=scopedVolumes.map(({market,volume})=>{
        const items=applicable(currentScopes,product.key,market,period.key);
        for(const item of items)append(usage,item.id,{market,volume:amount(volume),
          demand:amount(volume?.n===0n?ZERO:volume&&item.qty?volume.mul(item.qty):null)});
        if(volume===null)issues.add('Missing forecast volume');
        if(volume?.n&&!items.length)issues.add('Forecast scope has no itemized BOM');
        const result=expand?.(product.key,market,period.key),priorResult=expandPrior?.(product.key,market,period.key);
        if(result){
          assemblyScopes.push({product:product.key,market,period:period.key,volume,result});
          if(volume?.n)for(const path of result.paths)if(path.costIssue)issues.add(path.costIssue);
        }
        const spend=(cost:Decimal|null)=>volume?.n===0n?ZERO:cost&&volume?cost.mul(volume):null;
        if(!result&&volume?.n)for(const item of items)if(item.costIssue)issues.add(item.costIssue);
        const direct=result?spend(result.direct):material(items,volume);
        scopeCosts.push({product:product.key,market,period:period.key,volume:amount(volume),direct:money(direct)});
        return {direct,known:(result?spend(result.known):material(items,volume,true))??ZERO,
          prior:priorResult?spend(priorResult.direct):material(applicable(priorScopes,product.key,market,period.key),volume)};
      });
      return [{key:period.key,pieces,sales:sales??(pieces?.n===0n?ZERO:null),direct:total(costs.map(row=>row.direct)),
        known:sum(costs.map(row=>row.known)),prior:total(costs.map(row=>row.prior))}];
    });
    return {...product,years,pieces:total(years.map(row=>row.pieces)),sales:total(years.map(row=>row.sales)),
      direct:total(years.map(row=>row.direct)),known:sum(years.map(row=>row.known)),prior:total(years.map(row=>row.prior))};
  });
  const hasForecast=productResults.some(row=>row.years.length);
  if(!hasForecast)issues.add('No forecast volume is recorded');
  const pieces=hasForecast?total(productResults.map(row=>row.pieces)):null,sales=hasForecast?total(productResults.map(row=>row.sales)):null;
  const direct=issues.size?null:total(productResults.map(row=>row.direct)),before=total(productResults.map(row=>row.prior));
  const known=sum(productResults.map(row=>row.known));
  const toolingIssues=new Set<string>();
  const toolingAmounts=[...quotes.values()].flatMap(options=>{
    if(options.length!==1){
      toolingIssues.add('Conflicting supplier tooling quotes');
      return [];
    }
    const quote=options[0],value=fieldValue(quote)!;
    const rate=quote.currency?businessFx(snapshot,quote.currency,quote.periodKey)?.rate:null;
    if(!rate&&value.n!==0n)toolingIssues.add('Missing tooling FX');
    return rate?[value.mul(rate)]:value.n===0n?[ZERO]:[];
  });
  if(!lines.length||issues.has('Forecast scope has no itemized BOM')||lines.some(row=>(row.qty?.n??1n)>0n&&!row.tooling))
    toolingIssues.add('Supplier tooling coverage is incomplete');
  const knownTooling=sum(toolingAmounts);
  const toFields=(row:BusinessInput|undefined)=>row?{
    key:row.key,value:row.value,currency:row.currency,period:row.periodKey,product:row.productKey,market:row.marketKey,
    readOnly:row.conversion.referenceOnly===true,source:row.sourceKey
  }:null;
  const rates=Object.fromEntries(periods.map(period=>[period.key,Object.fromEntries(Object.keys(snapshot.policy.currencyScales)
    .map(code=>[code,amount(businessFx(snapshot,code,period.key)?.rate??null)]))]));
  const model=snapshot.materialBom,uses=new Map(model?.usages.map(u=>[u.key,u])),chosen=new Map(model?.selections.map(q=>[q.key,q])),revisions=new Map(model?.quotes.map(q=>[q.key,q]));
  const legacyCatalog=new Map<string,Set<string>>();
  for(const line of lines){
    const meta=line.quantity?.conversion;
    if(meta?.partNumber){
      const k=JSON.stringify([meta.partSystem??'project-catalog',meta.partNumber]),specs=legacyCatalog.get(k)??new Set<string>();
      specs.add(JSON.stringify([meta.specification,meta.partUnit]));legacyCatalog.set(k,specs);
    }
  }
  const rootCosts=new Map<string,{spend:Decimal;pieces:Decimal;complete:boolean;unit:Decimal|null}>();
  for(const {volume,result} of assemblyScopes){
    const units=new Map<string,Decimal|null>();
    for(const p of result.paths){
      const prev=units.has(p.root)?units.get(p.root):ZERO;
      units.set(p.root,prev&&p.direct?prev.add(p.direct):null);
    }
    for(const [key,unit] of units){
      const cost=rootCosts.get(key)??{spend:ZERO,pieces:ZERO,complete:true,unit};
      if(volume&&unit){cost.spend=cost.spend.add(volume.mul(unit));cost.pieces=cost.pieces.add(volume);}
      else if(volume?.n!==0n)cost.complete=false;
      rootCosts.set(key,cost);
    }
  }
  const items=lines.map(({qty,rate,cost,quantity,price,adjustment,tooling,...row})=>{
    const use=quantity&&uses.get(quantity.key),sel=use?.selection?chosen.get(use.selection):null,q=sel&&revisions.get(sel.quote);
    const rootCost=quantity&&rootCosts.get(quantity.key);
    if(rootCost){
      cost=rootCost.complete?(rootCost.pieces.n?rootCost.spend.div(rootCost.pieces):rootCost.unit):null;
      row.costIssue=cost?null:'Incomplete assembly cost';
    }
    const meta=quantity?.conversion,scope=JSON.stringify([meta?.partSystem??'project-catalog',meta?.partNumber]);
    const legacyId=!archived(snapshot)&&meta?.partNumber&&meta.partUnit&&legacyCatalog.get(scope)?.size===1?'material-'+businessSlug(scope):null;
    const field=toFields(price),sharedQuote=q&&field&&sel?{...field,key:sel.key,value:q.amount,readOnly:false}:null;
    return {...row,qty:amount(qty),rate:amount(rate),cost:cost?.text(Math.max(scale,12))??null,
      confirmedUnit:typeof meta?.partUnit==='string'?meta.partUnit:null,
      material:use?.material??legacyId,sharedQuote,baseQuantity:q?.baseQuantity??'1',basis:q?.basis??'1',priceUnit:q?.priceUnit??row.unit,
      quantity:toFields(quantity),price:field,adjustment:toFields(adjustment),tooling:toFields(tooling),usage:usage.get(row.id)??[]};
  });
  const groups=new Map<string,typeof items>();
  for(const item of items)append(groups,item.material??item.id,item);
  const exactLines=new Map(lines.map(l=>[l.id,l]));
  const materials=[...groups].map(([key,group])=>{
    let demand=ZERO,purchase=ZERO,directSpend=ZERO;
    let hasDemand=false,hasPurchase=false,hasDirect=false;
    const issues=new Set<string>(),prices=new Set<string>();
    for(const line of group){
      if(!line.material)issues.add('Unconfirmed material or unit');
      if(!line.price)issues.add('Missing quote');
      else prices.add(line.sharedQuote?.key??JSON.stringify([line.reference,line.supplier,line.price.currency,line.price.value,line.period]));
      if(!line.usage.length||line.usage.some(u=>u.demand===null))issues.add('Missing demand');
      if(line.costIssue)issues.add(line.costIssue);
      for(const u of line.usage){
        if(u.demand!==null){
          const raw=exactLines.get(line.id)!;
          const count=raw.qty&&u.volume!==null?raw.qty.mul(Decimal.from(u.volume)):Decimal.from(u.demand);
          hasDemand=true;demand=demand.add(count);
          if(raw.price&&raw.rate){hasPurchase=true;purchase=purchase.add(count.mul(originalUnitPrice(raw.price)).mul(raw.rate));}
        }
        const cost=exactLines.get(line.id)!.cost;
        if(u.volume!==null&&cost){hasDirect=true;directSpend=directSpend.add(Decimal.from(u.volume).mul(cost));}
      }
    }
    return {key,part:group[0].part,unit:group[0].confirmedUnit??'unit pending',priceCount:prices.size,demand:hasDemand?amount(demand):null,purchase:hasPurchase?money(purchase):null,direct:hasDirect?money(directSpend):null,
      issues:[...issues],lines:group.map(l=>l.id)};
  });
  const quoteHistory=model?.selections.map(s=>({selection:s.key,active:s.quote,revisions:model.quotes.filter(q=>q.material===s.material&&q.condition===s.condition&&q.period===s.period)
    .map(q=>({key:q.key,revision:q.revision,currency:q.currency,amount:q.amount,basis:q.basis,unit:q.priceUnit}))}))??[];
  const expansion=expand&&model?assemblyView(model,assemblyScopes,scale):null;
  const byUsage=new Map(items.map(item=>[item.quantity?.key,item.id]));
  const assemblyMaterials=expansion?.materials.map(m=>({...m,lines:m.roots.flatMap(root=>byUsage.has(root)?[byUsage.get(root)!]:[])}));
  return {currency,scale,periods,markets,rates,scopeCosts,materials:assemblyMaterials??materials,quoteHistory,shared:!!model,
    structure:model?{revisions:model.assembly?.revisions??[],positions:model.assembly?.positions??[],bindings:model.assembly?.bindings??[],
      catalog:model.materials.map(m=>({key:m.key,part:m.part??m.key,unit:m.unit})),
      selections:model.selections.map(sel=>({...sel,amount:revisions.get(sel.quote)!.amount,currency:revisions.get(sel.quote)!.currency}))}:null,expansion,
    migrationFingerprint:!model&&!archived(snapshot)?bomFingerprint(snapshot):null,
    metrics:{piece:money(ratio(direct,pieces)),tooling:toolingIssues.size?null:money(knownTooling),ratio:percent(direct,sales),
      delta:money(baseline&&pieces&&direct&&before?direct.sub(before):null),direct:money(direct),sales:money(sales),pieces:amount(pieces),
      knownDirect:money(known),knownTooling:money(knownTooling),toolingAssets:toolingAmounts.filter(value=>value.n>0n).length,
      materialIssues:[...issues],toolingIssues:[...toolingIssues],deltaIssue:!baseline?'No comparable approved baseline':!before||!direct?'Current or approved BOM coverage is incomplete':null},
    products:productResults.map(row=>({key:row.key,label:row.label,pieces:amount(row.pieces),sales:money(row.sales),direct:money(row.direct),
      known:money(row.known),piece:money(ratio(row.direct,row.pieces)),ratio:percent(row.direct,row.sales),
      years:row.years.map(year=>({key:year.key,pieces:amount(year.pieces),sales:money(year.sales),direct:money(year.direct),piece:money(ratio(year.direct,year.pieces))}))})),
    lines:items,
    quoteOptions:[...quotes].flatMap(([key,options])=>options.length===1?[{key,label:options[0].conversion.label}]:[])
  };
}
