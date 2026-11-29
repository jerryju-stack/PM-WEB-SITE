import {invalid} from './contracts.ts';
import {archived,businessGroups,isBusiness,makeBusinessInput} from './finance-business.ts';
import type {Dimension,FinanceInput,FinanceSnapshot,FixedDecimal} from './finance-contracts.ts';
import {ZERO} from './finance-decimal.ts';

export type CommercialYearCommand={collection:'commercialYear';action:'append';calendarYear:number}|
  {collection:'commercialYear';action:'remove';periodKey:string};
export const commercialYearKey=(year:number)=>'operating-'+year;
const operating=(s:FinanceSnapshot)=>s.periods.filter(p=>Number(p.metadata.ordinal)>0)
  .sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal));

export function salesForecastPeriods(s:FinanceSnapshot){
  const years=operating(s);
  const initialized=archived(s)||years.some(p=>p.metadata.commercialYear||p.metadata.salesForecastClosed)||
    s.inputs.some(row=>row.periodKey!==s.policy.cashFlowOriginPeriod&&(row.module==='commercial'||row.metricKey==='volume'));
  return initialized?years.filter(p=>p.metadata.salesForecastClosed!==true):[];
}

type YearChange={collection:'periods';key:string;period:string;before:Dimension|null;after:Dimension}|
  {collection:'inputs';key:string;period:string;productKey:string|null;marketKey:string|null;metricKey:string;sourceKey:string;
    unit:string;before:FixedDecimal|null;after:FixedDecimal;previousSharedDemand?:string};

export function applyCommercialYears(s:FinanceSnapshot,commands:unknown[]) {
  if(archived(s)||s.policy.rules.model!=='manufacturing')invalid('Use a native manufacturing draft to change forecast years.');
  const fields:YearChange[]=[];
  function setPeriod(period:Dimension,metadata:Dimension['metadata']){
    const before={...period};
    period.metadata=metadata;
    fields.push({collection:'periods',key:period.key,period:period.key,before,after:{...period}});
  }
  function recordVolume(row:FinanceInput,before:FixedDecimal|null,previousSharedDemand?:string){
    fields.push({collection:'inputs',key:row.key,period:row.periodKey,productKey:row.productKey,marketKey:row.marketKey,
      metricKey:row.metricKey,sourceKey:row.sourceKey,unit:row.unit,before,after:row.value,
      ...(previousSharedDemand?{previousSharedDemand}:{})});
  }
  for(const raw of commands){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid('Enter a sales forecast year change.');
    const command=raw as Record<string,unknown>,last=salesForecastPeriods(s).at(-1);
    if(command.action==='remove'&&Object.keys(command).every(key=>['collection','action','periodKey'].includes(key))){
      if(!last||command.periodKey!==last.key)return invalid('Only the last sales forecast year can be removed.');
      setPeriod(last,{...last.metadata,salesForecastClosed:true});
      const annual=s.inputs.filter(row=>row.periodKey===last.key);
      for(const row of annual){
        if(!['volume','p08.planned_volume'].includes(row.metricKey)||BigInt(row.value.coefficient)===0n)continue;
        const before=row.value;
        row.value={coefficient:'0',scale:before.scale};
        recordVolume(row,before);
      }
      // Zero the forecast pieces while retaining vehicle demand, fitment and pricing assumptions.
      const sources=new Map(s.sources.map(source=>[source.key,source]));
      for(const [group,rows] of businessGroups(annual.filter(isBusiness).filter(row=>row.module==='commercial'))){
        const linked=rows.find(row=>typeof row.conversion.sharedDemandKey==='string');
        if(linked){
          const prior=String(linked.conversion.sharedDemandKey);
          delete linked.conversion.sharedDemandKey;
          recordVolume(linked,linked.value,prior);
        }
        if(rows.some(row=>row.metricKey==='p08.planned_volume'))continue;
        const anchor=rows[0],source=sources.get(anchor.sourceKey)!;
        const volume=makeBusinessInput(s,{field:'planned_volume',group,label:anchor.conversion.label,product:anchor.productKey!,
          market:anchor.marketKey,period:last.key,source,value:ZERO});
        s.inputs.push(volume);recordVolume(volume,null);
      }
    }else if(command.action==='append'&&Object.keys(command).every(key=>['collection','action','calendarYear'].includes(key))){
      const year=command.calendarYear;
      if(typeof year!=='number'||!Number.isInteger(year)||year<1900||year>9999)return invalid('Enter a four-digit calendar year.');
      const lastYear=Number(last?.metadata.calendarYear??last?.label);
      if(Number.isInteger(lastYear)&&lastYear>=1900&&year!==lastYear+1)invalid('Append the calendar year immediately after '+lastYear+'.');
      const years=operating(s),existing=years.find(p=>p.metadata.calendarYear===year||p.label===String(year));
      if(last&&existing&&existing.metadata.salesForecastClosed!==true)invalid('This sales forecast year already exists.');
      if(!last)for(const p of years)if(p!==existing&&!p.metadata.salesForecastClosed)setPeriod(p,{...p.metadata,salesForecastClosed:true});
      if(existing){
        setPeriod(existing,{...existing.metadata,calendarYear:year,commercialYear:true,salesForecastClosed:false});
      }else{
        if(years.some(p=>typeof p.metadata.calendarYear==='number'&&p.metadata.calendarYear>=year))
          invalid('Choose an existing financial year or a year after the financial calendar.');
        const key=commercialYearKey(year);
        if(s.periods.some(p=>p.key===key))invalid('This financial period key already exists.');
        const period={key,label:String(year),metadata:{ordinal:Number(years.at(-1)?.metadata.ordinal??0)+1,calendarYear:year,commercialYear:true}};
        s.periods.push(period);
        fields.push({collection:'periods',key,period:key,before:null,after:period});
      }
    }else invalid('Unknown sales forecast year action.');
  }
  return fields;
}
