import {amountCell,escapeHtml as html,metricLabel} from '/finance-view.js';
import type {Dictionary,FinanceReport,Workspace} from '/finance-view.js';
import type {FinanceApi} from '/finance-impact.js';
import type {FinanceFxQuote,FinanceFxSnapshot} from '../lib/finance-fx.ts';

export function currencyOptions(currencies:Record<string,number>,selected:string) {
  return Object.keys(currencies).sort().map(code=>'<option value="'+html(code)+'"'+(code===selected?' selected':'')+'>'+html(code)+'</option>').join('');
}

export function displayCurrencySelect(workspace:Workspace) {
  return '<label>Display currency<select id="fin-display-currency" data-filter-key="displayCurrency">'+
    currencyOptions(workspace.currencyOptions,workspace.displayCurrency??'')+'</select></label>';
}

export function fxBasisText(basis:Workspace['fxBasis']) {
  if(!basis||basis.kind==='missing')return 'FX snapshot pending';
  if(basis.kind==='archived_workbook')return 'Approved CQA workbook FX';
  if(basis.kind==='legacy_period_rates')return 'Documented legacy period rates';
  const s=basis.snapshot;
  return [s.date,s.period,'Base '+s.base,s.source].filter(Boolean).join(' · ');
}

const rateFields=(base:string,codes:string[],rates:Record<string,string>)=>codes.filter(code=>code!==base).map(code=>
  '<label>1 '+html(base)+' = '+html(code)+'<input name="rate-'+html(code)+'" inputmode="decimal" maxlength="37" value="'+html(rates[code])+'"></label>').join('');
const equation=(quote:FinanceFxQuote)=>'1 '+html(quote.from)+' = '+html(quote.rate)+' '+html(quote.to);
const pairRow=(currencies:Record<string,number>,quote?:FinanceFxQuote)=>'<fieldset data-fx-pair><legend>Original currency pair</legend>'+
  '<div class="fin-filters"><label>From 1 unit<select name="fx-from"><option value="">Select currency</option>'+
  currencyOptions(currencies,quote?.from??'')+'</select></label><label>Quoted currency<select name="fx-to"><option value="">Select currency</option>'+
  currencyOptions(currencies,quote?.to??'')+'</select></label><label>Quoted amount<input name="fx-rate" inputmode="decimal" maxlength="37" value="'+html(quote?.rate)+
  '"></label></div><button class="small-btn" type="button" data-remove-fx-pair>Remove pair</button></fieldset>';
const equations=(items:FinanceFxQuote[])=>items.length?'<ul>'+items.map(quote=>'<li>'+equation(quote)+'</li>').join('')+'</ul>':'';

export function versionFxPanel(workspace:Workspace,report:FinanceReport) {
  const fx=workspace.fxBasis?.snapshot,main=report.details.currency;
  const base=fx?.base??main,currencies=workspace.fxCurrencyOptions;
  const pairs=fx?.quotes??[],quoted=pairs.length>0;
  const equivalents=workspace.fxBasis?.kind==='version'?workspace.fxBasis.equivalences??[]:[];
  const direction=fx?'<p>'+Object.entries(fx.rates).map(([code,rate])=>'1 '+html(fx.base)+' = '+html(rate)+' '+html(code)).join(' · ')+'</p>':'';
  return '<section class="fin-panel"><div class="fin-panel-head"><h2>Version exchange rates</h2></div>'+
    '<p>Case currency <strong>'+html(main)+'</strong> · Display currency <strong>'+html(report.currency)+'</strong> · '+html(fxBasisText(workspace.fxBasis))+'</p>'+
    direction+(quoted?'<p>Original quotes</p>'+equations(pairs)+'<details><summary>Equivalent currency pairs</summary>'+
      equations(equivalents)+'</details>':'')+(fx?.note?'<p>'+html(fx.note)+'</p>':'')+
    (workspace.archived?'<p class="fin-muted">This version uses the archived workbook’s approved valuation basis.</p>':'')+
    '<div class="fin-actions"><button class="small-btn" type="button" id="fin-export-snapshot">Export source snapshot</button>'+
    '<button class="small-btn" type="button" id="fin-export-dashboard">Export dashboard results</button></div>'+
    '<p id="fin-business-status" role="status"></p>'+
    (workspace.canEditFx?'<details id="fin-fx-settings"><summary>Edit version exchange rates</summary>'+
      '<p class="fin-muted">Supply a reference date or period. Use rates against the selected base or enter each quotation with both currencies. Blank rates remain pending.</p>'+
      '<form id="fin-fx-form"><div class="fin-filters"><label>Case currency<select name="currency">'+currencyOptions(currencies,main)+'</select></label>'+
      '<label>FX base<select name="base">'+currencyOptions(currencies,base)+'</select></label>'+
      '<label>Reference date<input name="date" type="date" value="'+html(fx?.date) +'"></label>'+
      '<label>Reference period<input name="period" maxlength="100" value="'+html(fx?.period)+'"></label></div>'+
      '<label>Rate entry method<select name="quoteMode"><option value="base"'+(quoted?'':' selected')+'>Rates against the FX base</option>'+
      '<option value="pairs"'+(quoted?' selected':'')+'>Original currency pairs</option></select></label>'+
      '<div data-fx-base-fields'+(quoted?' hidden':'')+'><div class="fin-filters" data-fx-rates>'+rateFields(base,Object.keys(currencies).sort(),fx?.rates??{})+'</div></div>'+
      '<div data-fx-quote-fields'+(quoted?'':' hidden')+'><div data-fx-pairs>'+
      (quoted?pairs.map(quote=>pairRow(currencies,quote)).join(''):pairRow(currencies))+'</div>'+
      '<button class="small-btn" type="button" data-add-fx-pair>Add currency pair</button></div>'+
      '<div class="fin-filters"><label>FX note<input name="note" maxlength="2000" value="'+html(fx?.note)+'"></label>'+
      '<label>Change reason<input name="reason" maxlength="2000" required></label></div>'+
      '<div class="fin-actions"><button class="small-btn" type="submit" value="preview">Preview rate changes</button>'+
      '<button class="primary" type="submit" value="save" disabled>Save version rates</button></div>'+
      '<p role="status" data-fx-status></p><div data-fx-preview></div></form></details>':'')+'</section>';
}

export function downloadFinanceJson(filename:string,data:unknown){
  const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=href;a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}

export function mountVersionFx(root:HTMLElement,workspace:Workspace,report:FinanceReport,api:FinanceApi,path:string,dictionary:Dictionary,
  dashboardSelection:(full:Workspace)=>unknown,onSaved:()=>void) {
  const form=root.querySelector<HTMLFormElement>('#fin-fx-form'),status=root.querySelector<HTMLElement>('#fin-business-status')!;
  const revision=report.details.revision,versionPath=path+'/versions/'+encodeURIComponent(report.details.id);
  const exportButton=root.querySelector<HTMLButtonElement>('#fin-export-snapshot')!;
  exportButton.onclick=async()=>{
    exportButton.disabled=true;
    try {
      const {snapshot,revision:exportedRevision}=await api(versionPath);
      if(exportedRevision!==revision)throw Error('The version changed. Reload the dashboard before exporting.');
      downloadFinanceJson('finance-'+report.details.id+'-r'+revision+'-snapshot.json',snapshot);
    } catch(error){status.textContent=(error as Error).message;}
    finally{exportButton.disabled=false;}
  };
  const exportDashboard=root.querySelector<HTMLButtonElement>('#fin-export-dashboard')!;
  exportDashboard.onclick=async()=>{
    exportDashboard.disabled=true;
    try{
      const query=new URLSearchParams();
      if(workspace.baseline)query.set('baseline',workspace.baseline.details.id);
      if(workspace.current)query.set('version',workspace.current.details.id);
      if(workspace.displayCurrency)query.set('displayCurrency',workspace.displayCurrency);
      const full:Workspace=await api(path+'/workspace?'+query);
      for(const side of ['current','baseline'] as const){
        if(full[side]?.details.id!==workspace[side]?.details.id||full[side]?.details.revision!==workspace[side]?.details.revision)
          throw Error('The version changed. Reload the dashboard before exporting.');
      }
      downloadFinanceJson('finance-dashboard.json',{format:'finance-dashboard-v1',displayCurrency:full.displayCurrency,fxMode:'own',
        selection:dashboardSelection(full),baseline:full.baseline,current:full.current,comparison:full.comparison});
    }catch(error){status.textContent=(error as Error).message;}
    finally{exportDashboard.disabled=false;}
  };
  if(!form)return;
  const preview=root.querySelector<HTMLElement>('[data-fx-preview]')!,message=root.querySelector<HTMLElement>('[data-fx-status]')!;
  const base=form.elements.namedItem('base') as HTMLSelectElement;
  const mode=form.elements.namedItem('quoteMode') as HTMLSelectElement;
  const pairList=form.querySelector<HTMLElement>('[data-fx-pairs]')!;
  const rateList=form.querySelector<HTMLElement>('[data-fx-rates]')!;
  const save=form.querySelector<HTMLButtonElement>('[value="save"]')!,previewButton=form.querySelector<HTMLButtonElement>('[value="preview"]')!;
  let dirty=false,savingRates=false;
  const clear=()=>{dirty=true;candidate=undefined;save.disabled=true;preview.replaceChildren();message.textContent='';};
  let candidate:{requestKey:string;reason:string;revision:number;fxSettings:unknown;candidateSha256:string}|undefined;
  form.oninput=clear;
  base.onchange=()=>{
    // A number quoted against the previous base has a different meaning. Ask for the new quotes explicitly.
    rateList.innerHTML=rateFields(base.value,Array.from(base.options,option=>option.value),{});
    clear();
  };
  mode.onchange=()=>{
    form.querySelector<HTMLElement>('[data-fx-base-fields]')!.hidden=mode.value!=='base';
    form.querySelector<HTMLElement>('[data-fx-quote-fields]')!.hidden=mode.value!=='pairs';
    clear();
  };
  form.querySelector<HTMLButtonElement>('[data-add-fx-pair]')!.onclick=()=>{
    pairList.insertAdjacentHTML('beforeend',pairRow(workspace.fxCurrencyOptions));
    pairList.lastElementChild?.querySelector('select')?.focus();clear();
  };
  pairList.onclick=event=>{
    const button=(event.target as Element).closest('[data-remove-fx-pair]');
    if(button){button.closest('[data-fx-pair]')?.remove();form.querySelector<HTMLButtonElement>('[data-add-fx-pair]')?.focus();clear();}
  };
  form.onsubmit=async event=>{
    event.preventDefault();const fields=new FormData(form);
    const saving=(event.submitter as HTMLButtonElement|null)?.value==='save';
    if(saving&&!candidate)return;
    const rates=Object.fromEntries([...fields].filter(([key,value])=>key.startsWith('rate-')&&String(value).trim())
      .map(([key,value])=>[key.slice(5),String(value).trim()]));
    const quotes=mode.value==='pairs'?[...pairList.querySelectorAll('[data-fx-pair]')].flatMap(row=>{
      const read=(name:string)=>row.querySelector<HTMLInputElement|HTMLSelectElement>('[name="'+name+'"]')!.value.trim();
      const from=read('fx-from'),to=read('fx-to'),rate=read('fx-rate');
      return from||to||rate?[{from,to,rate}]:[];
    }):undefined;
    const snapshot:FinanceFxSnapshot={base:base.value,date:String(fields.get('date')||'')||null,period:String(fields.get('period')||'').trim()||null,
      rates:quotes?{}:rates,note:String(fields.get('note')||''),source:'manual',...(quotes?{quotes}:{})};
    const body={revision,requestKey:crypto.randomUUID(),reason:String(fields.get('reason')||'').trim(),fxSettings:{currency:fields.get('currency'),snapshot}};
    const controls=[...form.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>('input,select,button')];
    controls.forEach(control=>{control.disabled=true;});
    message.textContent=saving?'Saving version rates…':'Calculating preview…';
    try {
      if(saving){savingRates=true;await api(versionPath,candidate,'PUT');dirty=false;onSaved();return;}
      const response=await api(versionPath+'/fx-preview',body);
      preview.innerHTML=(quotes&&response.equivalences.length?'<section data-fx-equivalences><h3>Equivalent currency pairs</h3>'+equations(response.equivalences)+'</section>':'')+
        '<div class="fin-table-scroll"><table><thead><tr><th>Metric</th><th>Saved</th><th>Preview</th></tr></thead><tbody>'+
        Object.keys(response.after).map(key=>'<tr><th scope="row">'+metricLabel(dictionary,key)+'</th><td>'+amountCell(response.before[key])+
          '</td><td>'+amountCell(response.after[key])+'</td></tr>').join('')+'</tbody></table></div>';
      candidate=response.missingFx.length?undefined:{...body,candidateSha256:response.candidateSha256};
      message.textContent=response.missingFx.length?'FX to collect · '+response.missingFx.join(' '):'Preview ready.';
    } catch(error){message.textContent=(error as Error).message;}
    finally{savingRates=false;controls.forEach(control=>{control.disabled=false;});save.disabled=!candidate;previewButton.disabled=false;}
  };
  return {dirty:()=>dirty,saving:()=>savingRates};
}
