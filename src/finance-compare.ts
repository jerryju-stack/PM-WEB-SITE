import {amountCell,cashChart,escapeHtml as html,help,metricLabel} from '/finance-view.js';
import type {Dictionary,FinanceAmount,Workspace} from '/finance-view.js';
import {displayCurrencySelect,fxBasisText} from '/finance-fx.js';

type Comparison=NonNullable<Workspace['comparisonReport']>;
type FxComparison=NonNullable<Workspace['fxComparison']>;
type ComparisonData=NonNullable<Comparison['data']>;
type Bridge=NonNullable<ComparisonData['profit']>;
type Change=Comparison['changes'][number];
type Locator=NonNullable<Change['before']>;
type ModuleComparison=NonNullable<Workspace['moduleComparison']>;
const panel=(title:string,body:string)=>'<section class="fin-panel"><div class="fin-panel-head"><h2>'+title+'</h2></div>'+body+'</section>';
const table=(headers:string[],rows:string)=>
  '<div class="fin-table-scroll"><table class="fin-comparison-table"><thead><tr>'+headers.map(header=>'<th scope="col">'+header+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
const row=(name:string,cells:string[],className='')=>'<tr'+(className?' class="'+className+'"':'')+'><th scope="row">'+name+'</th>'+
  cells.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>';
const amounts=(metric:{before:FinanceAmount|null;after:FinanceAmount|null;delta:FinanceAmount})=>
  [amountCell(metric.before),amountCell(metric.after),amountCell(metric.delta,true)];
const selector=(label:string,key:string,rows:{key:string;label:string}[],selected:string|null,placeholder?:string)=>
  '<label>'+label+'<select id="fin-compare-'+key+'" data-filter-key="'+key+'">'+
  (placeholder?'<option value="">'+html(placeholder)+'</option>':'')+rows.map(item=>
    '<option value="'+html(item.key)+'"'+(selected===item.key?' selected':'')+'>'+html(item.label)+'</option>').join('')+'</select></label>';

export function comparisonFilters(workspace:Workspace,params:URLSearchParams){
  const comparison=workspace.comparisonReport,versions=workspace.versions.map(version=>({key:version.id,label:version.name+
    (version.status==='draft'?(version.id===workspace.currentVersionId?' · Current draft':' · Draft'):' · Frozen')}));
  const pick=(key:string,id:string|undefined)=>{
    const value=params.get(key)??id??null;
    return selector(key==='from'?'Before version':'After version',key,versions,value,value&&!versions.some(row=>row.key===value)?'Select an available version':undefined);
  };
  if(!versions.length)return '';
  return '<div class="fin-filters">'+pick('from',comparison?.before.id)+pick('to',comparison?.after.id)+
    (comparison?selector('Through period','cutoff',comparison.periods,comparison.cutoff)+
      selector('Product','compareProduct',comparison.products,comparison.product,'All products')+
      displayCurrencySelect(workspace)+selector('FX comparison mode','fxMode',[
        {key:'own',label:'Each version’s rates'},{key:'a',label:'Use version A rates'},{key:'b',label:'Use version B rates'}
      ],workspace.fxComparison?.mode??'own'):'')+'</div>';
}

export function comparisonReturn(base:string,params:URLSearchParams) {
  const q=new URLSearchParams();
  for(const key of ['from','to','cutoff','compareProduct','baseline','version','period','product','market','compareExample','displayCurrency','fxMode']){
    const value=params.get(key);if(value)q.set(key,value);
  }
  return base+'/compare'+(q.size?'?'+q:'');
}

export const comparisonLink=(href:string,label:string,id:string,returnFocus?:string)=>'<a class="fin-link" data-finance-nav data-finance-comparison'+
  (returnFocus?' data-finance-return-focus="'+html(returnFocus)+'"':'')+' id="'+html(id)+'" href="'+html(href)+'">'+html(label)+'</a>';

export function comparisonTraceUrl(base:string,params:URLSearchParams,location:Locator,side:'before'|'after',revision:number,returnTo:string){
  const next=new URLSearchParams(params);
  next.set('traceSide',side);
  next.set('traceKind',location.kind);next.set('traceKey',location.key);next.set('traceRevision',String(revision));
  if(location.period)next.set('tracePeriod',location.period);else next.delete('tracePeriod');
  if(returnTo.split('?')[0]===base+'/compare')next.set('compareReturn','1');
  next.set('returnTo',returnTo);
  const row=location.row&&/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(location.row)?'/'+location.row:'';
  return base+'/'+location.route+row+'?'+next;
}

const changeLabels={added:'Added',modified:'Modified',removed:'Removed'};
const impactLabel=(change:Change)=>change.scope==='evidence'?'Evidence only':change.scope==='capacity'?'Capacity only':'Business or ledger input';
const fieldLabel=(key:string)=>key.replace(/^record\./,'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[._]/g,' ')
  .replace(/^./,letter=>letter.toUpperCase());
function comparisonFields(change:Change){
  const visible=(value:string|null,side:Locator|null,key:string)=>value===null?'—':key==='value'&&side?.unit?value+' '+side.unit:value;
  return '<ul class="fin-case-fields">'+change.fields.map(field=>'<li><span class="fin-state">'+html(fieldLabel(field.key))+'</span>'+html(
    visible(field.before,change.before,field.key)+' → '+visible(field.after,change.after,field.key)+
    (field.percentagePoints===null?'':' ('+field.percentagePoints+' pp)'))+'</li>').join('')+'</ul>';
}

export function mountModuleComparison(surface:HTMLElement,comparison:ModuleComparison|null,base:string,
  module:string,params:URLSearchParams,source:string){
  for(const prior of surface.querySelectorAll('[data-finance-case-change]'))prior.remove();
  if(!comparison)return;
  const {before,after,changes,sales}=comparison;
  const returnTo=window.location.pathname+window.location.search;
  const label=(items:{key:string;label:string}[],key:string)=>items.find(item=>item.key===key)?.label??key;
  const scope=(product:string[],market:string|null,period:string[],line:string|null)=>[
    product.map(key=>label(comparison.products,key)).join(', '),market&&label(comparison.markets,market),
    line&&label(comparison.lines,line),period.map(key=>label(comparison.periods,key)).join(', ')
  ].filter(Boolean).join(' · ')||'Version scope';
  const targets=new Map<string,HTMLElement>(),salesCells=new Map<string,HTMLElement>(),periodCells=new Map<string,HTMLElement>();
  for(const cell of surface.querySelectorAll<HTMLElement>('[data-case-records]')){
    for(const key of JSON.parse(cell.dataset.caseRecords!) as string[])if(!targets.has(key))targets.set(key,cell);
  }
  for(const anchor of surface.querySelectorAll<HTMLAnchorElement>('tbody a[data-finance-nav]')){
    if(module==='commercial'&&anchor.closest('#fin-commercial-ledger'))continue;
    const path=base+'/'+module,cell=anchor.closest<HTMLElement>('td,th');
    if(!cell)continue;
    if(anchor.pathname.startsWith(path+'/')){
      const key=decodeURIComponent(anchor.pathname.slice(path.length+1));
      if(!targets.has(key))targets.set(key,cell);
    }
    if(anchor.pathname!==path)continue;
    const address=new URL(anchor.href).searchParams,period=address.get('period');
    const metric=module==='factory-costs'?address.get('factoryCost'):module==='operations'?'labor':
      module==='returns'&&address.get('returnDetail')==='period'?'cash':null;
    const key=JSON.stringify([metric,address.get('product')??'',period]);
    if(metric&&period&&!periodCells.has(key))periodCells.set(key,cell);
  }
  for(const cell of surface.querySelectorAll<HTMLElement>('[data-case-sales-cell],[data-grid-output]')){
    if(cell.dataset.caseSalesCell){salesCells.set(cell.dataset.caseSalesCell,cell);continue;}
    const [location,field]=JSON.parse(cell.dataset.gridOutput!) as [{product:string;market:string;period:string},string];
    salesCells.set(JSON.stringify([location.product,location.market,location.period,field]),cell.closest('td')??cell);
  }
  const salesCell=(product:string,market:string,period:string,field:string)=>salesCells.get(JSON.stringify([product,market,period,field]));
  type CellChanges={direct:string[];markets:string[];salesSummary?:{label:string;values:string}};
  const inCell=new Map<HTMLElement,CellChanges>(),elsewhere:string[]=[];
  const cellChanges=(cell:HTMLElement)=>{
    let changes=inCell.get(cell);
    if(!changes){changes={direct:[],markets:[]};inCell.set(cell,changes);}
    return changes;
  };
  const place=(target:HTMLElement|undefined,body:string,marketDetail=false)=>{
    if(!target){elsewhere.push(body);return;}
    const contents=cellChanges(target);
    (marketDetail?contents.markets:contents.direct).push(body);
  };
  changes.forEach((change,index)=>{
    const location=change.after??change.before!;
    const key=location.row??location.key;
    if(source&&source!==key&&source!==location.key)return;
    const sourceLink=(side:'before'|'after')=>{
      const record=change[side];
      return record?comparisonLink(comparisonTraceUrl(base,params,record,side,(side==='before'?before:after).revision,returnTo),
        (side==='before'?'Before source':'After source')+(record.reference?' · '+record.reference:''),'fin-case-'+module+'-'+index+'-'+side):'';
    };
    const describe=(side:Locator)=>scope(side.products,side.market,side.periods,side.line);
    const descript=describe(location),originalScope=change.before&&describe(change.before);
    const movement=originalScope&&originalScope!==descript?originalScope+' → '+descript:descript;
    const field=/price|sales_price|annual_reduction|unit_sales/.test(location.metric)?'unitPrice':'volume';
    const exact=targets.get(key)??(module==='commercial'&&location.product&&location.period?
      salesCell(location.product,location.market??'',location.period,field):undefined);
    const productCell=module==='commercial'&&location.product&&location.market&&location.period?
      salesCell(location.product,'',location.period,field):undefined;
    const metric=module==='factory-costs'?location.metric.replace(/^p08\./,''):module==='operations'?'labor':
      module==='returns'&&/cash_flow|cash_adjustment/.test(location.metric)?'cash':null;
    const periodCell=metric&&location.period?(periodCells.get(JSON.stringify([metric,location.product??'',location.period]))??
      periodCells.get(JSON.stringify([metric,'',location.period]))):undefined;
    const heading=changeLabels[change.status]+' · '+location.label;
    place(exact??productCell??periodCell,'<details data-case-status="'+change.status+'" data-case-record="'+html(location.key)+'"><summary>'+html(heading)+'</summary>'+
      '<small class="fin-state">'+html(movement+' · '+impactLabel(change))+'</small>'+comparisonFields(change)+
      '<div class="fin-case-source-links">'+sourceLink('before')+sourceLink('after')+'</div></details>',!exact&&!!productCell);
  });
  if(!source&&sales)for(const value of sales.values){
    const [product,market,period]=JSON.parse(value.key) as [string,string,string];
    const exact=salesCell(product,market,period,value.field),productCell=market?salesCell(product,'',period,value.field):undefined;
    const target=exact??productCell;
    if(!target&&salesCells.size&&!market&&params.get('salesView')==='markets')continue;
    const text=(number:string|null,currency:string)=>number===null?'—':
      number.replace(/^-?\d+/,whole=>whole.replace(/\B(?=(\d{3})+(?!\d))/g,','))+(value.field==='unitPrice'?' '+currency+'/piece':' pcs');
    const status=value.before===null?'Added':value.after===null?'Removed':'Modified';
    const caption=scope([product],market,[period],null)+' · '+(value.field==='volume'?'Volume':market?'Effective price':'Weighted price');
    const prior=text(value.before,sales.beforeCurrency),next=text(value.after,sales.afterCurrency);
    const label='<small class="fin-state" data-case-sales-value title="'+html(caption)+'">'+
      html((!exact?caption+' · ':'')+status+' · '+prior+' → '+next)+'</small>';
    if(exact){
      cellChanges(exact).salesSummary={label,values:'<small class="fin-state">'+html(before.name+' · '+prior)+'<br>'+html(after.name+' · '+next)+'</small>'};
    }else place(target,label,!!productCell);
  }
  for(const [cell,{direct,markets,salesSummary:summary}] of inCell){
    const marketDetails=markets.length?'<details><summary>Market changes</summary>'+markets.join('')+'</details>':'';
    const body=summary?'<details><summary>'+summary.label+'</summary>'+summary.values+direct.join('')+markets.join('')+'</details>':direct.join('')+marketDetails;
    cell.insertAdjacentHTML('beforeend','<div class="fin-case-cell" data-finance-case-change>'+body+'</div>');
  }
  if(!elsewhere.length)return;
  const nativeTable=source?null:surface.querySelector<HTMLTableElement>('section.fin-panel table');
  if(nativeTable){
    const columns=nativeTable.tHead?.rows[0]?.cells.length??1;
    nativeTable.insertAdjacentHTML('beforeend','<tbody data-finance-case-change class="fin-case-other" aria-label="Other changed records in this scope">'+
      '<tr><th colspan="'+columns+'" scope="rowgroup">Other changed records in this scope</th></tr>'+
      elsewhere.map(body=>'<tr><td colspan="'+columns+'">'+body+'</td></tr>').join('')+'</tbody>');
  }else{
    const panel=surface.querySelector('section.fin-panel')??surface;
    panel.insertAdjacentHTML('beforeend','<div class="fin-case-other" data-finance-case-change>'+elsewhere.join('')+'</div>');
  }
}

function usesLegacyBridge(comparison:Comparison,fx:FxComparison|null){
  return !fx||fx.mode==='own'&&fx.currency===comparison.currency&&comparison.before.currency===comparison.after.currency;
}

export function comparisonPage(comparison:Comparison|null,base:string,params:URLSearchParams,dictionary:Dictionary,fx:FxComparison|null){
  if(!comparison)return panel('Select two versions','<p class="fin-muted">Choose an available Before and After version for this project.</p>');
  const {before,after,cutoff,periods,products}=comparison;
  const withBridge=usesLegacyBridge(comparison,fx),data=fx?fx.data:comparison.data;
  const currency=fx?.currency??comparison.currency;
  const periodLabel=(key:string)=>periods.find(period=>period.key===key)?.label??key;
  const productLabel=(key:string)=>products.find(product=>product.key===key)?.label??key;
  const versionName=(version:typeof before)=>html(version.name)+' <small class="fin-state">'+
    (version.status==='frozen'?'Frozen':'Draft')+' · Revision '+version.revision+' · As of '+html(version.asOf)+' · '+html(version.currency)+'</small>';
  const scope='<div class="fin-compare-versions"><div><span>Before</span><strong>'+versionName(before)+'</strong></div>'+
    '<div><span>After</span><strong>'+versionName(after)+'</strong></div></div>'+
    '<p class="fin-muted">Changes are After minus Before.'+(cutoff?' Cash valuation and operating results cover Year 0 through '+html(periodLabel(cutoff))+'.':'')+
    (data?' Reporting currency '+html(currency)+'.':'')+'</p>';
  const fxTable=(metrics:FxComparison['metrics'])=>table(['Metric','Original change','Constant-rate business change','FX impact'],
    Object.entries(metrics).map(([key,item])=>row(metricLabel(dictionary,key),[amountCell(item.original,true),
      amountCell(item.business,true),amountCell(item.fxImpact,true)])).join(''));
  const fxSection=fx?panel('Business change and FX impact',
    '<p>A · '+html(fxBasisText(fx.beforeBasis))+'<br>B · '+html(fxBasisText(fx.afterBasis))+'</p>'+
    '<p class="fin-muted">Constant-rate basis · version '+fx.basis.toUpperCase()+' · '+html(fxBasisText(fx.basis==='a'?fx.beforeBasis:fx.afterBasis))+
    ' · '+html(fx.currency)+'. FX impact equals the original change less the constant-rate business change.</p>'+
    (fx.reason?'<p role="status">'+html(fx.reason)+'</p>':'')+
    (Object.keys(fx.metrics).length?fxTable(fx.metrics):'')+
    (Object.keys(fx.budget).length?'<details><summary>Budget FX differences</summary>'+fxTable(fx.budget)+'</details>':'')+
    (fx.periodic.length?'<details><summary>Period FX differences</summary>'+fx.periodic.map(item=>'<h3>'+html(periodLabel(item.period))+'</h3>'+fxTable(item.metrics)).join('')+'</details>':'')+
    '<button type="button" class="small-btn" id="fin-export-comparison">Export comparison</button>'):'';
  const sourceLink=(location:Locator,side:'before'|'after',id:string)=>{
    const version=side==='before'?before:after;
    return comparisonLink(comparisonTraceUrl(base,params,location,side,version.revision,comparisonReturn(base,params)),
      (side==='before'?'Before':'After')+' · '+location.label+(location.reference?' · '+location.reference:''),id);
  };
  const changeRows=comparison.changes.map((change,i)=>{
    const location=change.after??change.before!;
    return row('<details><summary>'+html(changeLabels[change.status]+' · '+location.label)+'</summary>'+comparisonFields(change)+'</details>',
      [html([location.product?productLabel(location.product):null,location.market,location.line,
        location.period?periodLabel(location.period):'Version scope'].filter(Boolean).join(' · ')),impactLabel(change),
        change.before?sourceLink(change.before,'before','change-before-'+i):'—',
        change.after?sourceLink(change.after,'after','change-after-'+i):'—']);
  }).join('');
  const sources=panel('Changed version records','<p class="fin-muted">Records include saved assumptions and evidence across the selected versions. The bridges use the valuation period shown above.</p>'+
    (changeRows?table(['Record','Source scope','Impact scope','Before source','After source'],changeRows):
      '<p class="fin-muted">There are no changed records in this selection.</p>'));
  if(!data)return panel('Comparison scope',scope+'<p role="status">'+html(fx?.reason??comparison.reason??'Comparable values are unavailable.')+'</p>')+fxSection+sources;
  const measureHeaders=['Metric','Before','After','Change'];
  const metrics=panel('Version totals',scope+table(measureHeaders,Object.entries(data.metrics)
    .map(([key,metric])=>row(metricLabel(dictionary,key),amounts(metric))).join('')));
  const running=(bridge:Bridge)=>{
    let step=Number(bridge.metric.before?.value??0);
    const start=step,values=bridge.byDriver.map(driver=>{const from=step;step+=Number(driver.value.value);return [from,step];});
    const low=Math.min(0,start,...values.flat()),high=Math.max(0,start,...values.flat());
    return values.map(([a,z])=>({left:100*(Math.min(a,z)-low)/(high-low||1),width:100*Math.abs(z-a)/(high-low||1)}));
  };
  const bridgePanel=(kind:'profit'|'npv',title:string,bridge:Bridge|null)=>{
    if(!bridge)return panel(title,'<p class="fin-muted">A comparable total is unavailable for this scope. See the statuses in Version totals and the period table.</p>');
    const bars=running(bridge);
    const rows=bridge.byDriver.map((driver,i)=>{
      const details=driver.details.map((detail,j)=>{
        const prefix='bridge-'+kind+'-'+driver.key+'-'+j;
        const refs=(items:Locator[],side:'before'|'after')=>items
          .map((location,k)=>sourceLink(location,side,prefix+'-'+side+'-'+k)).join('');
        return row(html(productLabel(detail.product))+' · '+html(periodLabel(detail.period)),
          [amountCell(detail.value,true),'<div class="fin-compare-source-links">'+refs(detail.before,'before')+refs(detail.after,'after')+'</div>']);
      }).join('');
      return row('<details><summary>'+html(driver.label)+'</summary>'+help(dictionary,driver.key)+
        '<ul class="fin-product-delta">'+driver.products.map(item=>'<li>'+html(productLabel(item.key))+' '+amountCell(item.value,true)+'</li>').join('')+'</ul>'+
        table(['Product and period','Contribution','Sources'],details)+'</details>',
        ['<div class="fin-waterfall-track" aria-hidden="true"><span class="'+(Number(driver.value.value)<0?'is-negative':'')+'" style="--left:'+
          bars[i].left+'%;--width:'+bars[i].width+'%"></span></div>',amountCell(driver.value,true)]);
    }).join('');
    const roundoff=Number(bridge.roundoff.value)?row('Display rounding '+help(dictionary,'display_rounding'),['',amountCell(bridge.roundoff,true)]):'';
    return panel(title,table(['Driver','Bridge position','Amount'],row('Before',['',amountCell(bridge.metric.before)])+
      (rows||row('No movement',['',html(currency)]))+roundoff+row('Total change',['',amountCell(bridge.metric.delta,true)],'fin-compare-total')+
      row('After',['',amountCell(bridge.metric.after)]))+
      '<p class="fin-muted" role="status">'+(bridge.reconciled?'Driver contributions reconcile to the version change.':'Driver contributions do not reconcile.')+
      (bridge.unexplained?' An unexplained residual is listed above.':'')+'</p>'+
      (bridge.products.length?'<details class="fin-product-totals"><summary>Net contribution by product</summary>'+
        table(['Product','Net contribution'],bridge.products.map(item=>row(html(productLabel(item.key)),[amountCell(item.value,true)])).join(''))+'</details>':''));
  };

  const chart=panel('Cumulative Cash Flow','<div class="fin-chart fin-compare-cash"><div class="fin-chart-legend">'+
    '<span class="fin-series-0">Before · '+html(before.name)+'</span><span class="fin-series-1">After · '+html(after.name)+'</span><span>'+
    html(currency)+'</span></div><canvas role="img"></canvas></div>');
  const periodRows=data.periodic.map(item=>row(html(periodLabel(item.period)),[
    ...amounts(item.metrics.reported_profit),...amounts(item.metrics.cash_flow),...amounts(item.metrics.cumulative_cash),...amounts(item.metrics.present_value)
  ])).join('');
  const headers=['Period',...[['Profit','reported_profit'],['Cash','cash_flow'],['Cumulative cash','cumulative_cash'],['Present value','present_value']]
    .flatMap(([label,key])=>[label+' before '+help(dictionary,key),label+' after','Δ '+label])];
  const budget=panel('Budget execution · project ledger','<p class="fin-muted">Budget figures use each selected version’s recorded execution cutoff and project scope.</p>'+
    table(measureHeaders,Object.entries(data.budget).map(([key,metric])=>row(metricLabel(dictionary,key),amounts(metric))).join('')));
  return metrics+fxSection+(withBridge?
    '<p class="fin-muted">The operating and NPV bridges explain the original valuation using each version’s rates. Volume or hours use the Before rate, rate changes use the Before quantity, and the joint effect follows. Cash timing pairs offsetting movements on the same source. NPV values cash changes at the Before discount rate, then applies the After discount rate to After cash.</p>'+
    bridgePanel('profit',(data.profitKey==='cqa.mpbitri'?'CQA MPBITRI':'Operating Profit')+' Bridge',comparison.data?.profit??null)+
    bridgePanel('npv','NPV Bridge',comparison.data?.npv??null):'')+chart+panel('Period values',table(headers,periodRows))+sources+budget;
}

export function mountComparisonChart(root:HTMLElement,comparison:Comparison|null,fx:FxComparison|null){
  const chart=root.querySelector<HTMLElement>('.fin-compare-cash');
  if(!comparison||!chart)return ()=>{};
  const data=fx?fx.data:comparison.data,currency=fx?.currency??comparison.currency;
  if(!data)return ()=>{};
  const values=(side:'before'|'after')=>data.periodic.map(item=>{
    const value=item.metrics.cumulative_cash[side]?.value;
    return value==null?null:Number(value);
  });
  const clean=cashChart(chart,[{name:comparison.before.name,values:values('before')},{name:comparison.after.name,values:values('after')}],
    data.periodic.map(row=>comparison.periods.find(period=>period.key===row.period)?.label??row.period),currency);
  chart.querySelector('canvas')?.setAttribute('aria-label','Cumulative cash flow, '+currency+'. Exact values are in Period values.');
  return clean;
}

export function comparisonSource(workspace:Workspace,requested:boolean){
  if(!requested)return '';
  const source=workspace.sourceTrace;
  if(!source)return panel('Comparison source','<p role="status">The exact source record is unavailable in this revision.</p>');
  const {record,link}=source,version=workspace.sourceTraceVersion;
  const info=[['Version',version?.name],['Revision',version?.revision],['Record key',record.rowKey],['Source key',record.sourceKey],
    ['Source reference',record.reference],['External reference',record.externalReference],['Period',record.period],['Product',record.product],
    ['Market',record.market],['Line',link.line],['Stored value',record.value],
    ['Source system',record.system],['Owner',record.owner],['Observation',record.observation],['Original formula',record.formula]];
  return panel('Comparison source',
    (workspace.sourceRevisionChanged?'<p role="status">This version has changed since the comparison. The source below is from the revision shown here.</p>':'')+
    '<h3>'+html(link.label)+'</h3><dl class="fin-compare-record">'+info.filter(([,value])=>value!=null).map(([label,value])=>
      '<div><dt>'+label+'</dt><dd>'+html(value)+'</dd></div>').join('')+'</dl>'+
    (record.fields?'<details open><summary>Source fields</summary><pre tabindex="0">'+html(JSON.stringify(record.fields,null,2))+'</pre></details>':''));
}
