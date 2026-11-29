import {candidateValue,inputDecimal} from '/finance-impact.js';
import type {FinanceApi} from '/finance-impact.js';
import {createFinancePreviewCoordinator} from '/finance-preview-state.js';
import {amountText,escapeHtml} from '/finance-view.js';
import type {FinanceAmount,FinanceReport,Workspace} from '/finance-view.js';
import type {financeService} from '../lib/finance.ts';
import type {FixedDecimal} from '../lib/finance-contracts.ts';
import type {CommercialYearCommand} from '../lib/finance-commercial-years.ts';
import type {CommercialDemandCommand,CommercialScopeCommand} from '../lib/finance-commercial-demand.ts';

export type Data=NonNullable<Workspace['commercialEntry']>;
export type Preview=ReturnType<ReturnType<typeof financeService>['panelPreview']>;
export type Scope={product:string;market:string;period:string};
export type Method='sales_price'|'annual_reduction';
export type AnnualCommand={collection:'commercial';action:'add'|'update';productKey:string;marketKey:string;periodKey:string;
  reference:string;currency:string;values:Record<string,FixedDecimal>;useCalculatedVolume?:true;forecastInput?:true;sharedDemandKey?:string|null};
export type CommercialRequest<T=AnnualCommand>={effectivePeriod:{from:string;to:string};changeSet:T[]};
export type CommercialRefresh=(requestKey?:string,signal?:AbortSignal)=>Promise<Workspace>;
type SaveReceipt=NonNullable<Workspace['commercialSaveReceipt']>;
export type FinanceSave<T>={body:CommercialRequest<T>&{
  revision:number;requestKey:string;reason:string;candidateSha256:string;previewCalculationVersion:string
};sent?:boolean;receipt?:SaveReceipt};
export type CommercialGridCommand=AnnualCommand|CommercialYearCommand|CommercialScopeCommand|CommercialDemandCommand;
export type CommercialSave=FinanceSave<CommercialGridCommand>;
type SaveOutcome={status:'saved';workspace:Workspace;receipt:SaveReceipt}|
  {status:'changed';workspace:Workspace}|{status:'rejected';error:Error&{status?:number}};
export const commercialSaveWait=15_000;

export async function deliverFinanceSave<T>(route:string,versionId:string,api:FinanceApi,refresh:CommercialRefresh,
  intent:FinanceSave<T>,signal:AbortSignal):Promise<SaveOutcome> {
  const accept=(receipt:SaveReceipt)=>{
    if(receipt.id!==versionId||receipt.revision!==intent.body.revision+1||receipt.status!=='draft')
      throw Error('The save receipt does not match this draft revision.');
    intent.receipt=receipt;
  };
  if(intent.sent||intent.receipt){
    const workspace=await refresh(intent.body.requestKey,signal);
    if(workspace.commercialSaveReceipt)accept(workspace.commercialSaveReceipt);
    if(intent.receipt)return {status:'saved',workspace,receipt:intent.receipt};
    const version=workspace.current?.details??workspace.baseline?.details;
    if(version?.id!==versionId||version.draftAccess!=='shared'||version.revision!==intent.body.revision)
      return {status:'changed',workspace};
  }
  signal.throwIfAborted();
  intent.sent=true;
  try{accept(await api(route,intent.body,'PUT',signal));}
  catch(error){
    const failure=error as Error&{status?:number};
    if(!signal.aborted&&failure.status&&failure.status>=400&&failure.status<500&&failure.status!==408)
      return {status:'rejected',error:failure};
    throw error;
  }
  return {status:'saved',workspace:await refresh(intent.body.requestKey,signal),receipt:intent.receipt!};
}
export type EntryDraft={data:()=>Data;revision:()=>number;apply:(changes:AnnualCommand[],focus:string,batch:boolean)=>void};
type EntryValues={vehicles:string;configuration:string;units_per_vehicle:string;method:Method;price:string;currency:string;reference:string};
const html=escapeHtml;
const fields={vehicles:'Vehicle demand (vehicles)',planned_volume:'Entered forecast volume (pcs)',configuration:'Configuration rate (%)',units_per_vehicle:'Units per vehicle',
  sales_price:'Original selling price / piece',annual_reduction:'Annual reduction (%)',reference:'Source reference'};
const options=(rows:{key:string;label:string}[])=>rows.map(row=>'<option value="'+html(row.key)+'">'+html(row.label)+'</option>').join('');

export function commercialEntryButton(label:string,id:string,scope?:Scope,batch=false) {
  return '<button type="button" class="small-btn" id="'+html(id)+'" data-commercial-entry="'+(batch?'batch':'single')+'" aria-haspopup="dialog"'+
    (scope?' data-product="'+html(scope.product)+'" data-market="'+html(scope.market)+'" data-period="'+html(scope.period)+'"':'')+'>'+html(label)+'</button>';
}

export function numberField(text:string,label:string,percent=false,whole=false):FixedDecimal {
  let normalized=percent?text.trim().replace(/[%％]$/,'').trim():text.trim();
  if(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(normalized))normalized=normalized.replaceAll(',','');
  const value=candidateValue(normalized);
  if(!value||value.coefficient.startsWith('-'))throw Error(label+' requires a nonnegative number.');
  let coefficient=value.coefficient,scale=value.scale+(percent?2:0);
  while(scale&&coefficient.endsWith('0')){coefficient=coefficient.slice(0,-1)||'0';scale--;}
  if(scale>12)throw Error(label+' exceeds the supported precision.');
  if(whole&&scale)throw Error(label+' requires a whole number.');
  if(percent&&(BigInt(coefficient)>10n**BigInt(scale)||label===fields.annual_reduction&&BigInt(coefficient)===10n**BigInt(scale)))
    throw Error(label+' must be between 0 and '+(label===fields.annual_reduction?'less than 100%.':'100%.'));
  return {coefficient,scale};
}

const pasteHeader=['Year','Vehicle demand','Configuration (%)','Units per vehicle','Pricing method','Quote or reduction','Currency','Source'];
const chineseHeader=['年份','整车需求','配置率(%)','单车用量','定价方式','报价或年降','币种','来源'];
function excelRows(text:string) {
  const records:{cells:string[];line:number}[]=[];
  let cells:string[]=[],value='',quoted=false,closed=false,line=1,start=1;
  for(const char of text.replace(/\r\n?/g,'\n')+'\n'){
    if(quoted){
      if(char==='"'){quoted=false;closed=true;}
      else value+=char;
    }else if(closed&&char==='"'){
      value+='"';quoted=true;closed=false;
    }else if(char==='\t'||char==='\n'){
      cells.push(value.trim());value='';closed=false;
      if(char==='\n'){
        if(cells.some(Boolean))records.push({cells,line:start});
        cells=[];start=line+1;
      }
    }else if(!value&&char==='"')quoted=true;
    else if(closed)throw Error('Row '+start+' has an invalid quoted cell.');
    else value+=char;
    if(char==='\n')line++;
  }
  if(quoted)throw Error('Row '+start+' has an unclosed quoted cell.');
  return records;
}
export function showInput(value:FixedDecimal|undefined,percent=false) {
  if(!value)return '';
  return inputDecimal(percent&&value.scale<2?{coefficient:(BigInt(value.coefficient)*10n**BigInt(2-value.scale)).toString(),scale:0}:
    percent?{...value,scale:value.scale-2}:value);
}

function rebaseCommands(commands:AnnualCommand[],before:Data,after:Data) {
  const overlapping:string[]=[];
  const revisions=commands.map(command=>{
    const find=(data:Data)=>data.rows.find(row=>row.product===command.productKey&&row.market===command.marketKey&&row.period===command.periodKey);
    const original=find(before),updated=find(after);
    const base:AnnualCommand={...command,action:updated?'update':'add',
      currency:updated?.currency??command.currency,reference:updated?.reference??'',values:{}};
    const mine={...base,values:{...base.values}},latest={...base,values:{...base.values}};
    const compare=(field:string,old:string,local:string,fresh:string)=>{
      const conflict=fresh!==old&&local!==old&&fresh!==local;
      if(conflict)overlapping.push(command.periodKey+' · '+field+' · '+(fresh||'—')+' → '+(local||'—'));
      return {localChanged:local!==old,conflict};
    };
    for(const field of ['currency','reference'] as const){
      const originalText=original?.[field]??(field==='currency'?command.currency:'');
      const edit=compare(field,originalText,command[field],base[field]);
      if(edit.localChanged)mine[field]=command[field];
      if(edit.localChanged&&!edit.conflict)latest[field]=command[field];
    }
    for(const field of ['vehicles','configuration','units_per_vehicle','sales_price','annual_reduction'] as const){
      const local=command.values[field],fresh=updated?.values[field],old=original?.values[field];
      const label=(value:FixedDecimal|undefined)=>showInput(value,field==='configuration'||field==='annual_reduction');
      const edit=compare(fields[field],label(old),label(local),label(fresh));
      const myValue=edit.localChanged?local:fresh,freshValue=edit.localChanged&&!edit.conflict?local:fresh;
      if(myValue)mine.values[field]=myValue;
      if(freshValue)latest.values[field]=freshValue;
    }
    const pricingMethod=(values:AnnualCommand['values'])=>values.annual_reduction?'annual_reduction':'sales_price';
    if(mine.values.annual_reduction&&mine.values.sales_price||latest.values.annual_reduction&&latest.values.sales_price){
      const choosePrice=(result:AnnualCommand,chosen:AnnualCommand['values'],currency:string)=>{
        delete result.values.annual_reduction;delete result.values.sales_price;
        const field=pricingMethod(chosen);
        if(chosen[field])result.values[field]=chosen[field];
        result.currency=currency;
      };
      choosePrice(mine,command.values,command.currency);
      choosePrice(latest,updated?.values??{},base.currency);
    }
    return {mine,latest};
  });
  return {commands:revisions,overlapping};
}

export function mountCommercialEntry(root:HTMLElement,initial:Data,version:FinanceReport,projectId:string,api:FinanceApi,
  defaults:Scope,refresh:CommercialRefresh,onSaved:(focus:string,removed?:string[])=>void,draft?:EntryDraft) {
  const coordinator=createFinancePreviewCoordinator();
  const route='projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(version.details.id);
  let data=initial,revision=version.details.revision,dirty=false,saving=false,pending=false,reloaded=false;
  let dialog:HTMLDialogElement|undefined,trigger:HTMLButtonElement|undefined;
  function dismiss() {
    if(saving||dirty&&!confirm('Discard the unsaved forecast change?'))return;
    const button=trigger;
    dispose();
    if(reloaded&&button){reloaded=false;onSaved(button.id);}
    else button?.focus({preventScroll:true});
  }
  function dispose() {
    coordinator.invalidate();dialog?.close();dialog?.remove();
    dialog=undefined;trigger=undefined;dirty=false;saving=false;pending=false;
  }
  function open(button:HTMLButtonElement) {
    if(draft){data=draft.data();revision=draft.revision();}
    trigger=button;
    const batch=button.dataset.commercialEntry==='batch';
    dialog=document.createElement('dialog');
    const modal=dialog;
    modal.className='fin-commercial-dialog';
    if(innerWidth>document.documentElement.clientWidth)modal.classList.add('fin-commercial-scrollbar');
    modal.setAttribute('aria-labelledby','fin-commercial-title');
    modal.innerHTML='<div class="fin-commercial-dialog-head"><div><h2 id="fin-commercial-title" tabindex="-1">Annual forecast</h2><p class="fin-muted" id="fin-commercial-scope"></p></div>'+
      '<button type="button" class="small-btn" data-close-forecast>Close</button></div>'+
      '<div class="fin-commercial-body"><form id="fin-commercial-form" novalidate>'+
      '<div class="fin-commercial-scope"><label>Product<select name="product"></select></label>'+
      '<label>Market<select name="market"></select></label><label'+(batch?' hidden':'')+'>Period<select name="period"></select></label></div>'+
      '<div class="fin-commercial-fields"'+(batch?' hidden':'')+'><label>'+fields.vehicles+'<input name="vehicles" inputmode="numeric"></label>'+
      '<label>'+fields.configuration+'<input name="configuration" inputmode="decimal"></label>'+
      '<label>'+fields.units_per_vehicle+'<input name="units_per_vehicle" inputmode="decimal"></label>'+
      '<label>Pricing method<select name="pricing"><option value="sales_price">Fixed quote</option><option value="annual_reduction">Annual reduction</option></select></label>'+
      '<label><span id="fin-commercial-price-label"></span><input name="price" inputmode="decimal"></label>'+
      '<label>Quote currency<select name="currency"></select></label>'+
      '<p class="fin-muted fin-commercial-wide" id="fin-commercial-prior" hidden></p>'+
      '<label class="fin-commercial-wide">'+fields.reference+'<input name="reference" maxlength="200"></label></div>'+
      (batch?'<label>Excel rows<textarea name="excel" rows="6" spellcheck="false" aria-describedby="fin-commercial-columns"></textarea></label>'+
        '<p id="fin-commercial-columns" class="fin-muted">'+html(pasteHeader.join(' · '))+'. Use Quote or Reduction and enter one row per period.</p>'+
        '<div class="fin-actions fin-commercial-template"><button class="small-btn" type="button" data-forecast-headers>Copy headers</button>'+
        '<button class="small-btn" type="button" data-forecast-example>Insert example rows</button></div>':'')+
      '<div class="fin-actions"><button class="primary" type="submit">'+(draft?'Apply to table':'Preview changes')+'</button>'+
      '<button class="small-btn" data-copy-forecast type="button">Copy previous period</button></div></form>'+
      '<section id="fin-commercial-review" hidden></section><p id="fin-commercial-message" role="status"></p>'+
      '<button class="small-btn" data-refresh-forecast type="button" hidden>Review latest revision</button></div>';
    const $=<T extends HTMLElement=HTMLElement>(selector:string)=>modal.querySelector<T>(selector)!;
    const form=$<HTMLFormElement>('form'),heading=$('#fin-commercial-title'),context=$('#fin-commercial-scope'),message=$('#fin-commercial-message');
    const review=$('#fin-commercial-review'),latest=$<HTMLButtonElement>('[data-refresh-forecast]');
    const copy=$<HTMLButtonElement>('[data-copy-forecast]'),submit=$<HTMLButtonElement>('[type=submit]'),close=$<HTMLButtonElement>('[data-close-forecast]');
    const control=(name:string)=>form.elements.namedItem(name) as HTMLInputElement|HTMLSelectElement;
    const products=control('product'),markets=control('market'),periods=control('period'),currency=control('currency'),pricing=control('pricing');
    const value=(name:string)=>control(name).value;
    const excel=batch?$<HTMLTextAreaElement>('[name=excel]'):null;
    const row=(period:string)=>data.rows.find(row=>row.product===products.value&&row.market===markets.value&&row.period===period);
    const periodIndex=()=>data.periods.findIndex(period=>period.key===periods.value);
    const saved=()=>row(periods.value);
    const prior=()=>row(data.periods[periodIndex()-1]?.key??'');
    const inheritedQuote=()=>{
      for(let i=periodIndex()-1;i>=0;i--){
        const previous=row(data.periods[i].key);
        if(previous?.currency)return {currency:previous.currency,reference:previous.reference,label:data.periods[i].label};
        if(!previous?.values.annual_reduction)break;
      }
      return null;
    };
    type Request=CommercialRequest;
    const rowNumbers=new Map<string,number>();
    let approved:{response:Preview;request:Request;key:string}|null=null;
    let pendingSave:CommercialSave|undefined,reviewRequest:Request|undefined;
    function setOptions(select:HTMLInputElement|HTMLSelectElement,items:{key:string;label:string}[],selected:string) {
      select.innerHTML=options(items);
      if(items.some(item=>item.key===selected))select.value=selected;
    }
    function marketOptions(selected:string) {
      setOptions(markets,data.markets.filter(market=>!market.product||market.product===products.value),selected);
    }
    function syncPricing() {
      const cut=pricing.value==='annual_reduction',inherited=inheritedQuote();
      $('#fin-commercial-price-label').textContent=fields[pricing.value as 'sales_price'|'annual_reduction'];
      currency.disabled=cut;
      if(cut)currency.value=inherited?.currency??data.currency;
      const priorLabel=$('#fin-commercial-prior');
      priorLabel.hidden=!cut;
      priorLabel.textContent=inherited?'Quote basis · '+inherited.label+' · '+inherited.currency+' · '+inherited.reference:'The previous period needs an effective quote.';
    }
    function fill(record=saved(),reference=record?.reference??'') {
      const values=record?.values??{};
      for(const field of ['vehicles','configuration','units_per_vehicle'])control(field).value=showInput(values[field],field==='configuration');
      pricing.value=values.annual_reduction?'annual_reduction':'sales_price';
      control('price').value=showInput(values[pricing.value],pricing.value==='annual_reduction');
      currency.value=record?.currency??data.currency;
      control('reference').value=reference;
      syncPricing();
    }
    function title() {
      heading.textContent=batch?'Paste annual forecasts from Excel':saved()?'Edit annual forecast':'Add annual forecast';
      context.textContent=[data.products.find(product=>product.key===products.value)?.label,
        data.markets.find(market=>market.key===markets.value)?.label,batch?'All operating periods':data.periods[periodIndex()]?.label,
        'Revision '+revision].filter(Boolean).join(' · ');
    }
    function clearPreview() {
      coordinator.invalidate();approved=null;pending=false;
      submit.disabled=!markets.value||!periods.value;
      review.hidden=true;form.hidden=false;title();
      message.textContent='';
    }
    function markDirty() {dirty=true;clearPreview();}
    function changeScope(select:HTMLInputElement|HTMLSelectElement,previous:string) {
      if(dirty&&!confirm('Discard the unsaved forecast change?')){select.value=previous;return false;}
      dirty=false;
      return true;
    }
    function command(periodKey:string,entry:EntryValues):AnnualCommand {
      const reference=entry.reference.trim(),sourceCurrency=entry.currency.toUpperCase();
      if(!reference||reference.length>200)throw Error('Enter a quote or planning reference of 1–200 characters.');
      if(!data.currencies.includes(sourceCurrency))throw Error('Select a configured quote currency.');
      return {collection:'commercial',action:row(periodKey)?'update':'add',productKey:products.value,marketKey:markets.value,periodKey,reference,
        currency:sourceCurrency,values:{
          vehicles:numberField(entry.vehicles,fields.vehicles,false,true),
          configuration:numberField(entry.configuration,fields.configuration,true),
          units_per_vehicle:numberField(entry.units_per_vehicle,fields.units_per_vehicle),
          [entry.method]:numberField(entry.price,fields[entry.method],entry.method==='annual_reduction')}};
    }
    function request():Request {
      if(!excel){
        const period=periods.value;
        return {effectivePeriod:{from:period,to:period},changeSet:[command(period,{
          vehicles:value('vehicles'),configuration:value('configuration'),units_per_vehicle:value('units_per_vehicle'),
          method:value('pricing') as Method,price:value('price'),currency:currency.value,reference:value('reference')})]};
      }
      const rows=excelRows(excel.value),changeSet:Request['changeSet']=[],errors:string[]=[];
      if(rows[0]&&[pasteHeader,chineseHeader].some(headers=>headers.every((header,i)=>rows[0].cells[i]?.replace(/[（）]/g,mark=>mark==='（'?'(':')').toLowerCase()===header.toLowerCase())))rows.shift();
      if(!rows.length)throw Error('Paste at least one annual forecast row.');
      if(rows.length>200)throw Error('Paste at most 200 annual rows at a time. A save can change up to 200 source fields.');
      rowNumbers.clear();
      for(const {cells,line} of rows){
        try {
          if(cells.length!==8)throw Error('Use eight columns in the displayed order.');
          const [year,vehicles,configuration,units_per_vehicle,pricing,price,currency,reference]=cells;
          const matches=data.periods.filter(period=>[period.key,period.label,String(period.year??'')].includes(year));
          if(!year||matches.length!==1)throw Error('Enter an unambiguous operating year or period key from this draft.');
          const key=matches[0].key;
          if(rowNumbers.has(key))throw Error('The period duplicates row '+rowNumbers.get(key)+'.');
          rowNumbers.set(key,line);
          const method=['quote','fixed quote','报价'].includes(pricing.toLowerCase())?'sales_price':
            ['reduction','annual reduction','年降'].includes(pricing.toLowerCase())?'annual_reduction':null;
          if(!method)throw Error('Pricing method must be Quote or Reduction.');
          changeSet.push(command(key,{vehicles,configuration,units_per_vehicle,method,price,currency,reference}));
        } catch(error){errors.push('Row '+line+' · '+(error as Error).message);}
      }
      if(errors.length)throw Error(errors.join('\n'));
      const affected=data.periods.filter(period=>rowNumbers.has(period.key));
      return {effectivePeriod:{from:affected[0].key,to:affected.at(-1)!.key},changeSet};
    }
    function displayPreview(response:Preview,request:Request) {
      const changed=new Set(response.fields.filter(field=>field.productKey===products.value&&field.marketKey===markets.value).map(field=>field.period));
      const byPeriod=response.comparison.products[products.value]?.periodic??[];
      const terms=['market_volume_','market_price_','market_revenue_'].map(key=>key+markets.value);
      const number=(amount?:FinanceAmount|null,delta=false)=>amountText(amount?{...amount,unit:''}:amount,delta);
      const rows=response.candidate.periods.flatMap((period,index)=>{
        const direct=changed.has(period);
        const metrics=terms.map(key=>byPeriod[index]?.[key]);
        const computed=metrics.some(pair=>pair?.before?.value!==pair?.after?.value||pair?.before?.status!==pair?.after?.status);
        const label=data.periods.find(item=>item.key===period)?.label??period;
        const command=request.changeSet.find(change=>change.periodKey===period);
        if(!direct&&!computed&&!command)return [];
        const cells=metrics.map(pair=>'<td><small>Before '+html(number(pair?.before))+'</small><span>After '+html(number(pair?.after))+'</span></td>').join('');
        const revenue=metrics[2];
        const delta=revenue?.delta?.value!=null?revenue.delta:
          command?.action==='add'&&revenue?.before?.value==null?revenue?.after:null;
        return ['<tr><th scope="row">'+html(label)+'</th><td>'+(direct?(command?.action==='add'?'Added':'Edited'):computed?'Carried forward':'Unchanged')+
          '</td><td>'+html(number(delta,true))+'</td>'+cells+'</tr>'];
      });
      const sourceChanges=new Set<string>();
      const fieldChanges=response.fields.flatMap(field=>{
        const metric=String(field.metricKey).replace('p08.','') as keyof typeof fields;
        const percent=metric==='configuration'||metric==='annual_reduction';
        const before=field.before?showInput(field.before,percent)+(field.beforeCurrency?' '+field.beforeCurrency:''):'—';
        const after=field.after?showInput(field.after,percent)+(field.currency?' '+field.currency:''):'—';
        const period=data.periods.find(period=>period.key===field.period)?.label??field.period;
        if(field.referenceBefore!==field.referenceAfter)
          sourceChanges.add(period+' · Source reference · '+(field.referenceBefore??'—')+' → '+(field.referenceAfter??'—'));
        return before===after?[]:[period+' · '+(fields[metric]??metric)+' · '+before+' → '+after];
      });
      const revenue=response.commercialRevenue?.find(item=>item.product===products.value&&item.market===markets.value);
      const reportingCurrency=revenue?.unit??data.currency;
      const total=revenue?.delta!=null?'Combined revenue change '+amountText(
        {value:revenue.delta,displayValue:revenue.delta,unit:revenue.unit,status:'ok'},true)+' · ':'';
      review.innerHTML='<p class="fin-muted fin-commercial-impact-summary">'+html(total+'Preview only · Unsaved')+'</p>'+
        '<div class="fin-table-scroll" tabindex="0" role="region" aria-label="Forecast changes">'+
        '<table><thead><tr>'+['Period','Change','Δ Revenue ('+reportingCurrency+')','Volume (pcs)','Price ('+reportingCurrency+'/pc)','Revenue ('+reportingCurrency+')']
          .map(label=>'<th scope="col">'+html(label)+'</th>').join('')+
        '</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>'+
        '<details><summary>Changed inputs and references</summary><ul>'+
        [...fieldChanges,...sourceChanges].map(change=>'<li>'+html(change)+'</li>').join('')+'</ul></details>'+
        '<div class="fin-actions fin-commercial-review-actions"><button type="button" class="small-btn" data-edit-forecast>Back to edit</button>'+
        '<button type="button" class="primary" data-save-forecast'+(response.saveBlocked?' disabled':'')+'>Save draft</button></div>';
      form.hidden=true;review.hidden=false;
      heading.textContent='Forecast change preview';heading.focus({preventScroll:true});
      $('.fin-commercial-body').scrollTop=0;
      if(response.saveBlocked)message.textContent='This forecast is blocked by the calculation checks. '+response.errors
        .filter(issue=>issue.phase==='candidate'&&!response.errors.some(prior=>prior.phase==='before'&&prior.outputId===issue.outputId&&prior.code===issue.code))
        .slice(0,3).map(issue=>issue.message).join(' ');
      $('[data-edit-forecast]').onclick=()=>{clearPreview();heading.focus({preventScroll:true});};
      $<HTMLButtonElement>('[data-save-forecast]').onclick=save;
    }
    function onError(error:Error&{status?:number},submitted?:Request) {
      if(error.status===409&&submitted) {
        reviewRequest=submitted;
        clearPreview();form.inert=true;latest.hidden=false;
        message.textContent='The draft revision has changed. Review the latest revision and preview your inputs again.';
      } else {
        const problem=data.periods.find(period=>error.message.includes(period.label+' / '+markets.value+':'));
        const line=problem&&excel?rowNumbers.get(problem.key):undefined;
        message.textContent=(line?'Row '+line+' · ':'')+error.message;
      }
    }
    async function save() {
      if(!approved||saving||approved.response.saveBlocked)return;
      const {response,request,key}=approved;
      const action=$<HTMLButtonElement>('[data-save-forecast]'),back=$<HTMLButtonElement>('[data-edit-forecast]');
      action.disabled=back.disabled=close.disabled=true;saving=true;message.textContent='Saving forecast…';
      pendingSave??={body:{...request,revision,requestKey:key,reason:'Save commercial forecast',
        candidateSha256:response.candidateSha256,previewCalculationVersion:response.calculationVersion}};
      const deadline=AbortSignal.timeout(commercialSaveWait);
      try {
        const outcome=await deliverFinanceSave(route,version.details.id,api,refresh,pendingSave,deadline);
        if(!modal.isConnected)return;
        pendingSave=undefined;
        if(outcome.status==='rejected'){
          onError(outcome.error,request);
          if(outcome.error.status===409)await checkForApproval();
          return;
        }
        if(outcome.status==='changed'){
          onError(Object.assign(Error('Draft revision changed'),{status:409}),request);
          readableDraft(outcome.workspace);
          return;
        }
        dispose();onSaved(button.id,response.fields.filter(field=>field.after===null).map(field=>field.key));
      } catch(error) {
        if(modal.isConnected)message.textContent=pendingSave?.receipt?'Save confirmed. Select Save draft to refresh and verify the latest revision.':
          (deadline.aborted?'The save response timed out.':'The save reply is unavailable.')+
          ' Your inputs are retained. Select Save draft to check the result before retrying.';
      } finally {
        saving=false;
        if(modal.isConnected){action.disabled=close.disabled=false;back.disabled=!!pendingSave;}
      }
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      if(pending)return;
      let submitted:Request|undefined;
      try {
        submitted=request();
        if(draft){
          draft.apply(submitted.changeSet,button.id,batch);
          dispose();
          document.getElementById(button.id)?.focus({preventScroll:true});
          return;
        }
        pending=true;submit.disabled=true;message.textContent='Calculating changes…';
        const result=await coordinator.run({projectId,versionId:version.details.id,revision,requestKey:crypto.randomUUID()},token=>
          api(route+'/preview?view=panel',{...submitted,revision:token.revision,requestKey:token.requestKey,clientSequence:token.clientSequence,
            reason:'Preview commercial forecast'},'POST',AbortSignal.timeout(commercialSaveWait)));
        if(!modal.isConnected||result.status==='stale')return;
        pending=false;submit.disabled=false;
        if(result.status==='failed')throw result.error;
        const response=result.result as Preview;
        approved={response,request:submitted,key:crypto.randomUUID()};message.textContent='';displayPreview(response,submitted);
      } catch(error) {
        if(modal.isConnected){
          pending=false;submit.disabled=false;
          onError(error as Error,submitted);
          if((error as {status?:number}).status===409)await checkForApproval();
        }
      }
    };
    function readableDraft(fresh:Workspace) {
      const active=fresh.current??fresh.baseline;
      if(active?.details.id===version.details.id&&active.details.draftAccess==='shared'&&fresh.commercialEntry)return true;
      form.hidden=false;form.inert=true;review.hidden=true;latest.hidden=true;
      reloaded=true;
      message.textContent=(active?.details.id===version.details.id&&active.details.status==='frozen'
        ?'This draft has been approved and is read-only. ':'This draft is no longer editable. ')+'Your unsaved inputs are retained for review.';
      return false;
    }
    async function checkForApproval() {
      try{
        const fresh=await refresh(undefined,AbortSignal.timeout(commercialSaveWait));
        if(modal.isConnected&&reviewRequest)readableDraft(fresh);
      }catch{/* The manual review control remains available. */}
    }
    latest.onclick=async()=>{
      latest.disabled=true;
      try {
        const fresh=await refresh(undefined,AbortSignal.timeout(commercialSaveWait)),active=fresh.current??fresh.baseline;
        if(!modal.isConnected||!reviewRequest||!readableDraft(fresh))return;
        const newData=fresh.commercialEntry!,plan=rebaseCommands(reviewRequest.changeSet,data,newData);
        const apply=(useLatest:boolean)=>{
          data=newData;revision=active!.details.revision;reloaded=true;reviewRequest=undefined;
          const merged=plan.commands.map(cmd=>useLatest?cmd.latest:cmd.mine);
          if(excel){
            const quoted=(text:string)=>/[\t\n"]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
            excel.value=[pasteHeader,...merged.map(cmd=>{
              const method=cmd.values.annual_reduction?'annual_reduction':'sales_price';
              return [cmd.periodKey,showInput(cmd.values.vehicles),showInput(cmd.values.configuration,true),
                showInput(cmd.values.units_per_vehicle),method==='annual_reduction'?'Reduction':'Quote',showInput(cmd.values[method],method==='annual_reduction'),
                cmd.currency,cmd.reference];
            })].map(record=>record.map(quoted).join('\t')).join('\n');
          }else{
            const cmd=merged[0];
            fill({product:cmd.productKey,market:cmd.marketKey,period:cmd.periodKey,values:cmd.values,
              currency:cmd.currency,reference:cmd.reference,readOnly:false,sharedDemandKey:cmd.sharedDemandKey??''});
          }
          latest.hidden=true;form.inert=false;title();
          message.textContent='Latest revision loaded. Preview your changes before saving.';
        };
        if(!plan.overlapping.length)apply(false);
        else {
          latest.hidden=true;
          message.innerHTML='<p>Choose which values to keep for overlapping fields.</p><ul>'+plan.overlapping.map(item=>'<li>'+html(item)+'</li>').join('')+
            '</ul><button class="small-btn" type="button" data-keep-latest>Use latest</button> '+
            '<button class="small-btn" type="button" data-keep-mine>Keep my edits</button>';
          $('[data-keep-latest]').onclick=()=>apply(true);
          $('[data-keep-mine]').onclick=()=>apply(false);
        }
      } catch(error) {if(modal.isConnected)message.textContent=(error as Error).message;}
      finally {latest.disabled=false;}
    };
    copy.onclick=()=>{fill(prior(),'');markDirty();control('reference').focus();};
    const selectedMarket=button.dataset.market||defaults.market;
    const selectedProduct=button.dataset.product||defaults.product||data.markets.find(market=>market.key===selectedMarket)?.product||'';
    setOptions(products,data.products,selectedProduct);
    marketOptions(selectedMarket);
    setOptions(periods,data.periods,button.dataset.period||defaults.period);
    setOptions(currency,data.currencies.map(code=>({key:code,label:code})),data.currency);
    let scope={product:products.value,market:markets.value,period:periods.value};
    function loadScope() {
      scope={product:products.value,market:markets.value,period:periods.value};
      fill();clearPreview();copy.hidden=batch||!prior();
      if(excel)excel.value='';
    }
    products.onchange=()=>{if(changeScope(products,scope.product)){marketOptions(scope.market);loadScope();}};
    markets.onchange=()=>{if(changeScope(markets,scope.market))loadScope();};
    periods.onchange=()=>{if(changeScope(periods,scope.period))loadScope();};
    pricing.onchange=()=>{control('price').value=showInput(saved()?.values[pricing.value],pricing.value==='annual_reduction');syncPricing();markDirty();};
    form.oninput=event=>{if(![products,markets,periods,pricing].includes(event.target as HTMLInputElement))markDirty();};
    close.onclick=dismiss;
    modal.oncancel=event=>{event.preventDefault();dismiss();};
    if(excel){
      $('[data-forecast-headers]').onclick=async()=>{
        try {
          await navigator.clipboard.writeText(pasteHeader.join('\t'));
          message.textContent='Headers copied.';
        } catch {
          if(!excel.value){excel.value=pasteHeader.join('\t');markDirty();excel.select();}
          message.textContent='Select and copy the displayed column names.';
        }
      };
      $('[data-forecast-example]').onclick=()=>{
        if(excel.value&&!confirm('Replace the current pasted rows with an example?'))return;
        const example=data.periods.slice(0,2).map((period,index)=>
          [period.label,index?12000:10000,'80%',2,index?'Reduction':'Quote',index?'2%':100,data.currency,'Customer forecast example']);
        excel.value=[pasteHeader,...example].map(row=>row.join('\t')).join('\n');
        markDirty();excel.focus();
      };
    }
    loadScope();
    root.append(modal);modal.showModal();heading.focus({preventScroll:true});
  }
  return {open,dirty:()=>dirty,saving:()=>saving,dispose};
}
