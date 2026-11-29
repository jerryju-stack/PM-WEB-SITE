import {invalid} from './contracts.ts';
import {Decimal,ONE} from './finance-decimal.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';

export const financeCurrencyScales: Readonly<Record<string,number>> = Object.freeze({USD:2,CNY:2,EUR:2,JPY:0});

export function sourceFinanceCurrency(s:FinanceSnapshot,value:unknown,fallback=s.currency):string {
  const code=value??fallback;
  if(typeof code!=='string'||!Object.hasOwn(s.policy.currencyScales,code))return invalid('Select a configured source currency.');
  return code;
}

export type FinanceFxQuote={from:string;to:string;rate:string};
export type FinanceFxSnapshot = {
  base: string;
  date: string | null;
  period: string | null;
  rates: Record<string,string>;
  quotes?: FinanceFxQuote[];
  note: string;
  source: string;
};

const validRate=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,18}(?:\.\d{1,18})?$/.test(value)&&Decimal.from(value).n>0n;
function quotedRates(base:string,quotes:FinanceFxQuote[]) {
  const edges=new Map<string,[string,Decimal][]>();
  const add=(from:string,to:string,rate:Decimal)=>{
    const links=edges.get(from)??[];
    links.push([to,rate]);edges.set(from,links);
  };
  for(const {from,to,rate} of quotes){
    const value=Decimal.from(rate);
    add(from,to,value);add(to,from,ONE.div(value));
  }
  const rates=new Map([[base,ONE]]);
  for(const [code,rate] of rates){
    for(const [target,multiplier] of edges.get(code)??[]){
      const result=rate.mul(multiplier),previous=rates.get(target);
      if(previous&&previous.cmp(result)!==0)return invalid('Finance FX: currency pairs imply conflicting rates for '+target+'.');
      if(!previous)rates.set(target,result);
    }
  }
  return rates;
}
const quoteCache=new WeakMap<FinanceFxSnapshot,Map<string,Decimal>>();
const rateText=(value:Decimal)=>value.text(18).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');

export function readFxSnapshot(value:unknown,scales:Record<string,number>):FinanceFxSnapshot {
  const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
  if(!object(value)||Object.keys(value).some(key=>!['base','date','period','rates','quotes','note','source'].includes(key)))
    return invalid('Finance FX: invalid snapshot.');
  const {base,date,period,rates,note,source}=value;
  if(typeof base!=='string'||!Object.hasOwn(scales,base)||!object(rates)||Object.hasOwn(rates,base))
    return invalid('Finance FX: choose a configured base. Its implicit rate is 1 and must be omitted from rates.');
  if(date!==null&&(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))
    return invalid('Finance FX: invalid reference date.');
  if(period!==null&&(typeof period!=='string'||!period.trim()||period.length>100)||date===null&&period===null)
    return invalid('Finance FX: supply a reference date or period.');
  if(typeof note!=='string'||note.length>2000||typeof source!=='string'||!source.trim()||source.length>100)
    return invalid('Finance FX: invalid note or source.');
  if(value.quotes!==undefined){
    if(!Array.isArray(value.quotes)||value.quotes.length<1||value.quotes.length>100)return invalid('Finance FX: enter one or more original currency pairs.');
    const pairs=new Set<string>();
    const quotes=value.quotes.map((quote:unknown)=>{
      if(!object(quote)||Object.keys(quote).length!==3||typeof quote.from!=='string'||typeof quote.to!=='string'||
        quote.from===quote.to||!Object.hasOwn(scales,quote.from)||!Object.hasOwn(scales,quote.to)||!validRate(quote.rate))
        return invalid('Finance FX: choose both currencies and enter a positive rate for each pair.');
      const pair=[quote.from,quote.to].sort().join('/');
      if(pairs.has(pair))return invalid('Finance FX: enter each currency pair once.');
      pairs.add(pair);
      return {from:quote.from,to:quote.to,rate:quote.rate};
    });
    const exact=quotedRates(base,quotes),checked=new Set(exact.keys());
    for(const {from} of quotes)if(!checked.has(from))for(const code of quotedRates(from,quotes).keys())checked.add(code);
    const normalized=Object.fromEntries([...exact].filter(([code,rate])=>code!==base&&rateText(rate)!=='0')
      .map(([code,rate])=>[code,rateText(rate)]));
    const snapshot={base,date,period,rates:normalized,note,source,quotes};
    quoteCache.set(snapshot,exact);
    return snapshot;
  }
  const parsed:Record<string,string>={};
  for(const [code,value] of Object.entries(rates)) {
    if(!Object.hasOwn(scales,code)||!validRate(value))
      return invalid('Finance FX: '+code+' requires a configured currency and a positive decimal rate.');
    parsed[code]=value;
  }
  return {base,date,period,rates:parsed,note,source};
}

export function fxRate(scales:Readonly<Record<string,number>>,snapshot:FinanceFxSnapshot|undefined,from:string,to:string):Decimal|null {
  for(const code of [from,to])if(!Object.hasOwn(scales,code))throw new Error('Invalid currency '+code+'.');
  if(from===to)return ONE;
  if(!snapshot)return null;
  const quoted=snapshot.quotes?(quoteCache.get(snapshot)??quotedRates(snapshot.base,snapshot.quotes)):null;
  if(quoted&&!quoteCache.has(snapshot))quoteCache.set(snapshot,quoted);
  const find=(code:string)=>quoted?quoted.get(code)??null:code===snapshot.base?ONE:Object.hasOwn(snapshot.rates,code)?Decimal.from(snapshot.rates[code]):null;
  const a=find(from),b=find(to);
  if(a&&a.n<=0n||b&&b.n<=0n)throw new Error('Exchange rates must be positive.');
  return a&&b?b.div(a):null;
}

export function fxEquivalences(scales:Record<string,number>,snapshot:FinanceFxSnapshot) {
  const codes=Object.keys(scales).sort();
  return codes.flatMap(from=>codes.flatMap(to=>{
    if(from===to)return [];
    const value=fxRate(scales,snapshot,from,to);
    return value&&rateText(value)!=='0'?[{from,to,rate:rateText(value)}]:[];
  }));
}

export function convertFinanceAmount(amount:Decimal,scales:Readonly<Record<string,number>>,snapshot:FinanceFxSnapshot|undefined,from:string,to:string) {
  const rate=fxRate(scales,snapshot,from,to);
  return rate?amount.mul(rate):null;
}

// Before version snapshots, native cases stored approved base-per-quote rates by period.
export function legacyFinanceRate(s:FinanceSnapshot,from:string,to:string,period:string) {
  const toBase=(code:string)=>{
    if(code===s.currency)return ONE;
    const rows=s.inputs.filter(row=>row.metricKey==='fx_to_base'&&row.periodKey===period&&row.unit===s.currency+'/'+code&&
      !row.productKey&&!row.marketKey&&!row.lineKey);
    const row=rows.length===1?rows[0]:null;
    const source=row&&s.sources.find(item=>item.key===row.sourceKey);
    const rate=row&&source&&!['to_collect','pending_inputs'].includes(source.mappingStatus)?Decimal.from(row.value):null;
    return rate&&rate.n>0n?rate:null;
  };
  const a=toBase(from),b=toBase(to);
  return a&&b?a.div(b):null;
}

export function caseFinanceRate(s:FinanceSnapshot,from:string,to:string,period:string) {
  if(s.policy.fx||from===to)return fxRate(s.policy.currencyScales,s.policy.fx,from,to);
  if(s.policy.rules.importFormat==='cqa-import-P05.1'){
    const toCny=(code:string)=>{
      if(code==='CNY')return ONE;
      const cell=code==='USD'?'C8':code==='EUR'?'C9':null;
      const source=cell&&s.sources.find(row=>row.sheet==='Input'&&row.cell===cell);
      const excel=source?source.metadata.excel as {state?:string;value?:string}|undefined:undefined;
      const rate=excel?.state==='number'&&typeof excel.value==='string'?Decimal.from(excel.value):null;
      return rate&&rate.n>0n?rate:null;
    };
    const a=toCny(from),b=toCny(to);
    return a&&b?a.div(b):null;
  }
  return legacyFinanceRate(s,from,to,period);
}
