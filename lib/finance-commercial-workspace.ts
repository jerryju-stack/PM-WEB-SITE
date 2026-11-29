import type {CalculationOutput,CalculationReport} from './finance-calculation-types.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import {sharedDemandMetric} from './finance-contracts.ts';
import {archived,businessFx,businessGroups} from './finance-business.ts';
import type {BusinessField,BusinessInput} from './finance-business.ts';
import {Decimal} from './finance-decimal.ts';
import {screenMetric} from './finance-workspace.ts';
import {salesForecastPeriods} from './finance-commercial-years.ts';

export function commercialEntryWorkspace(snapshot:FinanceSnapshot,inputs:BusinessInput[]) {
  const financialPeriods=snapshot.periods.filter(period=>period.key!==snapshot.policy.cashFlowOriginPeriod)
    .sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal))
    .map(({key,label,metadata})=>({key,label,year:metadata.calendarYear??null}));
  const active=new Set(salesForecastPeriods(snapshot).map(p=>p.key));
  const periods=financialPeriods.filter(p=>active.has(p.key));
  const products=snapshot.products.filter(product=>product.metadata.active!==false).map(({key,label})=>({key,label}));
  const markets=snapshot.markets.map(({key,label,metadata})=>({key,label,product:typeof metadata.productKey==='string'?metadata.productKey:null}));
  const fields=new Map<string,BusinessInput[]>();
  for(const input of inputs.filter(row=>row.module==='commercial')){
    const key=JSON.stringify([input.productKey,input.marketKey,input.periodKey]);
    const group=fields.get(key)??[];
    group.push(input);fields.set(key,group);
  }
  const sources=new Map(snapshot.sources.map(source=>[source.key,source.metadata.pendingReference===true?'':source.externalKey]));
  const demands=snapshot.inputs.filter(row=>row.metricKey===sharedDemandMetric&&active.has(row.periodKey)).map(row=>({
    key:row.key,market:row.marketKey!,period:row.periodKey,vehicle:String(row.conversion.vehicle),
    reference:sources.get(row.sourceKey)??'',vehicles:Decimal.from(row.value).text(0)
  }));
  const rows=[...fields.values()].map(group=>{
    const {productKey,marketKey,periodKey,sourceKey}=group[0];
    const quote=group.find(input=>input.conversion.businessField==='sales_price');
    const priceSource=quote?.sourceKey??sourceKey;
    return {product:productKey,market:marketKey,period:periodKey,currency:quote?.currency??null,
      sharedDemandKey:String(group.find(input=>input.conversion.sharedDemandKey)?.conversion.sharedDemandKey??''),
      reference:sources.get(priceSource)??'',values:Object.fromEntries(group.map(input=>[input.conversion.businessField,input.value])),
      readOnly:group.some(input=>input.conversion.referenceOnly||input.conversion.businessGroup!=='sales:'+productKey+':'+marketKey)};
  });
  return {periods,financialPeriods,originPeriod:snapshot.policy.cashFlowOriginPeriod,products,markets,demands,rows,currency:snapshot.currency,currencies:Object.keys(snapshot.policy.currencyScales)};
}

const exact=(output:CalculationOutput|undefined)=>output?.exact?
  new Decimal(BigInt(output.exact.numerator),BigInt(output.exact.denominator)):null;

export function commercialWorkspace(snapshot:FinanceSnapshot,report:CalculationReport,inputs:BusinessInput[]){
  const currency=archived(snapshot)?'CNY':snapshot.currency;
  const scale=snapshot.policy.currencyScales[currency];
  const reportPeriods=new Map(report.periods.map((key,index)=>[key,index]));
  const sharedDemands=new Map(snapshot.inputs.filter(row=>row.metricKey===sharedDemandMetric).map(row=>[row.key,Decimal.from(row.value)]));
  const yearly=new Map<string,BusinessInput[]>();
  for(const row of inputs.filter(row=>row.module==='commercial')){
    const key=row.periodKey;
    const group=yearly.get(key)??[];
    group.push(row);
    yearly.set(key,group);
  }
  const products=snapshot.products.filter(item=>item.metadata.active!==false);
  const hasVolume=(key:string)=>products.some(product=>{
      const row=report.products[product.key]?.periodic[reportPeriods.get(key)??-1];
      return (exact(row?.volume)?.n??0n)>0n;
  });
  const explicit=snapshot.periods.some(p=>p.metadata.salesForecastClosed!==undefined);
  const horizon=salesForecastPeriods(snapshot);
  const forecasts=horizon.filter(period=>explicit||yearly.has(period.key)||hasVolume(period.key)||period.metadata.commercialYear===true);
  // Older snapshots can have trailing placeholder records with no production. Keep explicitly entered zero years visible.
  const lastProduction=forecasts.findLastIndex(period=>period.metadata.commercialYear===true||hasVolume(period.key)||
    yearly.get(period.key)?.some(row=>row.conversion.annualForecastEntry===true));
  const production=explicit||lastProduction<0?forecasts:forecasts.slice(0,lastProduction+1);
  const periodRows=production.map(period=>({key:period.key,label:period.label}));

  function marketRows(period:FinanceSnapshot['periods'][number]){
    const groups=[...businessGroups(yearly.get(period.key)??[]).values()];
    const inherited=products.flatMap(product=>snapshot.markets.flatMap(market=>{
      if(groups.some(rows=>rows[0].productKey===product.key&&rows[0].marketKey===market.key))return [];
      const row=report.products[product.key]?.periodic[reportPeriods.get(period.key)??-1];
      const price=exact(row?.['market_price_'+market.key]);
      return price?[{period:period.key,periodLabel:period.label,product:product.key,market:market.key,volume:null,wholeVolume:false,
        demand:null,configuration:null,units:null,unitPrice:price.text(scale),originalPrice:null,originalCurrency:null,quoteKey:null,revenue:null}]:[];
    }));
    return [...inherited,...groups.map(rows=>{
    const first=rows[0];
    const product=first.productKey,market=first.marketKey,tag=String(market);
    const field=(key:BusinessField)=>rows.find(row=>row.conversion.businessField===key);
    const input=(key:BusinessField)=>{const row=field(key);return row?Decimal.from(row.value):null;};
    const row=product?report.products[product]?.periodic[reportPeriods.get(period.key)??-1]:undefined;
    const demand=sharedDemands.get(String(field('configuration')?.conversion.sharedDemandKey))??input('vehicles');
    const configuration=input('configuration'),units=input('units_per_vehicle');
    const quoted=field('sales_price'),rawPrice=input('sales_price');
    const volume=exact(row?.['market_volume_'+tag])??input('planned_volume')??(demand&&configuration&&units?demand.mul(configuration).mul(units):null);
    const computed=row?.['market_price_'+tag];
    const rate=quoted?.currency?businessFx(snapshot,quoted.currency,period.key):null;
    const price=computed?exact(computed):rawPrice&&rate?rawPrice.mul(rate.rate):null;
    return {period:period.key,periodLabel:period.label,product,market,volume:volume?.text(0)??null,wholeVolume:volume?.d===1n,
      demand:demand?.text(0)??null,configuration:configuration?.mul(Decimal.from(100)).text(4)??null,
      units:units?.text(4)??null,unitPrice:price?.text(scale)??null,
      originalPrice:rawPrice?.text(6)??null,originalCurrency:quoted?.currency??null,quoteKey:quoted?.key??null,
      revenue:volume?.n===0n?'0':volume&&price?volume.mul(price).text(scale):null};
    })];
  }
  const markets=forecasts.flatMap(marketRows);
  function productYear(product:string,period:string){
    const row=report.products[product]?.periodic[reportPeriods.get(period)??-1];
    const volume=exact(row?.volume),revenue=exact(row?.revenue??row?.reported_revenue);
    return {period,volume:volume?.text(0)??null,
      unitPrice:volume?.n&&revenue?revenue.div(volume).text(scale):null,revenue:revenue?.text(scale)??null};
  }
  const matrix=products.map(({key,label})=>({key,label,years:production.map(period=>productYear(key,period.key))}));
  // The long read-only grid also needs reported values beyond the production summary.
  const extendedOverview=horizon.length>8?{
    productYears:horizon.filter(period=>!production.includes(period)).flatMap(period=>
      products.map(({key})=>({product:key,...productYear(key,period.key)}))),
    markets:horizon.filter(period=>!forecasts.includes(period)).flatMap(marketRows)
  }:null;
  // Removal affects every product, including years hidden in legacy sales summaries.
  const yearImpact=horizon.map(period=>{
    const totals=products.map(product=>report.products[product.key]?.periodic[reportPeriods.get(period.key)??-1]);
    const total=(metric:'volume'|'revenue',places:number)=>{
      let amount=Decimal.from(0);
      for(const row of totals){
        const value=exact(row?.[metric]);
        if(value)amount=amount.add(value);
        else if(metric!=='revenue'||exact(row?.volume)?.n!==0n)return null;
      }
      return amount.text(places);
    };
    return {key:period.key,volume:total('volume',0),revenue:total('revenue',scale)};
  });
  return {currency,periods:periodRows,products:matrix,markets,yearImpact,extendedOverview};
}

type CommercialWorkspace=ReturnType<typeof commercialWorkspace>;
export function commercialVersionChanges(before:CommercialWorkspace,after:CommercialWorkspace,
  scope:{product:string|null;period:string|null;market:string|null}){
  const index=(view:CommercialWorkspace)=>new Map([
    ...view.markets.filter(row=>row.product&&row.market),
    ...(!scope.market?view.products.flatMap(product=>product.years.map(year=>({...year,product:product.key,market:null}))):[])
  ].filter(row=>(!scope.product||row.product===scope.product)&&(!scope.period||row.period===scope.period)&&
    (!scope.market||row.market===scope.market)).map(row=>[JSON.stringify([row.product,row.market??'',row.period]),row]));
  const left=index(before),right=index(after);
  return [...new Set([...left.keys(),...right.keys()])].flatMap(key=>{
    const a=left.get(key),b=right.get(key);
    return (['volume','unitPrice'] as const).flatMap(field=>{
      const old=a?.[field]??null,next=b?.[field]??null;
      if(old===next&&(field==='volume'||old===null||before.currency===after.currency))return [];
      return [{key,field,before:old,after:next}];
    });
  });
}

export function materialCostSchedule(report:CalculationReport,inputs:BusinessInput[]){
  const quotedScopes=new Set(inputs.filter(input=>input.module==='bom'&&input.conversion.businessField==='part_price'&&
    (!input.conversion.origin||input.periodKey===report.periods[1])).map(input=>input.productKey+':'+input.periodKey));
  return Object.entries(report.products).flatMap(([product,data])=>data.periodic.flatMap((row,index)=>{
    const volume=exact(row.volume),material=exact(row.material);
    if(!volume||volume.n<=0n)return [];
    const period=report.periods[index];
    return [{product,period,unitCost:material?.div(volume).text(4)??null,material:material?.text(8)??null,currency:row.material?.currency??report.currency,
      hasItemQuotes:quotedScopes.has(product+':'+period)}];
  }));
}

const plantCosts=[
  ['variable','Variable manufacturing overhead','Per piece','voh'],
  ['fixed','Fixed manufacturing overhead','Period total','foh'],
  ['scrap','Scrap','Percentage of sales','scrap'],
  ['warranty','Warranty','Percentage of sales',null],
  ['packaging','Packaging and freight','Per piece',null],
  ['launch','Launch','One-time period total',null],
  ['allocation','Corporate allocation','Period total','allocations']
] as const;

export function factoryCostWorkspace(snapshot:FinanceSnapshot,report:CalculationReport,inputs:BusinessInput[],period:string,productFilter:string|null,includeHorizon=false) {
  if(snapshot.policy.rules.model==='cash_series')return [];
  const selected=productFilter&&Object.hasOwn(report.products,productFilter)?productFilter:null;
  const currency=archived(snapshot)?'CNY':snapshot.currency;
  const moneyScale=snapshot.policy.currencyScales[currency];
  const inputByScope=new Map(inputs.filter(input=>input.module==='factory').map(input=>
    [JSON.stringify([input.productKey,input.periodKey,input.conversion.businessField]),input]));
  const sources=new Map(snapshot.sources.map(source=>[source.key,source]));
  return Object.entries(report.products).filter(([product])=>!selected||product===selected).flatMap(([product,value])=>
    value.periodic.flatMap((row,index)=>{
      const rowPeriod=report.periods[index],volume=exact(row.volume);
      if(!selected&&!includeHorizon&&rowPeriod!==period)return [];
      return plantCosts.map(([field,label,basis,fallback])=>{
        const output=row['factory_'+field]??(fallback?row[fallback]:undefined);
        const unrecorded=output?.formula==='No separate amount recorded for this category';
        const amount=unrecorded?null:exact(output),input=inputByScope.get(JSON.stringify([product,rowPeriod,field]));
        const source=input?sources.get(input.sourceKey):undefined;
        return {product,period:rowPeriod,field,label,basis:field==='fixed'&&archived(snapshot)?'Per piece':basis,
          total:amount?.text(moneyScale)??null,exactTotal:amount?.text(10)??null,unit:amount&&volume&&volume.n>0n?amount.div(volume).text(4):null,
          volume:volume?.text(0)??null,currency,moneyScale,inputKey:input?.key??null,metric:output?screenMetric(output):null,
          original:input?Decimal.from(input.value).text(input.value.scale):null,originalUnit:input?.unit??null,
          reference:source?.sheet&&source.cell?source.sheet+'!'+source.cell:source?.externalKey??null};
      });
    }));
}
