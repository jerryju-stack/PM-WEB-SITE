import {commercialSaveWait,deliverFinanceSave,numberField,showInput} from '/finance-commercial-entry.js';
import type {AnnualCommand,CommercialGridCommand,CommercialRefresh,CommercialRequest,CommercialSave,Data,EntryDraft,Method,Preview,Scope} from '/finance-commercial-entry.js';
import {Decimal} from '/finance-decimal.js';
import {escapeHtml as html,financeUrl} from '/finance-view.js';
import type {FinanceReport,Workspace} from '/finance-view.js';
import type {FinanceApi} from '/finance-impact.js';
import {createFinancePreviewCoordinator} from '/finance-preview-state.js';
import {commercialSummary} from '/finance-business-view.js';
import type {CommercialYearCommand} from '../lib/finance-commercial-years.ts';
import type {CommercialDemandCommand,CommercialScopeCommand} from '../lib/finance-commercial-demand.ts';
import {openCommercialCell} from '/finance-commercial-cell.js';

type Projection=NonNullable<Workspace['commercial']>;
type Field='vehicles'|'configuration'|'units_per_vehicle'|'planned_volume'|Method|'future_annual_reduction'|'reference';
type Output='volume'|'unitPrice'|'revenue';
type Row=Scope&{inputs:Record<Field,string>;method:Method;currency:string;readOnly:boolean;sharedDemandKey:string};
type Cell={row:Scope;field:Field};
type StockedDemand=Data['demands'][number];
type DraftState={rows:Map<string,Row>;years:Set<string>;yearChanges:CommercialYearCommand[];
  catalog:CommercialScopeCommand[];demands:Map<string,CommercialDemandCommand>};
type Request=CommercialRequest<CommercialGridCommand>;
export type CommercialCellValues=Pick<Row,'inputs'|'method'|'currency'|'sharedDemandKey'>;
export type CommercialCellField=Field;
type Conflict={id:string;fields:(Field|'method'|'currency'|'sharedDemandKey')[];latest:Row;label:string};
type Link=(key:string,scope:Record<string,string|null>)=>string;
const drivers=['vehicles','configuration','units_per_vehicle'] as const;
const names={vehicles:'Vehicle demand',configuration:'Configuration rate',units_per_vehicle:'Units per vehicle',planned_volume:'Entered volume (pcs)',
  sales_price:'Original quote',annual_reduction:'Annual reduction',future_annual_reduction:'Annual reduction from next year',reference:'Source reference',
  sharedDemandKey:'Shared vehicle demand',volume:'Volume (pcs)',unitPrice:'Selling price',revenue:'Forecast sales'};
const percent=(field:Field)=>field==='configuration'||field==='annual_reduction'||field==='future_annual_reduction';
const key=(row:Scope)=>JSON.stringify([row.product,row.market,row.period]);
const normalizedLabel=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const cellId=(cell:Cell)=>'fin-cell-'+encodeURIComponent(JSON.stringify([key(cell.row),cell.field]));
const option=(value:string,label:string,selected:string)=>'<option value="'+html(value)+'"'+(selected===value?' selected':'')+'>'+html(label)+'</option>';
function format(value:string|null|undefined,places:number) {
  if(value==null)return '—';
  const [whole,fraction]=Decimal.from(value).text(places).split('.');
  const signed=whole.startsWith('-')?'-':'';
  return signed+new Intl.NumberFormat('en').format(BigInt(whole.replace('-','')))+(fraction?'.'+fraction:'');
}

export function mountCommercialGrid(panel:HTMLElement,summary:HTMLElement,initial:Data,initialProjection:Projection,version:FinanceReport,projectId:string,api:FinanceApi,
  filters:Scope,byMarket:boolean,editing:boolean,browseExpanded:Set<string>,refresh:CommercialRefresh,invalidateWorkspace:()=>void,quotes:Link,onClosed:(approved:boolean)=>void,
  onRender:(fresh?:Workspace)=>void) {
  const route='projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(version.details.id);
  const coordinator=createFinancePreviewCoordinator();
  let data=initial,projection=initialProjection,revision=version.details.revision;
  let latestWorkspace:Workspace|undefined;
  const cleanState=(years=new Set<string>()):DraftState=>({rows:new Map(),years,yearChanges:[],catalog:[],demands:new Map()});
  let state=cleanState(),history:DraftState[]=[];
  let approved:{result:Preview;request:Request;requestKey:string}|undefined;
  let renderedPreview:Preview|undefined;
  let saving=false,disposed=false,stale=false,reviewing=false,canRequestPreview=false,conflicts:Conflict[]=[];
  let closedDraft=false,pendingSave:CommercialSave|undefined;
  let yearConflict='';
  let setupConflict='';
  const setupConflicts=new Set<string>();
  let saveAttempt:AbortController|undefined;
  let nextCellAfterSave='';
  let cellDialog:ReturnType<typeof openCommercialCell>|undefined, timer:ReturnType<typeof setTimeout>|undefined;
  let setup=false,setupYear='',setupProduct='',setupMarket='',notice='',problem='';
  let lastCell='';
  const cells=new Map<string,Cell>();
  let renderedDemands=new Map<string,StockedDemand>();
  const edited=()=>editing&&!closedDraft;
  let expanded=editing?new Set(browseExpanded):browseExpanded;
  if(editing)expanded.add(filters.product||data.products[0]?.key||'');
  const products=()=>[...data.products,...state.catalog.filter(item=>item.dimension==='products')];
  const markets=()=>[...data.markets,...state.catalog.filter(item=>item.dimension==='markets').map(item=>({...item,product:null}))];
  const marketLabel=(market:string)=>markets().find(item=>item.key===market)?.label??market;
  const marketOptions=(product:string)=>markets().filter(m=>!m.product||m.product===product);
  const periodLabel=(period:string)=>horizon().find(item=>item.key===period)?.label??period;
  const productLabel=(product:string)=>products().find(item=>item.key===product)?.label??product;
  const productOptions=()=>products().filter(item=>!filters.product||item.key===filters.product);
  const demandList=()=>{
    const pending=[...state.demands.values()].map(item=>({key:item.key,market:item.marketKey,period:item.periodKey,
      vehicle:item.vehicle,reference:item.reference,vehicles:showInput(item.value)}));
    return [...new Map([...data.demands,...pending].map(item=>[item.key,item])).values()];
  };
  const scopeLabel=(row:Scope)=>[productLabel(row.product),marketLabel(row.market),periodLabel(row.period)].filter(Boolean).join(' · ');
  const position=(period:string)=>horizon().findIndex(item=>item.key===period);
  function blank(scope:Scope):Row {
    return {...scope,method:'sales_price',currency:data.currency,readOnly:false,sharedDemandKey:'',
      inputs:{vehicles:'',configuration:'',units_per_vehicle:'',planned_volume:'',sales_price:'',annual_reduction:'',future_annual_reduction:'',reference:''}};
  }
  function savedRows(current:Data) {
    const result=new Map<string,Row>();
    for(const entry of current.rows) {
      if(!entry.product||!entry.market)continue;
      const row=blank({product:entry.product,market:entry.market,period:entry.period});
      row.method=entry.values.annual_reduction?'annual_reduction':'sales_price';
      row.currency=entry.currency??current.currency;
      row.readOnly=entry.readOnly;
      row.sharedDemandKey=entry.sharedDemandKey;
      for(const field of [...drivers,'planned_volume','sales_price','annual_reduction','future_annual_reduction'] as const)row.inputs[field]=showInput(entry.values[field],percent(field));
      row.inputs.reference=entry.reference;
      result.set(key(row),row);
    }
    return result;
  }
  let saved=savedRows(data);
  const current=(scope:Scope)=>(closedDraft?undefined:state.rows.get(key(scope)))??saved.get(key(scope));
  const allRows=()=>new Map([...saved,...state.rows]);
  const fields=['method','currency','sharedDemandKey',...drivers,'planned_volume','sales_price','annual_reduction','future_annual_reduction','reference'] as const;
  const fieldValue=(row:Row,field:typeof fields[number])=>field==='method'||field==='currency'||field==='sharedDemandKey'?row[field]:row.inputs[field];
  const same=(a:Row,b:Row)=>fields.every(field=>fieldValue(a,field)===fieldValue(b,field));
  function checkpoint() {
    history.push(state);
    state={rows:new Map(state.rows),years:new Set(state.years),yearChanges:[...state.yearChanges],catalog:[...state.catalog],demands:new Map(state.demands)};
  }
  function put(row:Row) {
    const original=saved.get(key(row));
    if(original&&same(row,original))state.rows.delete(key(row));
    else state.rows.set(key(row),row);
  }
  function inherited(row:Scope,rows=state.rows) {
    const periods=horizon();
    for(let i=position(row.period)-1;i>=0;i--){
      const identity=key({...row,period:periods[i].key});
      const previous=rows.get(identity)??saved.get(identity);
      if(!previous)return null;
      if(previous.inputs.sales_price)return previous;
      if(!previous.inputs.annual_reduction)return null;
    }
    return null;
  }
  function horizon(){
    const periods=[...data.periods];
    if(closedDraft)return periods;
    for(const change of state.yearChanges){
      if(change.action==='append')periods.push(forecastPeriod(change.calendarYear));
      else if(periods.at(-1)?.key===change.periodKey)periods.pop();
    }
    return periods;
  }
  function forecastPeriod(year:number){
    return data.financialPeriods.find(p=>p.year===year||p.label===String(year))??{key:'operating-'+year,label:String(year),year};
  }
  const pendingPeriods=()=>horizon().filter(period=>!state.years.has(period.key)&&
    (!projection.periods.some(item=>item.key===period.key)||
      ![...saved.values()].some(row=>row.period===period.key&&viewMarket(row.product,row.market)&&(!filters.product||filters.product===row.product))));
  const extendedOverview=(model:Projection)=>edited()?null:model.extendedOverview;
  const periods=()=>horizon().filter(period=>
    !closedDraft&&(state.years.has(period.key)||setup&&setupYear===period.key)||
    (!filters.period||period.key===filters.period)&&(edited()||extendedOverview(projection)||projection.periods.some(item=>item.key===period.key)||filters.period===period.key));
  const viewMarket=(product:string,market:string)=>marketOptions(product).some(item=>item.key===market)&&(!filters.market||filters.market===market);
  function marketResult(model:Projection,row:Scope){
    const matches=(m:Projection['markets'][number])=>m.product===row.product&&m.market===row.market&&m.period===row.period;
    return model.markets.find(matches)??extendedOverview(model)?.markets.find(matches);
  }
  function result(model:Projection,row:Scope,field:Output) {
    if(row.market)return marketResult(model,row)?.[field];
    const year=model.products.find(item=>item.key===row.product)?.years.find(item=>item.period===row.period)
      ??extendedOverview(model)?.productYears.find(item=>item.product===row.product&&item.period===row.period);
    return year?.[field];
  }
  function sourceLink(row:Scope,quoteKey:string,text:string,linkId='') {
    return financeUrl(quotes(quoteKey,{product:row.product,market:row.market||null,period:row.period,
      salesView:quoteKey?'quotes':'inputs',part:null,rows:null}),text,linkId);
  }
  function button(cell:Cell,text:string,form:'volume'|'price'='volume',fromPeriod='') {
    const cellKey=cellId(cell)+(fromPeriod?'--'+encodeURIComponent(fromPeriod):'');
    cells.set(cellKey,cell);
    return '<button type="button" id="'+html(cellKey)+'" class="fin-grid-number" data-grid-cell data-grid-form="'+form+
      '" aria-haspopup="dialog" aria-label="'+html(scopeLabel(cell.row)+' · '+names[cell.field]+' · '+text)+'">'+html(text)+'</button>';
  }
  const previewModel=()=>renderedPreview?.commercial?.after??projection;

  function priceBasis(scope:Scope) {
    for(const period of horizon().slice(0,position(scope.period)).reverse()){
      const anchor={...scope,period:period.key},row=current(anchor);
      if(!row?.inputs.sales_price){
        if(row?.inputs.annual_reduction)return null;
        continue;
      }
      const rate=row.inputs.future_annual_reduction;
      return rate?{period:period.label,rate,scope:anchor}:null;
    }
    return null;
  }
  function outputCell(scope:Scope,field:Output) {
    const model=previewModel(),old=result(projection,scope,field),value=result(model,scope,field),places=field==='volume'?0:2;
    const changed=value!==old&&(value!=null||old!=null);
    const output=format(value,places);
    const row=scope.market?current(scope):undefined,canChange=!!scope.market&&edited()&&!row?.readOnly;
    let amount=html(output),details='';
    if(field==='volume'&&edited()&&!scope.market){
      const markets=marketOptions(scope.product);
      if(markets.length===1){
        const target={...scope,market:markets[0].key};
        if(!current(target)?.readOnly)amount=button({row:target,field:'planned_volume'},output==='—'?'Enter volume':output,'volume','product');
      }
    }
    if(field==='volume'&&scope.market){
      if(canChange)amount=button({row:scope,field:'planned_volume'},output==='—'?'Enter volume':output);
      const shared=renderedDemands.get(row?.sharedDemandKey??'');
      if(!row?.inputs.planned_volume&&row&&(canChange||drivers.every(field=>row.inputs[field]||field==='vehicles'&&shared)))details='<small class="fin-grid-equation">'+drivers.map(field=>{
        const linked=field==='vehicles'?shared:undefined;
        const number=linked?.vehicles??row.inputs[field],unit=field==='configuration'?'%':field==='vehicles'?' vehicles':' pcs/vehicle';
        const label=number?number+unit+(linked?' · '+linked.vehicle:''):'Enter '+names[field].toLowerCase();
        return canChange?button({row:scope,field},label):html(label);
      }).join(' <span aria-hidden="true">×</span> ')+'</small>';
    }
    if(field==='unitPrice'&&scope.market){
      const source=marketResult(projection,scope)?.quoteKey;
      const original=row?.inputs.sales_price;
      const quote=original?original+' '+row.currency:'';
      if(canChange){
        if(original) {
          const change=button({row:scope,field:'sales_price'},row.currency===model.currency?output:quote,'price');
          if(row.currency===model.currency)amount=change;else details='<small>Original quote '+change+'</small>';
        }else if(value==null)amount=button({row:scope,field:'sales_price'},'Enter quote','price');
        else{
          const basis=priceBasis(scope);
          details='<small>'+html(basis?'Annual reduction '+basis.rate+'% · Base '+basis.period:'Annual reduction')+'</small>';
          const original=basis?current(basis.scope)?.inputs.sales_price:null;
          if(basis&&original)details+='<small>'+button({row:basis.scope,field:'sales_price'},original+' '+current(basis.scope)!.currency,'price',scope.period)+'</small>';
          if(row?.inputs.annual_reduction)details+='<small>'+button({row:scope,field:'annual_reduction'},row.inputs.annual_reduction+'%','price')+'</small>';
          details+='<small><button type="button" class="fin-grid-drill" data-grid-override="'+html(key(scope))+'" id="'+html(cellId({row:scope,field:'sales_price'}))+'" aria-haspopup="dialog">Set independent quote</button></small>';
        }
      }
      if(source&&edited())details+='<small>'+sourceLink(scope,source,canChange||!quote?'View quote source':'Original quote '+quote,'commercial-quote-'+source)+'</small>';
      else if(!edited()&&quote)details+='<small>'+html('Original quote '+quote)+'</small>';
    }
    return '<div data-grid-output="'+html(JSON.stringify([scope,field]))+'" data-grid-value="'+html(value??'')+'"><span'+
      (changed?' class="fin-grid-result-change"':'')+'>'+amount+'</span>'+
      (changed?'<small class="fin-grid-before">'+html(old==null?'New forecast':'Was '+format(old,places))+'</small>':'')+details+'</div>';
  }
  function salesSubtotal(values:(string|null|undefined)[]) {
    const known=values.filter((value):value is string=>value!=null);
    if(!known.length)return '—';
    const total=known.reduce((amount,value)=>amount.add(Decimal.from(value)),Decimal.from(0));
    const full=format(total.text(2),2),thousand=Decimal.from(1000);
    const amount=total.abs().cmp(thousand)>=0?
      '<span title="'+html(full+' '+projection.currency)+'">'+format(total.div(thousand).text(2),2)+'K</span>':full;
    return amount+(known.length<values.length?'<small>Partial forecast</small>':'');
  }
  function matrixRows(product:string,market:string,years:Data['periods']) {
    const scope=(period:string)=>({product,market,period});
    const cellsFor=(render:(row:Scope)=>string)=>years.map(p=>'<td>'+render(scope(p.key))+'</td>').join('');
    const row=(label:string,render:(row:Scope)=>string)=>'<tr><th scope="row">'+html(label)+'</th>'+cellsFor(render)+'</tr>';
    const label=market?productLabel(product)+' · '+marketLabel(market):productLabel(product);
    const toggle=market||!marketOptions(product).length?'':' <button type="button" class="fin-grid-drill" data-grid-toggle="'+html(product)+'" aria-expanded="'+
      expanded.has(product)+'">'+(expanded.has(product)?'Hide markets':'Show markets')+'</button>';
    const priceRow=row(market?'Effective price':'Weighted price',r=>outputCell(r,'unitPrice'));
    const salesRow=()=>row(names.revenue,r=>outputCell(r,'revenue'));
    if(edited()){
      const header='<tr class="fin-grid-group"><th scope="rowgroup" colspan="'+(years.length+1)+'">'+html(label)+toggle+'</th></tr>';
      return '<tbody>'+header+row(names.volume,r=>outputCell(r,'volume'))+priceRow+salesRow()+'</tbody>';
    }
    const detail=!!market||expanded.has(product);
    const sales=salesSubtotal(years.map(p=>result(projection,scope(p.key),'revenue')));
    return '<tbody><tr class="fin-grid-volume"><th scope="row"><strong>'+html(label)+'</strong>'+toggle+'<small>'+names.volume+'</small></th>'+
      cellsFor(r=>outputCell(r,'volume'))+'<td class="fin-grid-sales" rowspan="'+(detail?3:2)+'">'+sales+'</td></tr>'+
      priceRow+(detail?salesRow():'')+'</tbody>';
  }
  function table() {
    const horizon=periods();
    if(!horizon.length)return '<p class="fin-muted">Add an operating year to start the forecast.</p>';
    const headings=horizon.map(p=>{
      const opened=state.yearChanges.some(change=>change.action==='append'&&forecastPeriod(change.calendarYear).key===p.key);
      const preparing=setup&&setupYear===p.key&&!projection.periods.some(period=>period.key===p.key);
      return '<th scope="col"'+(opened||preparing?' class="fin-grid-new-year"':'')+'>'+html(p.label)+
        (opened||preparing?'<small>'+(opened?'Unsaved year':'Ready for entry')+'</small>':'')+'</th>';
    }).join('');
    const groups=productOptions().flatMap(({key:product})=>{
      const marketOnly=byMarket||!!filters.market;
      const productRow=marketOnly?[]:[{product,market:'',inTotal:true}];
      if(!marketOnly&&!expanded.has(product))return productRow;
      const markets=marketOptions(product).filter(m=>(!filters.market||m.key===filters.market)&&
        (edited()||horizon.some(p=>marketResult(previewModel(),{product,market:m.key,period:p.key}))));
      return productRow.concat(markets.map(m=>({product,market:m.key,inTotal:marketOnly})));
    });
    const rows=groups.map(group=>matrixRows(group.product,group.market,horizon)).join('');
    if(edited())return '<table class="fin-grid-table"><thead><tr><th scope="col">Metric</th>'+headings+'</tr></thead>'+rows+'</table>';
    // Use one level of reported sales. Expanding a product only changes the visible breakdown.
    const included=groups.filter(group=>group.inTotal);
    const revenues=horizon.map(p=>included.map(group=>result(projection,{...group,period:p.key},'revenue')));
    const filtered=filters.product||filters.market||filters.period;
    const footer='<tfoot><tr><th scope="row">'+(filtered?'Selected sales':'Project sales')+'</th>'+
      revenues.map(values=>'<td>'+salesSubtotal(values)+'</td>').join('')+'<td class="fin-grid-sales">'+salesSubtotal(revenues.flat())+'</td></tr></tfoot>';
    return '<table class="fin-grid-table fin-grid-overview'+(extendedOverview(projection)?' fin-grid-long-horizon':'')+'"><thead><tr><th scope="col">Product / metric</th>'+headings+
      '<th scope="col" class="fin-grid-sales">Total sales ('+html(projection.currency)+')</th></tr></thead>'+rows+footer+'</table>';
  }
  function setupForm() {
    if(!setup)return '';
    const candidates=pendingPeriods();
    const shown=setupYear&&!candidates.some(item=>item.key===setupYear)?horizon():candidates.length?candidates:horizon();
    if(!shown.length)return '<p>No operating periods are configured in this version.</p>';
    if(!shown.some(item=>item.key===setupYear))setupYear=shown[0].key;
    const choices=products();
    if(!choices.some(item=>item.key===setupProduct))setupProduct=filters.product||choices[0]?.key||'';
    const markets=marketOptions(setupProduct);
    if(!markets.some(item=>item.key===setupMarket))setupMarket=markets[0]?.key??'';
    const scope={product:setupProduct,market:setupMarket,period:setupYear};
    const previous=horizon()[position(setupYear)-1];
    const canCopy=!!(setupMarket&&previous&&current({...scope,period:previous.key}));
    return '<div class="fin-grid-setup"><div class="fin-actions"><label>Year <select data-grid-year>'+
      shown.map(item=>option(item.key,item.label,setupYear)).join('')+'</select></label>'+
      '<label>Product <select data-grid-product>'+choices.map(item=>option(item.key,item.label,setupProduct)).join('')+'</select></label>'+
      '<label>Market <select data-grid-market>'+markets.map(item=>option(item.key,item.label,setupMarket)).join('')+'</select></label>'+
      '<button type="button" class="small-btn" data-grid-copy'+(canCopy&&!current(scope)?'':' disabled')+'>Copy '+html(previous?.label??'previous year')+'</button>'+
      '<button type="button" class="small-btn" data-grid-start'+(setupProduct&&setupMarket?'':' disabled')+'>'+(current(scope)?'Open forecast':'Enter from blank')+'</button>'+
      (data.canEditYears?'<button type="button" class="small-btn" data-grid-catalog aria-haspopup="dialog">Add product or market</button>':'')+
      (!setupProduct||!setupMarket?'<span class="fin-muted">'+(data.canEditYears?'Add the missing product or market to start.':'Ask a finance version editor to add the missing product or market.')+'</span>':'')+
      '<button type="button" class="small-btn" data-grid-dismiss>Close</button></div></div>';
  }
  function catalogDialog() {
    const modal=document.createElement('dialog');
    modal.className='fin-commercial-dialog';
    modal.setAttribute('aria-labelledby','fin-grid-catalog-title');
    modal.innerHTML='<form class="fin-commercial-body fin-commercial-form"><h2 id="fin-grid-catalog-title">Add product or market</h2>'+
      '<p class="fin-muted">Add either name or both. New markets can be selected for any product in this version.</p>'+
      '<label>New product name<input name="product" maxlength="120"></label>'+
      '<label>New market name<input name="market" maxlength="120"></label><p role="alert"></p>'+
      '<div class="fin-actions"><button type="button" class="small-btn">Cancel</button><button class="primary">Add to draft</button></div></form>';
    const form=modal.querySelector('form')!;
    form.onsubmit=event=>{
      event.preventDefault();
      const fields=new FormData(form),additions:CommercialScopeCommand[]=[];
      for(const [field,dimension,existing] of [['product','products',products()],['market','markets',markets()]] as const){
        const label=String(fields.get(field)).trim();
        if(!label)continue;
        if(existing.some(item=>normalizedLabel(item.label)===normalizedLabel(label))){
          form.querySelector('[role=alert]')!.textContent='A '+field+' with this name already exists. Select it from the list.';
          return;
        }
        additions.push({collection:'commercialScope',dimension,key:field+'-'+crypto.randomUUID(),label});
      }
      if(!additions.length){form.querySelector('[role=alert]')!.textContent='Enter a product or market name.';return;}
      checkpoint();state.catalog.push(...additions);
      for(const item of additions)if(item.dimension==='products')setupProduct=item.key;else setupMarket=item.key;
      modal.close();queue();
    };
    form.querySelector('button[type=button]')!.addEventListener('click',()=>modal.close());
    modal.onclose=()=>{modal.remove();panel.querySelector<HTMLElement>('[data-grid-catalog]')?.focus();};
    panel.append(modal);modal.showModal();
  }
  function conflictMarkup() {
    return conflicts.map((conflict,index)=>'<div class="fin-grid-conflict"><strong>'+html(conflict.label)+'</strong> · '+
      html(conflict.fields.map(field=>{
        const text=(row:Row)=>field==='currency'||field==='method'?row[field]:row.inputs[field]||'—';
        return (field in names?names[field]:field)+' ('+text(conflict.latest)+' → '+text(state.rows.get(conflict.id)!)+')';
      }).join(', '))+' <button class="small-btn" type="button" data-grid-resolve="'+index+'" data-choice="latest">Use latest</button> '+
      '<button class="small-btn" type="button" data-grid-resolve="'+index+'" data-choice="mine">Keep my edits</button></div>').join('');
  }
  function retainedInputs() {
    if(!closedDraft||!hasChanges())return '';
    const changes=[...state.rows.values()].flatMap(row=>{
      const previous=saved.get(key(row))??blank(row);
      return fields.filter(field=>fieldValue(row,field)!==fieldValue(previous,field)).map(field=>
        '<li>'+html(scopeLabel(row)+' · '+(field in names?names[field]:field)+' · '+(fieldValue(row,field)||'—'))+'</li>');
    });
    changes.push(...state.yearChanges.map(change=>'<li>'+html(change.action==='append'?'Add '+change.calendarYear:'Remove '+change.periodKey)+'</li>'));
    changes.push(...state.catalog.map(item=>'<li>'+html(item.label)+'</li>'),...[...state.demands.values()].map(item=>
      '<li>'+html(item.vehicle+' · '+showInput(item.value)+' vehicles · '+item.reference)+'</li>'));
    return '<details open><summary>Your unsaved inputs</summary><ul>'+changes.join('')+'</ul></details>';
  }
  // Keep the action buttons mounted while previews repaint, including between pointer-down and click.
  panel.innerHTML='<div data-grid-content></div><div class="fin-grid-footer"'+(editing?'':' hidden')+'><div data-grid-messages></div><div class="fin-actions">'+
    '<button type="button" class="small-btn" id="fin-grid-latest" data-grid-latest>Review latest revision</button>'+
    '<button type="button" class="small-btn" data-grid-undo>Undo</button>'+
    '<button type="button" class="primary" id="fin-grid-save" data-grid-save>Save draft</button>'+
    '<button type="button" class="small-btn" id="fin-grid-stop-save" data-grid-stop-save>Stop waiting</button></div></div>';
  const content=panel.querySelector<HTMLElement>('[data-grid-content]')!;
  const messages=panel.querySelector<HTMLElement>('[data-grid-messages]')!;
  const saveButton=panel.querySelector<HTMLButtonElement>('[data-grid-save]')!;
  const undoButton=panel.querySelector<HTMLButtonElement>('[data-grid-undo]')!;
  const latestButton=panel.querySelector<HTMLButtonElement>('[data-grid-latest]')!;
  const stopButton=panel.querySelector<HTMLButtonElement>('[data-grid-stop-save]')!;
  function render(focus?:string) {
    const left=panel.querySelector('.fin-annual-scroll')?.scrollLeft??0;
    cells.clear();
    renderedDemands=new Map(demandList().map(item=>[item.key,item]));
    renderSummary();
    content.innerHTML='<div class="fin-grid-head"><div><h2>Volume and selling price by year</h2><p class="fin-muted">Prices in '+html(projection.currency)+
       ' per piece.'+(edited()?' Select an underlined value to edit.':'')+'</p></div><div class="fin-actions"><span>'+
       horizon().length+' forecast years</span>'+(edited()&&data.canEditYears?yearButtons():'')+
        (edited()&&horizon().length?'<button type="button" class="small-btn" id="fin-grid-add" data-grid-add aria-expanded="'+setup+'">Add market forecast</button>':'')+
       '</div></div>'+setupForm()+'<div class="fin-table-scroll fin-annual-scroll" tabindex="0" role="region" aria-label="Annual volume and selling prices">'+table()+'</div>';
    messages.innerHTML='<p role="status">'+html(previewStatus(notice))+'</p><p role="alert">'+html(problem||yearConflict||setupConflict)+'</p>'+
      (yearConflict?'<button class="small-btn" type="button" data-grid-discard-years>Discard pending year changes</button>':'')+
      (setupConflict?'<button class="small-btn" type="button" data-grid-discard-setup>Use saved products, markets and shared demand</button>':'')+
      conflictMarkup()+retainedInputs();
    latestButton.hidden=!stale;latestButton.disabled=reviewing;
    stopButton.hidden=!saving;
    undoButton.disabled=!history.length||saving||reviewing||stale||closedDraft||!!pendingSave||!!conflicts.length;
    saveButton.disabled=!canSave();
    const scroll=panel.querySelector('.fin-annual-scroll');
    if(scroll)scroll.scrollLeft=left;
    panel.inert=reviewing;
    if(saving)for(const control of panel.querySelectorAll<HTMLButtonElement|HTMLSelectElement>('button:not([data-grid-stop-save],[data-grid-cell]), select'))control.disabled=true;
    if(pendingSave&&!saving)for(const control of content.querySelectorAll<HTMLButtonElement|HTMLSelectElement>('button,select'))control.disabled=true;
    if(latestWorkspace){onRender(latestWorkspace);latestWorkspace=undefined;}else onRender();
    document.getElementById(focus??'')?.focus({preventScroll:true});
  }
  function previewStatus(message:string) {
    const response=renderedPreview;
    const affected=response?.affectedYears.map(year=>year.label).join(', ');
    const delta=response?.commercialRevenue;
    const known=delta?.length&&delta.every(item=>item.delta!=null);
    const change=known?delta.reduce((sum,item)=>sum.add(Decimal.from(item.delta!)),Decimal.from(0)).text(2):null;
    const impact=response?.commercial&&state.demands.size?response.commercial.after.markets.flatMap(row=>{
      if(!row.product||!row.market)return [];
      const scope={product:row.product,market:row.market,period:row.period};
      if(!state.demands.has(current(scope)?.sharedDemandKey??''))return [];
      const prior=marketResult(response.commercial!.before,scope)?.volume;
      return prior===row.volume?[]:[productLabel(row.product)+' '+format(prior,0)+' → '+format(row.volume,0)+' pcs'];
    }):[];
    return message+(change!==null?' · Revenue change '+(Number(change)>0?'+':'')+format(change,2)+' '+(delta?.[0]?.unit??projection.currency):'')+
      (affected?' · '+affected:'')+(impact.length?' · Shared demand: '+impact.join(', '):'');
  }
  const hasChanges=()=>!!(state.rows.size+state.yearChanges.length+state.catalog.length+state.demands.size);
  function canSave() {
    return edited()&&!saving&&!reviewing&&(!!pendingSave||!stale&&!conflicts.length&&!yearConflict&&!setupConflict&&
      (!hasChanges()||(approved?!approved.result.saveBlocked:canRequestPreview)));
  }
  function renderSummary() {
    summary.innerHTML=commercialSummary(previewModel(),filters.product,filters.market,filters.period);
  }
  function invalidate() {
    clearTimeout(timer);coordinator.invalidate();approved=undefined;renderedPreview=undefined;canRequestPreview=false;
  }
  function request(rows=state.rows,demands=state.demands) {
    const changeSet:Request['changeSet']=[...state.yearChanges,...state.catalog,...demands.values()];
    const touched=new Set([...demands.values()].map(item=>item.periodKey));
    for(const row of rows.values()){
      if(row.readOnly)throw Error(scopeLabel(row)+' is read only.');
      const activeFields=[...drivers,'planned_volume',row.method,'future_annual_reduction'] as const;
      const values=Object.fromEntries(activeFields.filter(field=>row.inputs[field]).map(field=>
        [field,numberField(row.inputs[field],names[field],percent(field),field==='vehicles'||field==='planned_volume')]));
      if(!Object.keys(values).length)throw Error(scopeLabel(row)+' · Enter at least one forecast input.');
      const quote=row.method==='annual_reduction'?inherited(row,rows):row;
      if(!quote)throw Error(scopeLabel(row)+' · Annual reduction requires a previous effective quote.');
      changeSet.push({collection:'commercial',action:saved.has(key(row))?'update':'add',productKey:row.product,marketKey:row.market,
        periodKey:row.period,reference:row.inputs.reference,currency:quote.currency,values,forecastInput:true,
        ...(row.sharedDemandKey||saved.get(key(row))?.sharedDemandKey?{sharedDemandKey:row.sharedDemandKey||null}:{}),
        ...(saved.get(key(row))?.inputs.planned_volume&&!row.inputs.planned_volume?{useCalculatedVolume:true as const}:{})});
      touched.add(row.period);
    }
    const years=horizon().filter(p=>touched.has(p.key));
    const finalChange=state.yearChanges.at(-1);
    const fallback=finalChange?.action==='remove'?finalChange.periodKey:setupYear&&horizon().some(p=>p.key===setupYear)?setupYear:horizon().at(-1)?.key??data.originPeriod;
    const payload:Request={effectivePeriod:{from:years[0]?.key??fallback,to:years.at(-1)?.key??fallback},changeSet};
    return payload;
  }
  function verifyTargets(model:Projection,rows=state.rows) {
    for(const row of rows.values()){
      if(!row.inputs.planned_volume)continue;
      const market=marketResult(model,row);
      if(!market?.wholeVolume||market.volume!==row.inputs.planned_volume)
        throw Error(scopeLabel(row)+' · The calculated volume differs from the requested pieces. Review the assumptions or enter a new target.');
    }
  }
  function paint() {
    const active=document.activeElement;
    render(active instanceof HTMLElement&&panel.contains(active)?active.id:undefined);
  }
  async function previewDraft(payload:Request,signal?:AbortSignal) {
    const outcome=await coordinator.run({projectId,versionId:version.details.id,revision,requestKey:crypto.randomUUID()},token=>
      api(route+'/preview?view=panel',{...payload,revision:token.revision,requestKey:token.requestKey,clientSequence:token.clientSequence,
        reason:'Preview commercial forecast'},'POST',signal));
    if(disposed||outcome.status==='stale')return false;
    if(outcome.status==='failed')throw outcome.error;
    const result=outcome.result as Preview;
    if(!result.commercial)throw Error('The commercial preview is unavailable.');
    verifyTargets(result.commercial.after);
    renderedPreview=result;
    approved={request:payload,result,requestKey:crypto.randomUUID()};
    notice='Preview · Unsaved';
    if(result.saveBlocked)problem='Calculation checks blocked saving. '+result.errors.filter(issue=>issue.phase==='candidate'&&
      !result.errors.some(prior=>prior.phase==='before'&&prior.outputId===issue.outputId&&prior.code===issue.code))
      .slice(0,2).map(issue=>issue.message).join(' ');
    return true;
  }
  function revisionChanged() {
    invalidateWorkspace();invalidate();stale=true;notice='Draft revision changed.';
  }
  function readableDraft(fresh:Workspace) {
    const active=fresh.current??fresh.baseline;
    if(active?.details.id===version.details.id&&active.details.draftAccess==='shared'&&fresh.commercialEntry&&fresh.commercial)return true;
    if(active?.details.id===version.details.id&&fresh.commercial){
      projection=fresh.commercial;latestWorkspace=fresh;
      const browse=fresh.commercialBrowse??fresh.commercialEntry;
      if(browse){data=browse;saved=savedRows(browse);}
    }
    invalidateWorkspace();invalidate();stale=false;closedDraft=true;conflicts=[];
    expanded=browseExpanded;
    cellDialog?.close();
    const approved=active?.details.id===version.details.id&&active.details.status==='frozen';
    notice=approved?'This draft has been approved and is read-only.':'This draft is no longer editable.';
    onClosed(approved);
    problem=hasChanges()?'Your unsaved inputs are retained below for review.':'';
    return false;
  }
  async function checkForApproval(signal:AbortSignal) {
    try{
      const fresh=await refresh(undefined,signal);
      if(!disposed)readableDraft(fresh);
    }catch{/* Keep the existing conflict and allow another read. */}
  }
  function queue(focus?:string) {
    invalidate();problem='';
    if(stale||conflicts.length||yearConflict||setupConflict){notice='Review the latest revision before previewing your draft.';render(focus);return;}
    if(!hasChanges()){notice='Revision '+revision+' · Saved';render(focus);return;}
    let built:ReturnType<typeof request>;
    try{built=request();}
    catch(error){
      notice='Draft · Awaiting inputs';problem=(error as Error).message;render(focus);return;
    }
    canRequestPreview=true;
    notice='Calculating preview…';render(focus);
    timer=setTimeout(async()=>{
      try{
        if(!await previewDraft(built))return;
      }catch(error){
        problem=(error as Error).message;
        if((error as {status?:number}).status===409){
          revisionChanged();if(!disposed&&!saving)paint();
          await checkForApproval(AbortSignal.timeout(commercialSaveWait));
        }else notice='Draft · Preview unavailable';
      }
      if(!disposed&&!saving)paint();
    },160);
  }
  function begin(cell:Cell,kind:'volume'|'price',origin=cellId(cell)) {
    const scope=cell.row,row=current(scope)??blank(scope);
    if(!edited()||row.readOnly)return;
    cellDialog?.close();
    lastCell=origin;
    cellDialog=openCommercialCell(panel,{kind,field:cell.field,value:row,periods:horizon(),currencies:data.currencies,
      title:scopeLabel(scope),marketName:marketLabel(scope.market),marketLabel,productName:productLabel(scope.product),currency:projection.currency,
      base:previewModel(),scope,demands:demandList().filter(item=>item.market===scope.market&&item.period===scope.period),
      preview:async(value,demand,signal)=>{
        const rows=new Map(state.rows),demands=new Map(state.demands);
        const next={...row,...value};
        if(!same(row,next))rows.set(key(row),next);
        if(demand)demands.set(demand.key,demand);
        const payload=request(rows,demands);
        if(!payload.changeSet.length)return;
        const result=await api(route+'/preview?view=panel',{...payload,revision,requestKey:crypto.randomUUID(),reason:'Preview commercial cell'},'POST',signal) as Preview;
        return result.commercial?.after;
      },
      apply(value,demand){
        const next={...row,...value};
        if(!same(row,next)||demand){
          checkpoint();
          if(demand)state.demands.set(demand.key,demand);
          if(!same(row,next))put(next);
          expanded.add(scope.product);queue(origin);
        }
      },
      closed(){
        cellDialog=undefined;
        (document.getElementById(origin)??[...cells].filter(([,cell])=>key(cell.row)===key(scope))
          .map(([id])=>document.getElementById(id)).find(Boolean))?.focus({preventScroll:true});
      }
    });
  }
  function start(scope:Scope,copy:boolean) {
    if(!scope.product||!scope.market)return;
    const prior=horizon()[position(scope.period)-1];
    const seed=copy&&prior?current({...scope,period:prior.key}):undefined;
    if(!projection.periods.some(period=>period.key===scope.period)||filters.period&&filters.period!==scope.period){
      checkpoint();state.years.add(scope.period);
    }
    expanded.add(scope.product);setup=false;render();
    if(seed&&!current(scope)){
      checkpoint();put({...seed,...scope,sharedDemandKey:'',inputs:{...seed.inputs,reference:'',future_annual_reduction:''}});queue();
    }
    begin({row:scope,field:'vehicles'},'volume');
  }
  async function save() {
    if(!canSave())return;
    if(!pendingSave&&!hasChanges()){notice='Draft is up to date · Revision '+revision+' · Continue editing.';render('fin-grid-save');return;}
    const attempt=new AbortController();
    const deadline=setTimeout(()=>attempt.abort('timeout'),commercialSaveWait);
    saveAttempt=attempt;saving=true;nextCellAfterSave='';problem='';
    notice=pendingSave?'Checking previous save…':'Saving draft…';
    let confirmed=false;
    try{
      render('fin-grid-stop-save');
      if(!pendingSave){
        if(!approved){
          clearTimeout(timer);coordinator.invalidate();
          if(!await previewDraft(request(),attempt.signal))return;
        }
        if(!approved||approved.result.saveBlocked)return;
        pendingSave={body:{...approved.request,revision,requestKey:approved.requestKey,reason:'Save commercial forecast',
          candidateSha256:approved.result.candidateSha256,previewCalculationVersion:approved.result.calculationVersion}};
      }
      invalidateWorkspace();
      const outcome=await deliverFinanceSave(route,version.details.id,api,refresh,pendingSave,attempt.signal);
      if(disposed)return;
      if(outcome.status==='rejected'){
        pendingSave=undefined;
        if(outcome.error.status===409){
          revisionChanged();problem=outcome.error.message;
          await checkForApproval(attempt.signal);
        }else{
          notice='Draft · Save rejected';problem=outcome.error.message;
        }
        return;
      }
      if(outcome.status==='changed'){
        pendingSave=undefined;
        if(readableDraft(outcome.workspace))revisionChanged();
        return;
      }
      const fresh=outcome.workspace,active=fresh.current??fresh.baseline;
      if(active?.details.id!==outcome.receipt.id||active.details.revision<outcome.receipt.revision||!fresh.commercial)
        throw Error('The latest projection is unavailable for the confirmed save.');
      revision=active.details.revision;projection=fresh.commercial;latestWorkspace=fresh;
      if(fresh.commercialEntry){data=fresh.commercialEntry;saved=savedRows(data);}
      else saved=allRows();
      const visible=new Set([...state.years].filter(period=>!!filters.period&&period!==filters.period));
      state=cleanState(visible);history=[];invalidate();
      pendingSave=undefined;
      confirmed=readableDraft(fresh);
      if(confirmed)notice='Saved · Revision '+outcome.receipt.revision+
        (revision===outcome.receipt.revision?' · Select another value to edit.':' · Showing latest revision '+revision+'.');
    }catch(error){
      if(pendingSave?.receipt){
        notice='Saved · Revision '+pendingSave.receipt.revision+' · Latest values unavailable';
        problem='Select Save draft to refresh the table and resume editing.';
      }else if(attempt.signal.aborted){
        notice=attempt.signal.reason==='timeout'?'Draft · Save response timed out':'Draft · Stopped waiting for save';
        problem='Your changes are still in the table. Select Save draft to check the result before retrying.';
      }else{
        problem=(error as Error).message;
        if(pendingSave?.sent){
          notice='Draft · Save response lost';
          problem='Your changes are still in the table. Select Save draft to check the result before retrying.';
        }else if((error as {status?:number}).status===409){
          revisionChanged();await checkForApproval(attempt.signal);
        }else notice='Draft · Save could not complete';
      }
    }finally{
      if(pendingSave&&!pendingSave.sent)pendingSave=undefined;
      clearTimeout(deadline);saveAttempt=undefined;saving=false;
      if(!disposed){
        render(stale?'fin-grid-latest':pendingSave||attempt.signal.aborted?'fin-grid-save':lastCell);
        const next=confirmed&&cells.get(nextCellAfterSave);
        if(next)begin(next,next.field==='sales_price'||next.field==='annual_reduction'?'price':'volume');
        if(!stale&&!panel.contains(document.activeElement))saveButton.focus({preventScroll:true});
      }
    }
  }
  function fromCommand(command:AnnualCommand) {
    const row=blank({product:command.productKey,market:command.marketKey,period:command.periodKey});
    row.method=command.values.annual_reduction?'annual_reduction':'sales_price';
    if(row.method==='sales_price')row.currency=command.currency;
    row.inputs.reference=command.reference;
    for(const field of [...drivers,'planned_volume',row.method,'future_annual_reduction'] as const)row.inputs[field]=showInput(command.values[field],percent(field));
    return row;
  }
  const draft:EntryDraft={
    revision:()=>revision,
    data:()=>({...data,products:products(),markets:markets(),demands:demandList(),periods:horizon(),rows:[...allRows().values()].map(row=>({
      product:row.product,market:row.market,period:row.period,reference:row.inputs.reference,
      currency:row.method==='sales_price'?row.currency:null,readOnly:row.readOnly,sharedDemandKey:row.sharedDemandKey,
      values:Object.fromEntries(([...drivers,'planned_volume',row.method,'future_annual_reduction'] as const).filter(field=>row.inputs[field]).map(field=>
        [field,numberField(row.inputs[field],names[field],percent(field),field==='vehicles')]))
    }))}),
    apply(commands,focus,batch){
      if(!edited()||saving||reviewing||stale||pendingSave||conflicts.length)throw Error('Finish reviewing the current draft before adding changes.');
      const rows=commands.map(fromCommand);
      if(rows.some(row=>current(row)?.readOnly))throw Error('A forecast in this selection is read only.');
      if(rows.some(row=>current(row)?.sharedDemandKey))throw Error('Edit linked forecasts in the Forecast volume cell to retain shared demand.');
      if(batch&&rows.some(row=>state.rows.has(key(row))&&!same(state.rows.get(key(row))!,row))&&
        !confirm('Replace overlapping unsaved values with the pasted rows?'))throw Error('Your edits and pasted rows are retained.');
      checkpoint();
      for(const row of rows){
        const previous=current(row);
        if(previous&&row.method==='sales_price'&&previous.method==='sales_price')row.inputs.future_annual_reduction=previous.inputs.future_annual_reduction;
        if(previous&&drivers.every(field=>previous.inputs[field]===row.inputs[field]))row.inputs.planned_volume=previous.inputs.planned_volume;
        put(row);expanded.add(row.product);
        if(!projection.periods.some(period=>period.key===row.period)||filters.period&&filters.period!==row.period)state.years.add(row.period);
      }
      queue(focus);
    }
  };
  function take(row:Row,source:Row,fields:Conflict['fields']) {
    for(const field of fields){
      if(field==='method')row.method=source.method;
      else if(field==='currency')row.currency=source.currency;
      else if(field==='sharedDemandKey')row.sharedDemandKey=source.sharedDemandKey;
      else row.inputs[field]=source.inputs[field];
    }
  }
  async function reload() {
    reviewing=true;render();
    try{
      const fresh=await refresh(undefined,AbortSignal.timeout(commercialSaveWait)),active=fresh.current??fresh.baseline;
      if(disposed||!readableDraft(fresh))return;
      const original=saved,priorData=data;
      data=fresh.commercialEntry!;projection=fresh.commercial!;revision=active!.details.revision;saved=savedRows(data);latestWorkspace=fresh;
      setupConflict='';
      setupConflicts.clear();
      for(const item of state.catalog){
        if(data[item.dimension].some(saved=>saved.key===item.key||normalizedLabel(saved.label)===normalizedLabel(item.label))){
          setupConflicts.add(item.key);
          setupConflict='Another edit changed the draft product or market list. Review the saved names before creating another.';
        }
      }
      for(const item of state.demands.values()){
        const before=priorData.demands.find(row=>row.key===item.key),latest=data.demands.find(row=>row.key===item.key);
        const duplicate=data.demands.some(row=>row.key!==item.key&&row.market===item.marketKey&&row.period===item.periodKey&&
          normalizedLabel(row.vehicle)===normalizedLabel(item.vehicle));
        if(duplicate||JSON.stringify(before)!==JSON.stringify(latest)){
          setupConflicts.add(item.key);
          setupConflict='Another edit changed the shared vehicle demand. Open the saved source and review it before reapplying your edit.';
        }
      }
      state.yearChanges=state.yearChanges.filter(change=>change.action==='append'?
        !data.periods.some(period=>period.key===forecastPeriod(change.calendarYear).key):
        data.periods.some(period=>period.key===change.periodKey));
      const last=data.periods.at(-1);
      yearConflict=state.yearChanges.some(change=>change.action==='remove')?
        'The forecast changed. Discard the pending removal and confirm its latest project totals.':
        state.yearChanges[0]?.action==='append'&&typeof last?.year==='number'&&last.year+1!==state.yearChanges[0].calendarYear?
          'The latest revision changed the operating horizon. Review your proposed year.' :'';
      if(!yearConflict){
        const remaining=new Set(horizon().map(period=>period.key));
        if([...state.rows.values()].some(row=>!remaining.has(row.period))||[...state.demands.values()].some(row=>!remaining.has(row.periodKey)))
          yearConflict='The latest revision removed a year that contains your unsaved forecast. Review the operating horizon.';
      }
      conflicts=[];
      for(const [identity,local] of state.rows){
        const old=original.get(identity)??blank(local);
        const latest=saved.get(identity)??blank(local);
        const combined:Row={...latest,inputs:{...latest.inputs}};
        const overlapping:Conflict['fields']=[];
        const price=['method','currency','sales_price','annual_reduction','future_annual_reduction'] as const;
        const volume=['sharedDemandKey','planned_volume',...drivers] as const;
        const basis=(row:Row)=>row.inputs.planned_volume?'direct':row.sharedDemandKey?'shared':'calculated';
        const differentVolumeBases=basis(local)!==basis(latest)&&
          volume.some(field=>fieldValue(local,field)!==fieldValue(old,field))&&
          volume.some(field=>fieldValue(latest,field)!==fieldValue(old,field));
        const differentPricingMethods=local.method!==latest.method&&
          price.some(field=>fieldValue(local,field)!==fieldValue(old,field))&&
          price.some(field=>fieldValue(latest,field)!==fieldValue(old,field));
        for(const field of fields){
          if(differentPricingMethods&&price.some(member=>member===field))continue;
          if(differentVolumeBases&&volume.some(member=>member===field))continue;
          if(fieldValue(local,field)===fieldValue(old,field))continue;
          if(fieldValue(latest,field)!==fieldValue(old,field)&&fieldValue(local,field)!==fieldValue(latest,field))overlapping.push(field);
          take(combined,local,[field]);
        }
        if(differentPricingMethods){overlapping.push(...price);take(combined,local,[...price]);}
        if(differentVolumeBases){overlapping.push(...volume);take(combined,local,[...volume]);}
        put(combined);
        if(overlapping.length&&state.rows.has(identity))conflicts.push({id:identity,fields:overlapping,latest,label:scopeLabel(local)});
      }
      history=[];stale=false;queue();
    }catch(error){problem=(error as Error).message;}
    finally{reviewing=false;if(!disposed)render();}
  }
  function nextCalendarYear(){
    const last=horizon().at(-1);
    const year=Number(last?.year??last?.label);
    return Number.isInteger(year)&&year>=1900?year+1:null;
  }
  function yearButtons(){
    const last=horizon().at(-1),next=nextCalendarYear();
    const removing=state.yearChanges.some(change=>change.action==='remove');
    return '<button type="button" class="small-btn" id="fin-grid-append" data-grid-append aria-haspopup="dialog"'+
      (removing?' disabled title="Save or undo the pending removal first."':'')+'>+ Add '+(next??'starting year')+'</button>'+
      (last?'<button type="button" class="small-btn" id="fin-grid-delete" data-grid-delete aria-haspopup="dialog"'+
        (state.rows.size&&!renderedPreview?' disabled title="Waiting for the project forecast preview."':'')+'>Delete '+html(last.label)+'</button>':'');
  }
  function yearDialog(removing:boolean) {
    const years=horizon(),last=years.at(-1),next=nextCalendarYear();
    if(removing&&!last)return;
    const modal=document.createElement('dialog');
    const rows=[...allRows().values()].filter(row=>row.period===last?.key);
    const impact=previewModel().yearImpact.find(row=>row.key===last?.key);
    const prior=years.at(-2)?.label;
    modal.className='fin-commercial-dialog';modal.setAttribute('aria-labelledby','fin-commercial-year-title');
    modal.innerHTML='<form class="fin-commercial-body fin-commercial-form"><h2 id="fin-commercial-year-title">'+
      (removing?'Delete sales forecast for '+html(last!.label)+'?':next?'Add sales forecast for '+next+'?':'Set the starting forecast year')+'</h2>'+
      (removing?'<p>Entire project · '+data.products.length+' products · '+rows.length+' market forecasts</p>'+
        '<p>Forecast volume: '+(impact?.volume==null?'Pending':format(impact.volume,0)+' pcs')+
        ' · Forecast sales to remove: '+(impact?.revenue==null?'Pending':format(impact.revenue,2)+' '+html(projection.currency))+'</p>'+
        '<p>'+ (impact?.volume==='0'?'This year already has zero volume.':'All products and markets for this year will have zero volume and sales.')+
        ' '+(prior?'The sales forecast will end in '+html(prior)+'.':'This removes the last sales forecast year.')+' You can undo before saving.</p>':
        next?'<p>Add the next year for all products and markets.</p>':
        '<label>Starting year<input name="year" type="number" min="1900" max="9999" step="1" required></label>')+
      '<div class="fin-actions"><button type="button" class="small-btn" data-cancel-year>Cancel</button><button class="primary">'+
      (removing?'Confirm delete '+html(last!.label):'Add to draft')+'</button></div></form>';
    panel.append(modal);modal.showModal();
    modal.querySelector<HTMLButtonElement>('[data-cancel-year]')!.onclick=()=>modal.close();
    modal.onclose=()=>{
      modal.remove();
      document.getElementById(removing?'fin-grid-delete':'fin-grid-append')?.focus({preventScroll:true});
    };
    modal.querySelector('form')!.onsubmit=event=>{
      event.preventDefault();
      if(removing&&last){
        checkpoint();
        if(state.yearChanges.at(-1)?.action==='append')state.yearChanges.pop();
        else state.yearChanges.push({collection:'commercialYear',action:'remove',periodKey:last.key});
        state.years.delete(last.key);
        for(const row of rows)state.rows.delete(key(row));
        for(const [key,row] of state.demands)if(row.periodKey===last.key)state.demands.delete(key);
      }else{
        const year=next??Number(modal.querySelector<HTMLInputElement>('[name=year]')!.value);
        checkpoint();state.yearChanges.push({collection:'commercialYear',action:'append',calendarYear:year});
        state.years.add(forecastPeriod(year).key);
        for(const product of productOptions())if(marketOptions(product.key).length>1)expanded.add(product.key);
      }
      modal.close();queue();
      if(!removing)panel.querySelector('.fin-grid-new-year')?.scrollIntoView({inline:'nearest',block:'nearest'});
    };
  }
  panel.addEventListener('click',event=>{
    const control=(event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if(!control||control.closest('dialog'))return;
    const actions=control.dataset;
    if(saving){
      if('gridStopSave' in actions)saveAttempt?.abort('user');
      else if('gridCell' in actions){
        nextCellAfterSave=control.id;
        messages.querySelector('[role=status]')!.textContent='Saving draft… · The selected input will open when saved.';
      }
      return;
    }
    if(actions.gridToggle) {
      if(expanded.has(actions.gridToggle))expanded.delete(actions.gridToggle);else expanded.add(actions.gridToggle);
      render();[...panel.querySelectorAll<HTMLElement>('[data-grid-toggle]')].find(item=>item.dataset.gridToggle===actions.gridToggle)?.focus();
      return;
    }
    if(!edited()||pendingSave&&!('gridSave' in actions)||
       (stale||conflicts.length||setupConflict)&&!control.matches('[data-grid-latest],[data-grid-resolve],[data-grid-discard-years],[data-grid-discard-setup]'))return;
    if('gridDiscardYears' in actions){
      state.yearChanges=[];yearConflict='';
      const retained=new Set(data.periods.map(period=>period.key));
      for(const [id,row] of state.rows)if(!retained.has(row.period))state.rows.delete(id);
       for(const [id,row] of state.demands)if(!retained.has(row.periodKey))state.demands.delete(id);
      queue();return;
    }
     if('gridDiscardSetup' in actions){
       const catalog=new Set(state.catalog.filter(item=>setupConflicts.has(item.key)).map(item=>item.key));
       const discardedDemands=new Set([...state.demands.values()].filter(item=>setupConflicts.has(item.key)||catalog.has(item.marketKey)).map(item=>item.key));
       const unsavedDemands=new Set([...discardedDemands].filter(id=>!data.demands.some(row=>row.key===id)));
       const discard=(row:Row)=>catalog.has(row.product)||catalog.has(row.market)||unsavedDemands.has(row.sharedDemandKey);
       for(const [id,row] of state.rows)if(discard(row))state.rows.delete(id);
       conflicts=conflicts.filter(item=>state.rows.has(item.id));
       state.catalog=state.catalog.filter(item=>!catalog.has(item.key));
       for(const id of discardedDemands)state.demands.delete(id);
       setupConflict='';setupConflicts.clear();queue();return;
     }
    if('gridSave' in actions){void save();return;}
    if('gridCell' in actions){
      const cell=cells.get(control.id);
      if(cell)begin(cell,actions.gridForm==='price'?'price':'volume',control.id);
    }else if(actions.gridOverride){
      const [product,market,period]=JSON.parse(actions.gridOverride);
      begin({row:{product,market,period},field:'sales_price'},'price',control.id);
     }else if('gridAdd' in actions){
       setup=!setup;setupYear=filters.period;setupMarket=filters.market;
       setupProduct=filters.product||markets().find(item=>item.key===filters.market)?.product||'';
       render();panel.querySelector<HTMLElement>('[data-grid-year]')?.focus();
     }
     else if('gridCatalog' in actions&&data.canEditYears)catalogDialog();
    else if('gridAppend' in actions||'gridDelete' in actions)yearDialog('gridDelete' in actions);
    else if('gridDismiss' in actions){setup=false;render('fin-grid-add');}
    else if('gridCopy' in actions||'gridStart' in actions)start({product:setupProduct,market:setupMarket,period:setupYear},'gridCopy' in actions);
    else if('gridUndo' in actions&&history.length){state=history.pop()!;queue();}
    else if('gridLatest' in actions)void reload();
    else if(actions.gridResolve!==undefined){
      const [conflict]=conflicts.splice(Number(actions.gridResolve),1);
      const row=state.rows.get(conflict.id)!;
      if(actions.choice==='latest') {
        const next={...row,inputs:{...row.inputs}};
        take(next,conflict.latest,conflict.fields);
        put(next);
      }
      queue();
    }
  });
  panel.addEventListener('change',event=>{
    const select=event.target;
    if(!(select instanceof HTMLSelectElement)||select.closest('dialog'))return;
    const attribute=['data-grid-year','data-grid-product','data-grid-market'].find(name=>select.hasAttribute(name));
    if(!attribute)return;
    if(attribute==='data-grid-year')setupYear=select.value;
    if(attribute==='data-grid-product')setupProduct=select.value;
    if(attribute==='data-grid-market')setupMarket=select.value;
    render();panel.querySelector<HTMLElement>('['+attribute+']')?.focus();
  });
  notice='Revision '+revision+' · Saved';render();
  return {draft,dirty:()=>hasChanges()||!!cellDialog?.dirty(),saving:()=>saving,
    scope(next:Scope){
      if(filters.market!==next.market)byMarket=false;
      Object.assign(filters,next);if(next.product)expanded.add(next.product);render();
    },
    dispose(){disposed=true;cellDialog?.close();saveAttempt?.abort('disposed');invalidate();},
     commit:()=>edited()&&!saving&&!reviewing&&!stale&&!pendingSave&&!conflicts.length&&!setupConflict};

}
