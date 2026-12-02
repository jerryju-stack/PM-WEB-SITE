import {deflateSync,inflateSync} from 'node:zlib';
import {CqaWorkbook} from './finance-cqa.ts';
import {baseCase,case001Fingerprint,markets,verifyTemplate,worksheet} from './finance-case001-template.ts';
import {commercialFactory,developmentCosts,materialCosts} from './finance-case001-costs.ts';
import {budgets,capitalTerms,manufacturingRoutes} from './finance-case001-operations.ts';
import {applyFinanceChanges} from './finance-preview.ts';
import {calculateFinance,financeCalculationVersion} from './finance-calculation.ts';
import {financeSnapshot,type FinanceSnapshot} from './finance-contracts.ts';
import {financeDigest} from './finance-canonical.ts';
import {migrateMaterialBom} from './finance-bom-commands.ts';
import {bomFingerprint} from './finance-bom-model.ts';
import {invalid} from './contracts.ts';
import {Decimal} from './finance-decimal.ts';

export const importSteps=['Workbook and annual inputs','Sales and factory costs','Material quotations','Development costs',
  '2019–2020 manufacturing','2021–2022 manufacturing','2023–2024 manufacturing','2025–2026 manufacturing',
  'Investment and terms','Budget','Tooling and whole-workbook preview'];
export const packCandidate=(s:FinanceSnapshot)=>deflateSync(Buffer.from(JSON.stringify(s))).toString('base64');
export const unpackCandidate=(s:string):FinanceSnapshot=>JSON.parse(inflateSync(Buffer.from(s,'base64')).toString('utf8'));

function materialLibrary(s:FinanceSnapshot,book:CqaWorkbook){
  const sources=new Map(s.sources.map(r=>[r.key,r]));
  for(const row of s.inputs){
    if(row.module!=='bom'||!row.metricKey.startsWith('p08.'))continue;
    const ref=sources.get(row.sourceKey)!.externalKey,m=markets.find(m=>ref.startsWith(m.sheet+'!'));
    const address=m&&ref.slice(m.sheet.length+1).match(/^[A-Z]+(\d+)/);
    if(!m||!address)return invalid('Missing CASE-001 purchase source: '+ref);
    const sheet=worksheet(book,m.sheet),line=address[1],tool=Boolean(row.conversion.toolingAssetKey);
    const rawPart=sheet.value('J'+line).trim(),name=sheet.value('K'+line)||sheet.value('L'+line);
    // Each original quotation keeps its own scope and locked native amount.
    // Rows without a catalog number and standalone tooling charges retain a
    // worksheet identity instead of being merged on description alone.
    Object.assign(row.conversion,{partNumber:rawPart&&!tool?rawPart:'CASE-001-'+m.key+'-'+line+(tool?'-tooling':''),
      partSystem:'CASE-001',partName:name||row.conversion.label,partUnit:'pieces',procurementScope:m.sheet+'!'+line+(tool?':tooling':'')});
  }
  migrateMaterialBom(s,{fingerprint:bomFingerprint(s),decisions:{}});
}
function mergeRows<T extends {key:string}>(current:T[],incoming:T[]){
  const rows=new Map(current.map(r=>[r.key,r]));
  for(const row of incoming)rows.set(row.key,row);
  return [...rows.values()];
}
function mergeLocked<T extends {key:string}>(current:T[],incoming:T[]){
  const old=new Map(current.map(r=>[r.key,r]));
  for(const row of incoming){
    const prior=old.get(row.key);
    if(prior&&financeDigest(prior)!==financeDigest(row))invalid('Workbook conflicts with existing material or locked quote: '+row.key,409);
  }
  return mergeRows(current,incoming);
}
function mergeDraft(target:FinanceSnapshot,mapped:FinanceSnapshot,book:CqaWorkbook){
  const existing=target.inputs.length+target.events.length+target.sources.length>0;
  if(existing&&(target.basis!==mapped.basis||target.policy.rules.model!==mapped.policy.rules.model||
    target.currency!==mapped.currency||financeDigest(target.policy.fx??null)!==financeDigest(mapped.policy.fx??null)))
    invalid('The target has existing financial inputs on a different currency, FX or calculation basis. Review the target Case.',409);
  if(target.materialBom||target.policy.rules.materialBomEntry==='shared'){
    materialLibrary(mapped,book);
    const a=target.materialBom,b=mapped.materialBom!;
    if(a)mapped.materialBom={...a,materials:mergeLocked(a.materials,b.materials),quotes:mergeLocked(a.quotes,b.quotes),
      usages:mergeLocked(a.usages,b.usages),selections:mergeLocked(a.selections,b.selections)};
  }
  const savedSources=new Map(target.sources.map(s=>[s.key,s]));
  const savedEvents=new Map(target.events.map(e=>[e.sourceKey,e]));
  const newEvents=new Map(mapped.events.map(e=>[e.sourceKey,e]));
  for(const source of mapped.sources){
    const prior=savedSources.get(source.key);
    const old=prior?.metadata.execution as {makers:string[];status:string}|undefined;
    const next=source.metadata.execution as typeof old;
    if(!old||!next)continue;
    if(old.status!=='draft')invalid('A workbook allocation overlaps a decided budget posting: '+source.externalKey,409);
    const samePosting=financeDigest({...old,makers:[]})===financeDigest({...next,makers:[]})&&
      financeDigest(savedEvents.get(source.key)??null)===financeDigest(newEvents.get(source.key)??null);
    next.makers=samePosting?old.makers:[...new Set([...old.makers,...next.makers])];
  }
  const result={...mapped,name:target.name,policy:{...mapped.policy,currencyScales:{...target.policy.currencyScales,...mapped.policy.currencyScales},
    rules:{...target.policy.rules,...mapped.policy.rules}}};
  for(const field of ['products','markets','lines','periods'] as const)result[field]=mergeRows(target[field],mapped[field]);
  result.inputs=mergeRows(target.inputs,mapped.inputs);
  result.events=mergeRows(target.events,mapped.events);
  result.sources=mergeRows(target.sources,mapped.sources);
  result.calculationVersion=financeCalculationVersion(result);
  return financeSnapshot(result,50000);
}
function preview(before:FinanceSnapshot,after:FinanceSnapshot){
  const original=calculateFinance(before),current=calculateFinance(after);
  const changes:{collection:string;key:string;source:string|null;before:string|null;after:string|null;unit:string|null}[]=[];
  const sources=new Map(after.sources.map(s=>[s.key,s.externalKey]));
  const value=(r:any)=>{const v=r?.value??r?.amount;return v?Decimal.from(v).text(v.scale):r?.label??null;};
  for(const collection of ['products','markets','lines','periods','inputs','events','sources'] as const){
    const previous=new Map<string,any>(before[collection].map(r=>[r.key,r] as const));
    for(const row of after[collection]){
      const old=previous.get(row.key);
      if(old&&financeDigest(old)===financeDigest(row))continue;
      changes.push({collection,key:row.key,source:'sourceKey' in row?sources.get(row.sourceKey)??null:'externalKey' in row?row.externalKey:null,
        before:value(old),after:value(row),unit:'unit' in row?row.unit:'currency' in row?row.currency:null});
    }
  }
  const savedQuotes=new Map(before.materialBom?.quotes.map(q=>[q.key,q]));
  for(const quote of after.materialBom?.quotes??[]){
    const old=savedQuotes.get(quote.key);
    if(!old||financeDigest(old)!==financeDigest(quote))changes.push({collection:'quotes',key:quote.key,source:sources.get(quote.source)??null,
      before:value(old),after:value(quote),unit:quote.currency+' / '+quote.basis+' '+quote.priceUnit});
  }
  const metrics=Object.entries(current.metrics).map(([metric,v])=>({metric,unit:v.unit,before:original.metrics[metric]?.displayValue??null,after:v.displayValue}));
  return {products:after.products.map(p=>p.label),markets:after.markets.map(m=>m.label),periods:after.periods.map(p=>p.label),
    metrics,changes,issues:current.issues.map(i=>({code:i.code,message:i.message,outputId:i.outputId})),source:case001Fingerprint,
    notes:['Vol_SBS_Updated!F:M supplies 2019–2026. Post-production demand uses the product financial sheets.',
      'Budget allocations are drafts. Tooling remains a quotation unless recognized in the asset ledger.'],
    calculationSha256:financeDigest(current)};
}
export type WorkbookStepInput={bytes:Uint8Array;stage:number;previous:string|null;previousDigest:string|null;target:FinanceSnapshot;actor:string};
export function mapWorkbookStep(input:WorkbookStepInput){
  const {stage,target,actor}=input;
  if(!Number.isInteger(stage)||stage<0||stage>=importSteps.length)return invalid('Unknown workbook processing step');
  const book=new CqaWorkbook(input.bytes);
  verifyTemplate(book);
  let s=stage===0?baseCase(book,target.name):unpackCandidate(input.previous!);
  if(stage>0&&financeDigest(s)!==input.previousDigest)invalid('Stored workbook processing batch checksum mismatch. Cancel and reselect the file.',409);
  const batches=stage===0?[]:stage===1?commercialFactory(book):stage===2?materialCosts(book,false):stage===3?developmentCosts(book):
    stage<8?manufacturingRoutes(book,[(stage-4)*2+1,(stage-4)*2+2]):stage===8?capitalTerms(book):stage===9?budgets(book):materialCosts(book,true);
  for(const b of batches)s=applyFinanceChanges(s,b.changes,{from:b.from,to:b.to},actor).candidate;
  const done=stage===importSteps.length-1;
  if(done)s=mergeDraft(target,s,book);
  return {candidate:packCandidate(s),digest:financeDigest(s),preview:done?preview(target,s):null,done};
}
