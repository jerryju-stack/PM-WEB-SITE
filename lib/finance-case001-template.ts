import {CqaWorkbook,column} from './finance-cqa.ts';
import {Decimal,ONE,ZERO} from './finance-decimal.ts';
import {invalid} from './contracts.ts';
import {financeSnapshot} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot,FixedDecimal} from './finance-contracts.ts';

export const case001Fingerprint='15209409788e23a98f506d4997f3450f94da4d176fa14a16a8e281de3bd14591';
export const products=[
  {key:'outboard',label:'外侧卷收器',sheet:'Financials RO Ret_SPR4',lines:[31,32],cycles:1,pm:[2,4,6],testing:[9,10]},
  {key:'center',label:'中央卷收器',sheet:'Financials RC Retr_FS1',lines:[34,33],cycles:1,pm:[8,9,10],testing:[11,12]},
  {key:'double_buckle',label:'双锁扣',sheet:'Financials Dbl BK+SW',lines:[36,35],cycles:2,pm:[11],testing:[13]},
  {key:'single_buckle',label:'单锁扣',sheet:'Financials Sgl BK+SW',lines:[36,35],cycles:1,pm:[12],testing:[14]}
];
type Market={key:string;product:string;variant:string;geography:string;sheet:string;first:number;last:number;toolFirst:number;toolLast:number};
export const markets:Market[]=[
  ['out_eu','outboard','EU','EU','1-2# RR OTB_SPR4.1 Reverse (EU)',8,57,8,55],
  ['out_chn','outboard','CHN','ROW','1-1# RR OTB_SPR4.1 Reverse(CHN)',5,56,5,55],
  ['out_na','outboard','NA','US','1-3# RR OTB_SPR4.1 Reverse(NA)',8,59,8,57],
  ['ctr_eu','center','EU','EU','2-2# RC_FS1(EU)',7,55,8,54],
  ['ctr_chn','center','CHN','ROW','2-1# RC_FS1(CHN)',7,55,7,55],
  ['ctr_na','center','NA','US','2-2# RC_FS1 (NA)',8,56,8,55],
  ['dbl_all','double_buckle','3F','EU/ROW/US','3# RR D_B(3F)',7,70,7,70],
  ['sgl_all','single_buckle','3F','EU/ROW/US','4# RR S_B(3F)',8,45,8,45]
].map(([key,product,variant,geography,sheet,first,last,toolFirst,toolLast])=>({key:String(key),product:String(product),
  variant:String(variant),geography:String(geography),sheet:String(sheet),first:Number(first),last:Number(last),toolFirst:Number(toolFirst),toolLast:Number(toolLast)}));
export const periods=['year-0',...Array.from({length:10},(_,i)=>'year-'+(2019+i))];
export const periodColumn=(ordinal:number)=>column(4+ordinal);
export function fixed(value:Decimal,scale?:number):FixedDecimal {
  const text=value.text(scale??12);
  const normalized=scale===undefined?text.replace(/\.?0+$/,''):text;
  return {coefficient:BigInt((normalized||'0').replace('.','')).toString(),scale:scale??(normalized.split('.')[1]?.length??0)};
}
export const format=(value:Decimal)=>value.text(8).replace(/\.?0+$/,'')||'0';
export const thousand=Decimal.from(1000);
export function worksheet(book:CqaWorkbook,name:string){
  const cells=book.cells(name);
  const value=(address:string)=>cells.get(address)?.value??'';
  function numeric(address:string,allowBlank=false){
    const cell=cells.get(address);
    if(cell?.state==='number')return Decimal.from(cell.value!);
    if(allowBlank&&(!cell||cell.state==='blank'))return ZERO;
    return invalid('CASE-001 '+name+'!'+address+' requires a numeric cached value ('+(cell?.state??'blank')+').');
  }
  return {value,numeric,isNumeric:(address:string)=>cells.get(address)?.state==='number'};
}
export function verifyTemplate(book:CqaWorkbook){
  const names=new Set(book.sheets.map(s=>s.name));
  for(const name of ['Input','Exec Sum ','Vol_SBS_Updated','AME','PM','DV cost','PV cost',...products.map(p=>p.sheet),...markets.map(m=>m.sheet)]){
    if(!names.has(name))invalid('CASE-001 missing worksheet: '+name);
  }
  worksheet(book,'Input').numeric('C15');
  worksheet(book,'Exec Sum ').numeric('C162');
  if(book.fingerprint!==case001Fingerprint)invalid('Workbook differs from the reviewed CASE-001 template (mapping case-001.1).',409);
}
export type ChangeBatch={changes:any[];from:string;to:string};
export const batch=(changes:any[],from:string,to=from):ChangeBatch=>({changes,from,to});

export function baseCase(book:CqaWorkbook,name:string):FinanceSnapshot {
  const input=worksheet(book,'Input');
  const asOf=new Date(Date.UTC(1899,11,30)+input.numeric('C15').number()*86400000).toISOString().slice(0,10);
  const quotedUsd=input.numeric('C8'),quotedEur=input.numeric('C9');
  const s:FinanceSnapshot={name,currency:'CNY',currencyScale:2,basis:'website',asOf,dictionaryVersion:'P01.1',calculationVersion:'P15.1',
    policy:{currencyScales:{EUR:2,CNY:2,USD:2},cashFlowOriginPeriod:'year-0',rounding:'half_away_from_zero',
      rules:{model:'manufacturing',discountRate:fixed(worksheet(book,'Exec Sum ').numeric('C162')),discountSource:'Exec Sum !C162',operatingMapping:'pending_finance'},
      fx:{base:'EUR',date:null,period:'报价版本适用期',rates:{CNY:format(quotedEur),USD:format(quotedEur.div(quotedUsd))},source:'Input!C8:C9',
        note:'1 USD = '+format(quotedUsd)+' CNY；1 EUR = '+format(quotedEur)+' CNY。'}},
    products:products.map(p=>({key:p.key,label:p.label,metadata:{active:true}})),
    markets:markets.map(m=>({key:m.key,label:m.variant+' · '+products.find(p=>p.key===m.product)!.label,metadata:{productKey:m.product,geography:m.geography}})),
    periods:periods.map((key,i)=>({key,label:i?key.slice(5):'Year 0',metadata:{ordinal:i,calendarYear:i?2018+i:null}})),lines:[],sources:[],inputs:[],events:[]};
  for(const p of products){
    const sheet=worksheet(book,p.sheet);
    const lines=p.lines.map((row,j)=>{
      const key=p.key+'-op'+(j+1);
      s.lines.push({key,label:sheet.value(j?'A598':'A593').trim(),metadata:{productKey:p.key,physicalLine:'AME!'+row}});
      return key;
    });
    for(const [i,period] of periods.entries()){
      const col=periodColumn(i),v=(row:number)=>sheet.numeric(col+row,true);
      function add(metric:string,ref:string,value:Decimal,unit:string,kind:FinanceInput['valueKind'],module:FinanceInput['module'],desc='',line:string|null=null,metadata={}){
        const key=[p.key,period,line,metric].filter(Boolean).join(':'),currency=unit.startsWith('CNY')?'CNY':null;
        s.sources.push({key,system:'template001',externalKey:p.sheet+'!'+ref,fingerprint:book.fingerprint,sheet:p.sheet,cell:ref,owner:'脱敏模板001',
          observation:'cached',mappingStatus:desc?'derived':'mapped',originalCurrency:currency,originalUnit:desc||unit,originalPeriod:period,
          effectiveFrom:asOf,effectiveTo:null,metadata});
        s.inputs.push({key,module,metricKey:metric,productKey:p.key,marketKey:null,lineKey:line,periodKey:period,sourceKey:key,
          value:fixed(value,kind==='money'?2:undefined),valueKind:kind,unit,currency,effectiveFrom:asOf,effectiveTo:null,conversion:{}});
      }
      add('unit_material',col+'99',v(99),'CNY/piece','unit_price','bom',i?'':'年度混合材料成本，Year 0 无产量');
      if(!i){
        add('volume',col+'183',ZERO,'pieces','quantity','commercial','投产前期间，无销量');
        add('unit_sales',col+'94',ZERO,'CNY/piece','unit_price','commercial','投产前期间，无销售');
      }else{
        const multiplier=v(392).n?v(392).div(sheet.numeric('E392')):ONE;
        for(const [j,line] of lines.entries()){
          const base=j?599:594,ct='C'+(base+1),note='工时公式；物理节拍按每件循环数拆分；时薪随当年单位人工曲线调整';
          add('cycle_time',ct,sheet.numeric(ct).div(Decimal.from(p.cycles)),'seconds/cycle','quantity','operations',note,line);
          add('people','C'+base,sheet.numeric('C'+base),'persons','quantity','operations',note,line);
          add('hourly_rate','D590',sheet.numeric('D590').mul(multiplier),'CNY/person-hour','unit_price','operations',note,line);
          add('labor_efficiency','D'+base,sheet.numeric('D'+base),'fraction','rate','operations',note,line);
          add('units_per_cycle',ct,ONE,'pieces/cycle','quantity','operations',note,line);
          add('cycles_per_unit',ct,Decimal.from(p.cycles),'cycles/piece','quantity','operations',note,line);
        }
      }
      const metadata=(rows:number[])=>Object.fromEntries(rows.map(r=>[col+r,sheet.value(col+r)||'0']));
      add('other_cost',col+'195,199,201',v(195).add(v(199)).add(v(201)).mul(thousand),'CNY','money','factory',
        '全成本折旧＋出口税费＋其他一次性付款，单位千元转元',null,metadata([195,199,201]));
      add('cash_adjustment',col+'193:195,272,340:342',v(195).add(v(193)).add(v(194)).sub(v(272)).add(v(340)).add(v(341)).add(v(342)).mul(thousand),
        'CNY','money','returns','加回报价折旧和全成本制造费用，减增量制造费用，加税款、营运资金变动及净投资现金',null,metadata([195,193,194,272,340,341,342]));
    }
  }
  return financeSnapshot(s,50000);
}
