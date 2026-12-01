import {changeAssembly} from './finance-assembly-commands.ts';
import {financeSnapshot,fixedDecimal,financeKey} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot,FixedDecimal} from './finance-contracts.ts';
import type {CalculationReport} from './finance-calculation-types.ts';
import {compareCalculations} from './finance-calculation.ts';
import {invalid} from './contracts.ts';
import {addBusinessRecord,applyCommercialSchedule,businessInputs,isBusiness,validateBusinessChange} from './finance-business.ts';
import {bomToolingEditor} from './finance-bom-workspace.ts';
import {Decimal} from './finance-decimal.ts';
import {applyOperationsChange,applyOperationsQuote,operationsIndex} from './finance-operations.ts';
import {applyDevelopmentChange,isDevelopmentModule,supportsDevelopment,validateDevelopmentLinks} from './finance-development.ts';
import {applyDevelopmentCommitment} from './finance-development-commitments.ts';
import {applyCapitalChange,validateCapitalLinks} from './finance-capital.ts';
import {applyReceivableChange} from './finance-receivable-terms.ts';
import {applyBudgetChange,budgetAction,hasBudgetExecution,isBudgetEvent} from './finance-budget.ts';
import {applyCommercialYears} from './finance-commercial-years.ts';
import {applyCommercialDemands,applyCommercialScopes} from './finance-commercial-demand.ts';
import {addMaterialUsage,changeMaterialQuote,migrateMaterialBom,registerNewMaterial,supplyMaterialQuote} from './finance-bom-commands.ts';
import {bomFingerprint} from './finance-bom-model.ts';

export type FinanceChange={collection:'inputs'|'events';key:string;value:FixedDecimal};
export type EffectivePeriod={from:string;to:string};
export const websiteDrivers=new Set(['cash_flow','volume','unit_sales','unit_material','cycle_time','people','hourly_rate','labor_efficiency','units_per_cycle','cycles_per_unit','other_cost','cash_adjustment','fx_to_base']);
export const cqaDrivers=new Set(['cqa.operations.cycle_time','cqa.operations.people','cqa.operations.hourly_rate','cqa.cqa_full.unit_material']);

export function supportsFinanceDriver(snapshot:FinanceSnapshot, metricKey:string) {
  if(snapshot.policy.rules.importFormat==='cqa-import-P05.1')return cqaDrivers.has(metricKey);
  if(snapshot.policy.rules.model==='cash_series')return metricKey==='cash_flow';
  return snapshot.policy.rules.model==='manufacturing'&&websiteDrivers.has(metricKey)&&metricKey!=='cash_flow';
}

/** The older aggregate assumptions remain in the snapshot when a detailed module takes over. */
export function replacedFinanceDriver(snapshot:FinanceSnapshot,row:FinanceInput) {
  if(snapshot.policy.rules.model!=='manufacturing'||!['volume','unit_sales','unit_material'].includes(row.metricKey))return false;
  const module=row.metricKey==='unit_material'?'bom':'commercial';
  return snapshot.inputs.some(candidate=>isBusiness(candidate)&&candidate.module===module&&
    candidate.productKey===row.productKey&&candidate.periodKey===row.periodKey&&candidate.conversion.businessField!=='tooling');
}

/** Compact edits cannot replace sources, dimensions, formulas or controls, including on large P05 versions. */
export function applyFinanceChanges(before:FinanceSnapshot,raw:unknown,effective:any,actorUid?:string) {
  if(!Array.isArray(raw)||raw.length>200||!raw.length)invalid('Finance changeSet must contain 1..200 changes.');
  if(!effective||typeof effective!=='object'||Array.isArray(effective)||Object.keys(effective).some(k=>!['from','to'].includes(k)))invalid('Finance effectivePeriod requires from and to period keys.');
  const candidate=structuredClone(before),seen=new Set<string>(),fields:any[]=[];
  const changeSet=raw as Record<string,unknown>[];
  const yearCommands=changeSet.filter(change=>change?.collection==='commercialYear');
  const forecastCommands=changeSet.filter(change=>change?.collection==='commercial');
  const scopes=changeSet.filter(change=>change?.collection==='commercialScope');
  const demands=changeSet.filter(change=>change?.collection==='commercialDemand');
  const commercial=yearCommands.length+forecastCommands.length+scopes.length+demands.length;
  if(commercial&&commercial!==changeSet.length)invalid('Submit commercial setup and forecasts separately from other modules.');
  if(yearCommands.length){
    if(yearCommands.some(c=>c.action==='remove')&&yearCommands.some(c=>c.action==='append'))invalid('Append or remove operating years in separate revisions.');
    fields.push(...applyCommercialYears(candidate,yearCommands));
  }
  const periods=[...candidate.periods].sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal));
  const from=periods.findIndex(p=>p.key===effective.from),to=periods.findIndex(p=>p.key===effective.to);
  if(from<0||to<from)invalid('Finance effectivePeriod is outside this version or inverted.');
  const selected=periods.slice(from,to+1).map(p=>p.key);
  const manufacturing=changeSet.filter(row=>row?.collection==='operations'||row?.collection==='operationsQuote');
  if(manufacturing.length){
    if(manufacturing.length!==changeSet.length)invalid('Submit manufacturing actions separately from other modules.');
    const [first,second]=manufacturing as any[];
    if(first.collection==='operations'&&first.periodKey!==undefined){
      if(manufacturing.length!==selected.length||!manufacturing.every((item:any,i)=>
        item.collection==='operations'&&item.record?.type==='rate'&&item.productKey===first.productKey&&item.periodKey===selected[i]))
        invalid('Annual labor rates must cover the selected consecutive periods for one product.');
      for(const item of manufacturing){
        const {periodKey,...command}=item;
        fields.push(applyOperationsChange(candidate,command,[String(periodKey)]));
      }
    }else if(manufacturing.length===1){
      fields.push(first.collection==='operationsQuote'?applyOperationsQuote(candidate,first,selected):applyOperationsChange(candidate,first,selected));
    }else{
      if(manufacturing.length!==2||first.collection!=='operations'||second.collection!=='operations'||
        first.record?.type!=='design'||second.record?.type!=='selection'||second.record?.mode!=='design'||
        first.productKey!==second.productKey||second.record.sourceKey!=='new-design')
        invalid('Only a new design and its selection for the same product and period can be saved together.');
      const design=applyOperationsChange(candidate,first,selected);
      const selection=applyOperationsChange(candidate,{...second,record:{...second.record,sourceKey:design.key}},selected);
      fields.push(design,selection);
    }
    return {candidate:financeSnapshot(candidate,50000),fields,effectivePeriod:{from:effective.from,to:effective.to} as EffectivePeriod};
  }
  if(commercial){
    if(scopes.length)fields.push(...applyCommercialScopes(candidate,scopes));
    if(demands.length)fields.push(...applyCommercialDemands(candidate,demands,selected));
    const forecastChanges=forecastCommands.length?applyCommercialSchedule(candidate,forecastCommands,selected,!!(scopes.length+demands.length)):[];
    for(const {before:old,after,referenceBefore,referenceAfter} of forecastChanges){
      const row=(after??old)!;
      fields.push({collection:'inputs',key:row.key,metricKey:row.metricKey,period:row.periodKey,productKey:row.productKey,
        marketKey:row.marketKey,sourceKey:row.sourceKey,unit:row.unit,currency:after?.currency??null,beforeCurrency:old?.currency??null,
        before:old?.value??null,after:after?.value??null,referenceBefore,referenceAfter});
    }
    return {candidate:financeSnapshot(candidate,50000),fields,effectivePeriod:{from:effective.from,to:effective.to} as EffectivePeriod};
  }
  if(budgetAction(raw)){
    const field=applyBudgetChange(candidate,(raw as unknown[])[0],selected,actorUid);
    return {candidate:financeSnapshot(candidate,50000),fields:[field],effectivePeriod:{from:effective.from,to:effective.to} as EffectivePeriod};
  }
  const isCqa=before.policy.rules.importFormat==='cqa-import-P05.1';
  const editedAggregates=new Set<string>();
  let business:ReturnType<typeof businessInputs>|undefined;
  let addTooling:ReturnType<typeof bomToolingEditor>|undefined;
  const development=new Set<string>();
  const capital=new Set<string>();
  const recordField=(row:ReturnType<typeof businessInputs>[number],old:FixedDecimal|null,value:FixedDecimal,oldCurrency:string|null)=>{
    fields.push({collection:'inputs',key:row.key,metricKey:row.metricKey,period:row.periodKey,productKey:row.productKey,marketKey:row.marketKey,
      sourceKey:row.sourceKey,unit:row.unit,currency:row.currency,beforeCurrency:oldCurrency,before:old,after:value});
  };
  for(const change of raw as any[]) {
    if(!change||typeof change!=='object'||Array.isArray(change))invalid('Unsupported finance change shape.');
    if(change.collection==='bomMigrate'){
      if(changeSet.length!==1)invalid('Migrate the reviewed Case in a separate revision.');
      migrateMaterialBom(candidate,change.review);
      fields.push({collection:'bomMigrate',metricKey:'p08.part_quantity',key:'bom-migration',period:selected[0],before:null,after:null});
      continue;
    }
    if(change.collection==='bomAssembly'){
      fields.push(changeAssembly(candidate,change,selected));business=undefined;addTooling=undefined;continue;
    }
    if(change.collection==='bomQuote'||change.collection==='bomSelect'){
      if(seen.has(change.key))invalid('Duplicate shared quote change.');
      seen.add(change.key);fields.push(changeMaterialQuote(candidate,change,selected));business=undefined;continue;
    }
    if(change.collection==='bomUsage'){
      if(!selected.includes(change.periodKey))invalid('Usage outside the effective period.');
      for(const row of addMaterialUsage(candidate,change,change.periodKey))recordField(row,null,row.value,null);
      business=undefined;addTooling=undefined;continue;
    }
    if(change.collection==='bomSupply'){
      fields.push(supplyMaterialQuote(candidate,change,selected));business=undefined;continue;
    }
    if(change.collection==='development'){
      const apply=change.action==='commitment'?applyDevelopmentCommitment:applyDevelopmentChange;
      fields.push(apply(candidate,change,selected,development));
      continue;
    }
    if(change.collection==='capital'){
      fields.push(applyCapitalChange(candidate,change,selected,capital));
      continue;
    }
    if(change.collection==='receivableTerms'){
      fields.push(applyReceivableChange(candidate,change,selected,capital));
      continue;
    }
    if(change.collection==='business'){
      const {periodKey,...record}=change;
      if(periodKey!==undefined&&(change.recordType!=='bom'||!selected.includes(periodKey)))invalid('BOM record period is outside the effective range.');
      if(change.recordType==='bom'&&!candidate.materialBom&&candidate.policy.rules.materialBomEntry==='shared'){
        migrateMaterialBom(candidate,{fingerprint:bomFingerprint(candidate),decisions:{}});
      }
      const added=addBusinessRecord(candidate,record,periodKey===undefined?selected:[periodKey]);
      if(candidate.materialBom&&change.recordType==='bom')registerNewMaterial(candidate,added);
      for(const row of added){seen.add('inputs:'+row.key);recordField(row,null,row.value,null);}
      business=undefined;
      addTooling=undefined;
      continue;
    }
    if(change.collection==='bomTooling'){
      addTooling??=bomToolingEditor(candidate);
      const row=addTooling(change,selected);
      seen.add('inputs:'+row.key);recordField(row,null,row.value,null);
      business=undefined;
      continue;
    }
    if(Object.keys(change).some(k=>!['collection','key','value','currency','periodKey'].includes(k))||!['inputs','events'].includes(change.collection))invalid('Unsupported finance change shape.');
    financeKey(change.key);const value=fixedDecimal(change.value),identity=change.collection+':'+change.key;
    if(seen.has(identity))invalid('Duplicate field in finance changeSet.');seen.add(identity);
    if(change.collection==='inputs'&&change.key.startsWith('p08:')){
      business??=businessInputs(candidate);
      const base=business.find(row=>row.key===change.key);
      if(!base)return invalid('Business source row is outside this version.');
      if(!selected.includes(base!.periodKey))invalid('The source period must be in the selected effective range.');
      if(change.periodKey!==undefined&&(base.module!=='bom'||change.periodKey!==base.periodKey))invalid('The BOM field does not belong to the requested period.');
      const scope=change.periodKey===undefined?selected:[base.periodKey];
      const targets=business.filter(row=>row.conversion.businessGroup===base!.conversion.businessGroup&&row.metricKey===base!.metricKey&&scope.includes(row.periodKey));
      if(targets.length!==scope.length)invalid('The source field must exist in every selected period.');
      if(change.currency!==undefined&&typeof change.currency!=='string')invalid('Invalid quote currency.');
      for(const row of targets){
        const target='inputs:'+row.key;
        if(row.key!==change.key&&seen.has(target))invalid('Overlapping business field changes.');
        seen.add(target);
        const oldValue=row.value,oldCurrency=row.currency,newCurrency=change.currency??row.currency;
        if(row.valueKind==='money'&&value.scale!==before.policy.currencyScales[newCurrency])invalid('Finance money precision must match its declared currency.');
        validateBusinessChange(candidate,row,value,change.currency);
        const updated={...row,value,currency:newCurrency,unit:row.currency&&newCurrency!==row.currency?row.unit.replace(row.currency,newCurrency):row.unit};
        const index=candidate.inputs.findIndex(input=>input.key===row.key);
        if(index<0)candidate.inputs.push(updated);else candidate.inputs[index]=updated;
        recordField(updated,oldValue,value,oldCurrency);
      }
      business=undefined;
      continue;
    }
    if(change.periodKey!==undefined)invalid('A specific change period is supported for BOM fields only.');
    const collection=change.collection as 'inputs'|'events',row=candidate[collection].find(r=>r.key===change.key);
    if(!row)invalid('Finance change references an unavailable field: '+change.key);
    if('value' in row!) {
      const input=row!;
      if(input.metricKey==='volume'&&candidate.periods.some(p=>p.key===input.periodKey&&p.metadata.salesForecastClosed===true))
        invalid('Reopen the sales forecast year before editing volume.');
      const supported=supportsFinanceDriver(before,input.metricKey);
      if(!supported)invalid('Unsupported calculation driver: '+input.metricKey+'. Its dependency model must be implemented before preview/save.');
      if(['volume','unit_sales','unit_material'].includes(input.metricKey))editedAggregates.add(input.key);
      if(input.metricKey==='fx_to_base'&&Decimal.from(value).n<=0n)invalid('An approved FX rate must be positive.');
      if(input.metricKey==='fx_to_base'&&before.policy.fx)invalid('Edit the version FX snapshot to change the active exchange rates.');
      if(input.module==='operations'&&before.inputs.some(row=>row.metricKey==='p09.selection')){
        const routes=operationsIndex(before);
        if(before.products.some(product=>(!input.productKey||product.key===input.productKey)&&
          selected.some(period=>routes.scope(product.key,period).selected)))invalid('Use the active route source to change manufacturing labor for these periods.');
      }
      if(!isCqa&&!selected.includes(input.periodKey))invalid('Finance input period falls outside the requested effectivePeriod.');
      const nextCurrency=change.currency??input.currency;
      if(change.currency!==undefined&&(isCqa||!input.currency||typeof nextCurrency!=='string'||!Object.hasOwn(before.policy.currencyScales,nextCurrency)))
        invalid('Choose a configured original currency for a native monetary input.');
      if(input.valueKind==='money'&&value.scale!==before.policy.currencyScales[nextCurrency!])invalid('Finance money precision must match its declared currency.');
      if(isCqa) {
        const applicable=input.metricKey.startsWith('cqa.operations.')?selected:selected.filter(p=>p===input.periodKey);
        if(!applicable.length)invalid('CQA annual input is outside the requested effectivePeriod.');
        const overrides={...((input.conversion.p06Overrides??{}) as Record<string,FixedDecimal>)};
        for(const period of applicable) {fields.push({collection,key:input.key,metricKey:input.metricKey,period,productKey:input.productKey,lineKey:input.lineKey,sourceKey:input.sourceKey,unit:input.unit,currency:input.currency,before:overrides[period]??input.value,after:value});overrides[period]=value;}
        input.conversion={...input.conversion,p06Overrides:overrides};
      } else {
        const previousCurrency=input.currency;
        if(previousCurrency&&nextCurrency!==previousCurrency)input.unit=nextCurrency+input.unit.slice(previousCurrency.length);
        fields.push({collection,key:input.key,metricKey:input.metricKey,period:input.periodKey,productKey:input.productKey,lineKey:input.lineKey,
          sourceKey:input.sourceKey,unit:input.unit,currency:nextCurrency,beforeCurrency:previousCurrency,before:input.value,after:value});
        input.currency=nextCurrency;input.value=value;
      }
    } else {
      const event=row!;
      if(change.currency!==undefined)invalid('Use the budget posting workflow to maintain event currencies.');
      if(hasBudgetExecution(before)&&!isBudgetEvent(event)&&!(event.kind==='budget'&&isDevelopmentModule(event.module)&&supportsDevelopment(before)))
        invalid('Edit the active budget execution scope or posting for this version.');
      if(isBudgetEvent(event))invalid('Use the budget execution workflow for this posting.');
      if(isCqa||!['budget','incurred','etc'].includes(event.kind))invalid('This event is not an editable budget calculation driver.');
      if(!selected.includes(event.periodKey))invalid('Finance event period falls outside the requested effectivePeriod.');
      if(value.scale!==before.policy.currencyScales[event.currency])invalid('Finance event currency precision mismatch.');
      fields.push({collection,key:event.key,metricKey:event.kind,period:event.periodKey,productKey:event.productKey,lineKey:event.lineKey,sourceKey:event.sourceKey,unit:event.currency,currency:event.currency,before:event.amount,after:value});event.amount=value;
    }
  }
  if(candidate.inputs.some(row=>editedAggregates.has(row.key)&&replacedFinanceDriver(candidate,row)))
    invalid('Edit the active Commercial or BOM source rows for this product and period.');
  const detailed=candidate.inputs.filter(isBusiness);
  for(const row of detailed.filter(row=>row.conversion.origin&&['sales_price','annual_reduction'].includes(row.conversion.businessField))) {
    if(detailed.some(other=>other.key!==row.key&&other.conversion.businessGroup===row.conversion.businessGroup&&other.periodKey===row.periodKey&&['sales_price','annual_reduction'].includes(other.conversion.businessField)))
      invalid('Use either a price override or an annual reduction for this market and period.');
  }
  for(const row of detailed.filter(row=>row.module==='bom'&&row.conversion.businessField!=='tooling')) {
    const legacy=candidate.inputs.find(input=>input.metricKey==='cqa.cqa_full.unit_material'&&input.productKey===row.productKey&&input.periodKey===row.periodKey);
    if(legacy&&(legacy.conversion.p06Overrides as Record<string,unknown>|undefined)?.[row.periodKey])invalid('The detailed BOM and an existing aggregate material override overlap. Use a draft without that aggregate override.');
  }
  if(development.size)validateDevelopmentLinks(candidate);
  if(capital.size)validateCapitalLinks(candidate);
  return {candidate:financeSnapshot(candidate,50000),fields,effectivePeriod:{from:effective.from,to:effective.to} as EffectivePeriod};
}

export function previewImpact(before:CalculationReport,after:CalculationReport,fields:{key:string;[key:string]:any}[],displayLinks=false) {
  const comparison=compareCalculations(before,after),affectedProducts:string[]=[],affectedPeriods=new Set<string>();
  for(const product of after.productScope) {
    let affected=false;
    after.products[product].periodic.forEach((row,i)=>{
      const old=before.products[product]?.periodic[i]??{};
      if(Object.entries(row).some(([key,v])=>v.value!==old[key]?.value||v.status!==old[key]?.status)) {affected=true;affectedPeriods.add(after.periods[i]);}
    });if(affected)affectedProducts.push(product);
  }
  // Budget changes have their own financial scope even when operating cash stays unchanged.
  for(const field of fields.filter(f=>f.collection==='events')) {
    if(field.period)affectedPeriods.add(field.period);
    for(const product of field.productKey?[field.productKey]:after.productScope)if(!affectedProducts.includes(product))affectedProducts.push(product);
  }
  affectedProducts.sort();
  const evidence=[...Object.values(before.inputs),...Object.values(after.inputs)],outputs=Object.values(after.outputs);
  const effects=[...new Set(fields.map(f=>f.key))].map(key=>{
    const keys=new Set([key,...fields.filter(f=>f.key===key).flatMap(f=>f.relatedKeys??[])]);
    const upstream=new Set(evidence.filter(v=>v.inputKey&&keys.has(v.inputKey)).map(v=>v.id));
    const affected=outputs.filter(v=>v.upstreamInputs.some(id=>upstream.has(id))),ids=new Set(affected.map(v=>v.id));
    return {key,upstream,affected,ids};
  });
  const links=new Map<string,{from:string|null;to:string}>();
  const allAffected=new Set<string>();
  if(displayLinks){
    for(const effect of effects)for(const id of effect.ids)allAffected.add(id);
    for(const {upstream,affected,ids} of effects){
      for(const value of affected){
        for(const id of value.dependencies){
          if(!ids.has(id)&&!upstream.has(id))continue;
          const from=allAffected.has(id)?after.outputs[id].metricKey:null,to=value.metricKey;
          links.set(JSON.stringify([from,to]),{from,to});
        }
      }
    }
  }
  const paths=displayLinks?[]:effects.map(({key,upstream,affected,ids})=>({fieldKey:key,upstreamInputs:[...upstream],
    nodes:affected.map(v=>({id:v.id,metricKey:v.metricKey,basis:v.basis,unit:v.unit,periods:v.periods,productScope:v.productScope})),
    edges:affected.flatMap(v=>v.dependencies.filter(id=>ids.has(id)||upstream.has(id)).map(id=>({from:id,to:v.id}))),
    status:affected.length?'connected':'no_financial_effect'}));
  return {comparison,fields,affectedProducts,affectedPeriods:after.periods.filter(p=>affectedPeriods.has(p)),paths,
    ...(displayLinks?{impactLinks:[...links.values()]}:{}),
    errors:displayLinks?after.issues.filter(issue=>allAffected.has(issue.outputId))
      .map(({code,message,outputId})=>({code,message,outputId,phase:'candidate'})):
      [...before.issues.map(e=>({...e,phase:'before'})),...after.issues.map(e=>({...e,phase:'candidate'}))]};
}
