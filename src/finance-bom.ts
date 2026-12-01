import {assemblyEditor,assemblyCommand,mountAssemblyTree,type AssemblyCommand} from '/finance-assembly-editor.js';
import {commercialSaveWait,deliverFinanceSave,numberField} from '/finance-commercial-entry.js';
import type {CommercialRefresh,CommercialRequest,FinanceSave,Preview} from '/finance-commercial-entry.js';
import {candidateValue,inputDecimal} from '/finance-impact.js';
import type {FinanceApi} from '/finance-impact.js';
import {createFinancePreviewCoordinator} from '/finance-preview-state.js';
import {Decimal,ZERO,sum} from '/finance-decimal.js';
import {escapeHtml as html,financeUrl} from '/finance-view.js';
import type {FinanceReport,Workspace} from '/finance-view.js';
import type {FixedDecimal} from '../lib/finance-contracts.ts';

type Data=NonNullable<Workspace['bom']>;
type Line=Data['lines'][number];
type Field=NonNullable<Line['price']>;
type Scope={product:string;market:string;period:string};
type Link=(key:string,filters?:Record<string,string|null>)=>string;
type FieldName='quantity'|'price'|'adjustment'|'tooling';
type Update={collection:'inputs'|'bomQuote';key:string;periodKey:string;value:FixedDecimal;currency?:string};
type Add={collection:'business';recordType:'bom';productKey:string;marketKey:string|null;periodKey:string;reference:string;partNumber:string;
  partName:string;supplier:string;partUnit:string;currency:string;assetKey?:string;toolingCurrency?:string;values:Record<string,FixedDecimal>};
type FirstTooling={collection:'bomTooling';key:string;periodKey:string;value:FixedDecimal};
type UsageAdd={collection:'bomUsage';selection:string;productKey:string;marketKey:string|null;periodKey:string;position:string;quantity:FixedDecimal;adjustment:FixedDecimal};
type Reselect={collection:'bomSelect';key:string;quote:string;periodKey:string};
type Supply={collection:'bomSupply';key:string;value:FixedDecimal;currency:string;basis:string;reference:string;periodKey:string};
type Migration={collection:'bomMigrate';review:{fingerprint:string;decisions:Record<string,never>}};
type Command=AssemblyCommand|Update|Add|FirstTooling|UsageAdd|Reselect|Supply|Migration;
const editable=(line:Line,key:FieldName)=>key==='price'?line.sharedQuote??line.price:line[key];
const labels={quantity:'Usage per product',price:'Original unit price',adjustment:'Landed adjustment per part',tooling:'Supplier tooling cost'};
const stableText=(value:string)=>value.trim().normalize('NFKC').toLowerCase();
const clean=(value:string)=>stableText(value).replace(/[\s\p{Dash_Punctuation}]/gu,'');
const needsQuote=(line:Line)=>line.cost===null||!line.price;
const num=(value:string|null,places=0)=>{
  if(value===null)return '—';
  const [whole,fraction]=Decimal.from(value).text(places).split('.');
  return (whole==='-0'?whole:BigInt(whole).toLocaleString('en'))+(fraction===undefined?'':'.'+fraction);
};
const displayMoney=(value:string|null,currency:string,scale:number)=>value===null?'—':
  (value.startsWith('-')?'−':'')+(currency==='CNY'?'¥':'')+num(value.replace(/^-/u,''),scale)+(currency==='CNY'?'':' '+currency);
const percentage=(value:string|null)=>value===null?'—':value+'%';
const valueText=(field:Field|null)=>field?inputDecimal(field.value):'';
const option=(value:string,label:string,current:string)=>'<option value="'+html(value)+'"'+(value===current?' selected':'')+'>'+html(label)+'</option>';
const button=(label:string,id:string,classes='small-btn',disabled=false)=>'<button class="'+classes+'" id="'+id+'" type="button"'+
  (disabled?' disabled':'')+'>'+html(label)+'</button>';
function table(label:string,headers:string[],rows:string,classes=''){
  return '<div class="fin-table-scroll '+classes+'" tabindex="0" role="region" aria-label="'+html(label)+'"><table><thead><tr>'+
    headers.map(header=>'<th scope="col">'+header+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
}
const td=(value:unknown)=>'<td>'+html(value)+'</td>';
const metrics=(view:Data)=>{
  const {metrics:m,currency,scale}=view,money=(value:string|null)=>displayMoney(value,currency,scale);
  return [
    {key:'piece',label:'Weighted direct material cost',value:money(m.piece),detail:m.materialIssues.join(' · ')||'Per finished piece · weighted by forecast volume'},
    {key:'tooling',label:'Supplier tooling investment',value:money(m.tooling),
      detail:m.toolingIssues.length?'Recorded subtotal '+money(m.knownTooling)+' · '+m.toolingIssues.join(' · '):m.toolingAssets+' assets with spend · shared assets counted once'},
    {key:'ratio',label:'Direct BOM cost / forecast sales',value:percentage(m.ratio),
      detail:m.ratio===null?(m.materialIssues.join(' · ')||'Forecast sales are zero or unavailable'):'Total direct material spend ÷ forecast sales'},
    {key:'delta',label:'Material spend vs approved baseline',value:money(m.delta),detail:m.deltaIssue??'Both BOMs use current volumes and FX'}
  ];
};
const signed=(value:string)=>value.replace(/^-/, '−');

export function bomOverview(view:Data) {
  const money=(value:string|null)=>displayMoney(value,view.currency,view.scale);
  const row=(name:string,pieces:string|null,material:string|null,sales:string|null,known:string|null)=>
    '<tr><th scope="row">'+html(name)+'</th>'+td(num(pieces,0))+
    '<td>'+html(money(material))+(material===null?'<small class="fin-state">Recorded subtotal '+html(money(known))+'</small>':'')+'</td>'+td(money(sales))+'</tr>';
  const {metrics:m}=view;
  return '<section class="fin-panel fin-bom-overview"><h2>Project cost overview</h2><p class="fin-muted">All products · all markets · all forecast periods · '+
    html(view.currency)+'</p><div class="fin-metrics fin-overview-metrics fin-bom-metrics" aria-label="Project BOM cost summary" aria-live="polite">'+
    metrics(view).map(card=>'<section class="fin-metric" data-bom-metric="'+card.key+'"><div class="fin-metric-label">'+html(card.label)+
      '</div><strong class="fin-value">'+html(card.value)+'</strong><small class="fin-value-unit">'+html(card.detail)+'</small></section>').join('')+
    '</div><details id="fin-bom-basis"><summary>Calculation basis</summary>'+
    table('Project BOM calculation basis',['Scope','Forecast finished pieces','Direct material spend','Forecast sales'],
      view.products.map(item=>row(item.label,item.pieces,item.direct,item.sales,item.known)).join('')+
      row('Project total',m.pieces,m.direct,m.sales,m.knownDirect))+
    '<p class="fin-muted">Line cost = usage × (original unit price × Case FX + landed adjustment per part). One-time tooling is counted by asset. '+
    'The approved BOM is revalued using the current Case’s production mix, periods and FX for the spend comparison.</p></details></section>';
}

export function mountBom(root:HTMLElement,editing:boolean,workspace:Workspace,version:FinanceReport,projectId:string,
  api:FinanceApi,refresh:CommercialRefresh,scope:Scope,sourceLink:Link,toolingLink:Link,legacy:string,invalidateWorkspace:()=>void){
  let data=workspace.bom!,revision=version.details.revision,canEdit=workspace.canAdd,draftOpen=editing&&canEdit,sorted=true;
  let detailId='',disposed=false,loading=false,saving=false,stale=false,notice='',problem='',search='',unpriced=false,adding=false;
  let preview:Preview|undefined,review=false,approved:CommercialRequest<Command>|undefined,pending:FinanceSave<Command>|undefined;
  const coordinator=createFinancePreviewCoordinator(),drafts=new Map<string,{text:string;currency:string|null}>(),added:Add[]=[];
  const newTooling=new Map<string,{key:string;periodKey:string;text:string}>();
  const elements=new Map<string,Field>();
  const params=new URLSearchParams(location.search);
  let byMaterial=params.get('groupBy')==='material',migration=false;
  const usages:UsageAdd[]=[],assemblies:AssemblyCommand[]=[];
  let positionFocus:string|null=params.get('bomPosition'),pathPage=0,reviewPage=0,materialFocus='';
  const selections=new Map<string,Reselect>();
  const childQuotes=new Map<string,Update>();
  const supplied=new Map<string,Supply>();
  search=params.get('part')??'';
  const indexFields=()=>{elements.clear();for(const line of data.lines)for(const key of Object.keys(labels) as FieldName[]){
    const field=editable(line,key);if(field)elements.set(field.key,field);
  }};
  indexFields();
  const defaultPeriod=()=>data.periods.find(period=>data.lines.some(line=>line.period===period.key))?.key??data.periods[0]?.key??'';
  let product=scope.product||data.products[0]?.key||'',market=scope.market,period=scope.period||defaultPeriod();
  const focusLine=params.get('bomLine');
  if(focusLine)detailId=data.lines.find(line=>line.quantity?.key===focusLine)?.id??'';
  const view=root.querySelector<HTMLElement>('#fin-bom-view')!,cards=root.querySelector<HTMLElement>('#fin-bom-cards')!;
  const route='projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(version.details.id);
  const nameProduct=(key:string)=>data.products.find(item=>item.key===key)?.label??key;
  const nameMarket=(key:string|null)=>key?data.markets.find(item=>item.key===key)?.label??key:'Shared markets';
  const namePeriod=(key:string)=>data.periods.find(item=>item.key===key)?.label??key;
  const money=(value:string|null)=>displayMoney(value,data.currency,data.scale);
  const currencies=Object.keys(workspace.currencies);
  const current=(field:Field|null)=>{
    if(!field)return null;
    const selected=selections.get(field.key),quote=selected&&data.quoteHistory.find(h=>h.selection===field.key)?.revisions.find(q=>q.key===selected.quote);
    return drafts.get(field.key)??(quote?{text:inputDecimal(quote.amount),currency:quote.currency}:{text:valueText(field),currency:field.currency});
  };
  const editValue=(value:string)=>{
    const normalized=candidateValue(value.trim());
    if(!normalized||normalized.scale>12)throw Error('Enter a number with up to 12 decimal places.');
    return normalized;
  };
  function toolingValue(text:string,currency:string){
    const value=numberField(text,labels.tooling),scale=workspace.currencies[currency];
    if(value.scale>scale)throw Error('Tooling amount exceeds the precision for '+currency+'.');
    return {coefficient:(BigInt(value.coefficient)*10n**BigInt(scale-value.scale)).toString(),scale};
  }
  const moneyOrDash=(field:Field|null)=>field?displayMoney(valueText(field),field.currency??data.currency,
    workspace.currencies[field.currency??data.currency]):'—';
  const changes=()=>drafts.size+added.length+newTooling.size+usages.length+selections.size+supplied.size+assemblies.length+childQuotes.size+Number(migration);
  function clearChanges(){drafts.clear();added.length=0;newTooling.clear();usages.length=0;assemblies.length=0;childQuotes.clear();selections.clear();supplied.clear();migration=false;}
  function invalidate(){
    coordinator.invalidate();loading=false;preview=undefined;approved=undefined;review=false;problem='';notice='';
  }
  const lock=()=>saving||!!pending||stale;
  function locate(line:Line){
    if(!lock()&&(review||loading))invalidate();
    byMaterial=false;product=line.product;market=line.market??'';period=line.period;search='';unpriced=false;detailId=line.id;render();
    view.querySelector<HTMLElement>('[data-bom-line="'+CSS.escape(line.id)+'"]')?.focus();
  }
  function trackedScope(){
    const url=new URL(location.href);
    url.searchParams.set('bomView','overview');
    if(byMaterial)url.searchParams.set('groupBy','material');else url.searchParams.delete('groupBy');
    for(const [key,value] of Object.entries({product,market,period,part:search,bomPosition:positionFocus??'',bomLine:data.lines.find(line=>line.id===detailId)?.quantity?.key??''}))
      if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
    history.replaceState(history.state,'',url);
  }
  const textNumber=(value:string)=>num(value,Math.min(12,(value.split('.')[1]??'').length));
  function input(line:Line,key:FieldName){
    const field=editable(line,key),value=current(field);
    const entry=key==='tooling'?line.toolingEntry:null;
    if(!draftOpen||(!field&&!entry)||field?.readOnly||review){
      if(key==='tooling')return html(moneyOrDash(field));
      return html(value?.text?(key==='price'?num(value.text,Math.max(workspace.currencies[value.currency!],(value.text.split('.')[1]??'').length)):textNumber(value.text))+
        (value.currency?' '+value.currency:key==='quantity'?' '+line.unit:''):'—');
    }
    const attr=entry?'data-bom-entry="'+html(entry)+'" placeholder="0 or amount"':'data-bom-value="'+html(field!.key)+'"';
    const text=entry?newTooling.get(entry)?.text:value?.text,currency=entry?data.currency:value?.currency;
    return '<input class="fin-bom-number" type="text" inputmode="decimal" autocomplete="off" maxlength="38" '+attr+
      ' data-bom-field="'+key+'" aria-label="'+html(line.part+' '+(key==='price'&&line.sharedQuote?'Shared purchase quote':labels[key]))+'" value="'+html(text??'')+'"'+(lock()?' disabled':'')+'>'+
      (currency?'<small class="fin-state">'+html(currency)+'</small>':'');
  }
  function lineCost(line:Line){
    if(data.expansion)return line.cost;
    if(![line.quantity,editable(line,'price'),line.adjustment].some(field=>field&&(drafts.has(field.key)||selections.has(field.key))))return line.cost;
    const q=current(line.quantity),p=current(editable(line,'price')),a=current(line.adjustment);
    if(!q||!p?.currency||!a)return null;
    const rate=data.rates[line.period]?.[p.currency];
    if(!rate)return null;
    try{
      const count=Decimal.from(editValue(q.text)),price=Decimal.from(editValue(p.text)),add=Decimal.from(editValue(a.text));
      const landed=price.div(Decimal.from(line.baseQuantity)).mul(Decimal.from(rate)).add(add);
      return count.n<0n||price.n<0n||landed.n<0n?null:count.mul(landed).text(12);
    }catch{return null;}
  }
  function formula(line:Line){
    if(data.expansion)return 'Charged assembly positions per finished piece · '+money(line.cost);
    const field=editable(line,'price'),value=current(field),rate=value?.currency?data.rates[line.period]?.[value.currency]??null:null;
    const cost=lineCost(line);
    return cost!==null&&current(line.quantity)&&value&&rate&&current(line.adjustment)?
      current(line.quantity)!.text+' × ('+value.text+' '+value.currency+(Decimal.from(line.baseQuantity).cmp(Decimal.from(1))?' ÷ '+textNumber(line.baseQuantity):'')+' × '+rate+' + '+current(line.adjustment)!.text+' '+data.currency+') = '+money(cost):
      cost!==null?'Recorded source contribution '+money(cost):line.costIssue??'Complete the usage, quote, Case FX and landed adjustment.';
  }
  function detail(line:Line){
    const field=editable(line,'price'),value=current(field);
    const quoteField=field?'price':'quantity';
    const tooling=line.tooling;
    const shared=tooling&&data.lines.filter(item=>item.tooling?.key===tooling.key).length>1;
    const history=data.quoteHistory.find(h=>h.selection===line.sharedQuote?.key);
    return '<div class="fin-bom-line-detail"><p class="fin-muted" data-bom-formula>'+html(formula(line))+'</p><p class="fin-muted">'+
      html([line.reference,line.address].filter(Boolean).join(' · ')||'Source pending')+'</p>'+
      (tooling?'<p>'+financeUrl(toolingLink(tooling.key,{product:tooling.product,market:tooling.market,period:tooling.period}),shared?'Shared tooling asset':'Tooling asset')+'</p>':'')+
      '<div class="fin-actions">'+(draftOpen&&editable(line,quoteField)&&!editable(line,quoteField)!.readOnly?'<label>'+(line.sharedQuote?'Shared purchase quote / '+line.basis+' '+html(line.priceUnit):labels[quoteField])+' '+input(line,quoteField)+'</label>':'')+
      (draftOpen&&field&&!field.readOnly?'<label>Quote currency<select data-bom-currency="'+html(field.key)+'"'+(lock()?' disabled':'')+'>'+
        currencies.map(code=>option(code,code,value?.currency??'')).join('')+'</select></label>':'')+
      (draftOpen&&history&&history.revisions.length>1?'<label>Use quote revision<select data-quote-selection="'+html(history.selection)+'"'+(lock()?' disabled':'')+'>'+
        history.revisions.map(q=>option(q.key,'v'+q.revision+' · '+inputDecimal(q.amount)+' '+q.currency+' / '+q.basis+' '+q.unit,
          selections.get(history.selection)?.quote??history.active)).join('')+'</select></label>':'')+
      '<label>Landed adjustment per part '+input(line,'adjustment')+'</label></div>'+
      (draftOpen&&data.shared&&!field&&line.quantity&&!review?'<form data-bom-supply="'+html(line.quantity.key)+'" class="fin-filters">'+
        '<label>Quote reference<input required maxlength="200" name="reference"></label><label>Quote amount<input required name="amount" inputmode="decimal"></label>'+
        '<label>Priced quantity ('+html(line.unit)+')<input required name="basis" value="1" inputmode="decimal"></label>'+
        '<label>Currency<select name="currency">'+currencies.map(code=>option(code,code,data.currency)).join('')+'</select></label>'+
        '<button type="submit" class="small-btn"'+(lock()?' disabled':'')+'>Stage supplier quote</button></form>':'')+
      (positionFocus?'<p class="fin-state">'+html(data.expansion?.paths.find(p=>p.position===positionFocus&&p.root===line.quantity?.key)?.slots.join(' → ')??'')+'</p>':'')+
      (draftOpen&&!review&&!lock()?assemblyEditor(data,line,market,positionFocus):'')+
      (field?.readOnly||line.quantity?.readOnly?'<p class="fin-muted">Read-only source record</p>':'')+'</div>';
  }
  function partRows(){
    const matching=data.lines.filter(line=>line.product===product&&line.period===period&&(!market||!line.market||line.market===market)&&(!unpriced||needsQuote(line)));
    const lines=sorted?[...matching].sort((a,b)=>a.cost===null?b.cost===null?0:1:b.cost===null?-1:Decimal.from(b.cost).cmp(Decimal.from(a.cost))):matching;
    const body=lines.map(line=>'<tr tabindex="-1" data-bom-line="'+html(line.id)+'" data-part-number="'+html(line.part)+'"><th scope="row">'+
      html(line.part)+'<small class="fin-state">'+html([line.name,line.supplier].filter(Boolean).join(' · '))+'</small></th>'+
      '<td><strong data-bom-cost>'+html(money(lineCost(line)))+'</strong>'+
      (!market||!line.market?'<small class="fin-state">'+html(nameMarket(line.market))+'</small>':'')+
      '</td><td>'+input(line,'quantity')+'</td><td>'+input(line,'price')+'</td><td>'+input(line,'tooling')+'</td>'+
      '<td><button type="button" class="fin-link" data-bom-details="'+html(line.id)+'" aria-expanded="'+(detailId===line.id)+'">Details</button></td></tr>'+
      (detailId===line.id?'<tr data-bom-detail-row><td colspan="6">'+detail(line)+'</td></tr>':'')).join('');
    const staged=added.filter(line=>line.productKey===product&&line.periodKey===period&&(!market||!line.marketKey||line.marketKey===market))
      .map(line=>'<tr><th scope="row">'+html(line.partNumber)+'<small class="fin-state">'+html(line.partName)+'</small></th>'+td('Pending preview')+
        td(inputDecimal(line.values.part_quantity)+' '+line.partUnit)+td(inputDecimal(line.values.part_price)+' '+line.currency)+
        td(line.assetKey??'—')+'<td><button class="fin-link" type="button" data-bom-remove="'+added.indexOf(line)+'"'+(lock()?' disabled':'')+'>Remove</button></td></tr>').join('');
    return '<p class="fin-muted" id="fin-bom-row-count">'+lines.length+' rows · '+lines.filter(line=>line.cost!==null).length+' priced</p>'+
      (body||staged?table('Product BOM',[
        'Part / supplier','<button type="button" class="fin-link" data-bom-sort aria-pressed="'+sorted+'">Direct BOM Cost '+(sorted?'↓':'↕')+
        '</button><small class="fin-state">'+html(data.currency)+' / finished piece</small>','Usage per product',data.shared?'Shared purchase quote':'Original unit price',
        'Supplier tooling cost<small class="fin-state">One-time per asset</small>',''],body+staged,'fin-bom-table'):
        '<p class="fin-muted">No itemized BOM in this scope. Open annual material cost or the source inputs for historical evidence.</p>');
  }
  function searchResults(){
    if(!search.trim())return '';
    if(data.expansion)return data.expansion.materials.filter(m=>clean(m.part).includes(clean(search))).map(m=>'<button class="fin-link" type="button" data-material-paths="'+html(m.key)+'">'+html(m.part+' · '+m.unit)+'</button>').join('');
    const groups=new Map<string,Line[]>();
    for(const line of data.lines){
      const key=line.material??line.id,group=groups.get(key)??[];
      group.push(line);groups.set(key,group);
    }
    const matches=[...groups.values()].filter(lines=>lines.some(line=>(!unpriced||needsQuote(line))&&
      [line.part,line.name,line.supplier,line.reference,line.address??'',...line.evidence].some(value=>clean(value).includes(clean(search)))));
    return '<section class="fin-bom-search-results"><h3>Project part matches</h3>'+
      (matches.length?matches.map(lines=>{
        const first=lines[0],usage=lines.flatMap(line=>{
          const qty=current(line.quantity);
          return (line.usage.length?line.usage:[{market:line.market,volume:null,demand:null}]).map(usage=>{
            let demand=usage.demand;
            if(qty&&usage.volume)try{demand=Decimal.from(usage.volume).mul(Decimal.from(editValue(qty.text))).text(12);}catch{demand=null;}
            return {...usage,line,qty:qty?.text??null,demand};
          });
        });
        const total=sum(usage.flatMap(row=>row.demand===null?[]:[Decimal.from(row.demand)]));
        return '<details><summary>'+html(first.part)+' · '+html(first.name||first.unit)+' · Where used</summary><p><strong>'+
          html(num(total.text(12),total.d===1n?0:6)+' '+first.unit)+'</strong> · '+(usage.some(row=>row.demand===null)?'Recorded subtotal':'Project total')+'</p>'+
          table('Where used '+first.part,['Product','Market','Period','Forecast volume','Usage','Demand','Source / location'],usage.map(row=>
            '<tr>'+td(nameProduct(row.line.product))+td(nameMarket(row.market))+td(namePeriod(row.line.period))+
            td(row.volume?textNumber(row.volume):'—')+td(row.qty?textNumber(row.qty):'—')+
            td(row.demand===null?'—':num(row.demand,Decimal.from(row.demand).d===1n?0:6))+
            '<td><button type="button" class="fin-link" data-bom-locate="'+html(row.line.id)+'">'+html('Locate '+nameProduct(row.line.product))+
            '</button><small class="fin-state">'+html(row.line.reference)+'</small></td></tr>').join(''),'fin-bom-table')+'</details>';
      }).join(''):'<p class="fin-muted">No project parts match this search.</p>')+'</section>';
  }
  function assemblyPaths(material:string|null){
    const e=data.expansion;
    if(!e)return '';
    const matches=e.paths.map((p,index)=>({p,index})).filter(({p})=>material?p.material===material:
      p.product===product&&p.period===period&&(!market||p.market===market));
    const limit=25,page=Math.min(pathPage,Math.max(0,Math.ceil(matches.length/limit)-1));
    const catalog=new Map(data.structure!.catalog.map(m=>[m.key,m.part]));
    const roots=new Map(data.lines.map(l=>[l.quantity?.key,l.part]));
    return table('Assembly paths',['Product / market / period','Assembly path','Sourcing','Engineering demand','Purchase demand','Purchase spend','Direct material','Source'],matches.slice(page*limit,(page+1)*limit).map(({p,index})=>
      '<tr>'+td([nameProduct(p.product),nameMarket(p.market),namePeriod(p.period)].join(' / '))+td([roots.get(p.root),...p.slots,...(p.position?[catalog.get(p.material)]:[])].join(' → '))+
      td(p.mode)+td(p.engineering)+td(p.procurement)+td(money(p.purchase))+td(money(p.direct))+'<td><button type="button" class="fin-link" data-path-index="'+index+'">Locate position</button><small class="fin-state">'+
      html(p.issue??p.quote??p.source)+'</small></td></tr>').join(''))+
      '<div class="fin-actions">'+button('Previous paths','fin-path-prev','small-btn',page===0)+'<span>'+html((matches.length?page*limit+1:0)+'–'+Math.min((page+1)*limit,matches.length)+' / '+matches.length)+'</span>'+
      button('Next paths','fin-path-next','small-btn',(page+1)*limit>=matches.length)+'</div>';
  }
  function materialOverview(){
    if(data.expansion){
      const materials=data.expansion.materials;
      return table('Project materials',['Material','Engineering demand','Purchase demand','Purchase spend','Direct material spend','Missing data'],materials.map(m=>
        '<tr data-material="'+html(m.key)+'"><th><button type="button" class="fin-link" data-material-paths="'+html(m.key)+'">'+html(m.part)+'</button></th>'+
        td(m.demand)+td(m.procurement)+td(money(m.purchase))+td(money(m.direct))+td(m.issues.join(' · ')+(m.issues.length?' · Known purchase '+money(m.knownPurchase)+' / direct '+money(m.knownDirect):''))+'</tr>').join(''))+
        (materialFocus?assemblyPaths(materialFocus):'')+
        (materialFocus&&draftOpen&&!lock()?data.structure!.selections.filter(s=>s.material===materialFocus).map(sel=>
          '<form class="fin-filters" data-child-quote="'+html(sel.key)+'"><label>'+html(namePeriod(sel.period)+' · '+sel.condition+' ('+sel.currency+')')+
          '<input name="amount" required value="'+html(inputDecimal(childQuotes.get(sel.key)?.value??sel.amount))+'"></label><button class="small-btn">Stage shared price</button></form>').join(''):'');
    }
    const lines=new Map(data.lines.map(l=>[l.id,l]));
    return table('Project materials',['Material / uses','Project demand','Purchase price','Purchase spend','Direct material spend','Missing data'],
      data.materials.map(m=>{
        const refs=m.lines.map(id=>lines.get(id)!),price=refs.find(l=>l.price)?.price;
        const details=refs.flatMap(l=>(l.usage.length?l.usage:[{market:l.market,volume:null,demand:null}]).map(u=>
          '<tr>'+td(nameProduct(l.product))+td(nameMarket(u.market))+td(namePeriod(l.period))+td(l.supplier||'—')+
          td(l.price?valueText(l.price)+' '+l.price.currency+' / '+m.unit:'—')+td(l.qty)+td(u.volume)+td(u.demand)+
          '<td><button type="button" class="fin-link" data-bom-locate="'+html(l.id)+'">'+html('Locate '+nameProduct(l.product))+'</button><small class="fin-state">'+
          html([l.reference,l.address,l.quantity?.key].filter(Boolean).join(' · '))+'</small></td></tr>')).join('');
        return '<tr data-material="'+html(m.key)+'"><th><details><summary>'+html(m.part)+'</summary>'+
          table('Material uses '+m.part,['Product','Market','Period','Supplier','Unit price','Usage','Forecast','Demand','Source'],details)+'</details></th>'+
          td((m.demand===null?'—':textNumber(m.demand))+' '+m.unit)+td(m.priceCount>1?m.priceCount+' quotes':price?valueText(price)+' '+price.currency+' / '+m.unit:'—')+
          td(money(m.purchase))+td(money(m.direct))+td(m.issues.join(' · ')||'—')+'</tr>';
      }).join(''),'fin-bom-table');
  }
  function productsOverview(){

    const years=data.periods.filter(p=>data.products.some(item=>item.years.some(year=>year.key===p.key)));
    return table('BOM product overview',['Product','Direct material / piece','Direct BOM / sales',...years.map(p=>html(p.label+' volume'))],
      data.products.map(item=>'<tr><th scope="row"><button type="button" class="fin-link" data-bom-product="'+html(item.key)+
        '" aria-pressed="'+(product===item.key)+'">'+html(item.label)+'</button></th>'+td(money(item.piece))+td(percentage(item.ratio))+
        years.map(p=>td(num(item.years.find(year=>year.key===p.key)?.pieces??null))).join('')+'</tr>').join(''));
  }
  function newForm(){
    if(!adding)return '';
    return '<form id="fin-bom-new-form" class="fin-settings"><p class="fin-muted">'+
      html(nameProduct(product)+' · '+nameMarket(market||null)+' · '+namePeriod(period))+'</p><div class="fin-filters">'+
      (data.shared?'<label>Material and purchase quote<select name="selection">'+option('','New material','')+
        [...new Map(data.lines.filter(l=>l.sharedQuote&&l.period===period).map(l=>[l.sharedQuote!.key,l])).values()]
          .map(l=>option(l.sharedQuote!.key,l.part+' · '+l.reference+' · '+valueText(l.sharedQuote)+' '+l.sharedQuote!.currency,'')).join('')+
        '</select></label><label>Assembly position<input name="position" maxlength="80"></label>':'')+
      ['partNumber|Part number|100','partName|Part name|120','supplier|Supplier|120','partUnit|Part unit|30','reference|Quote reference|200',
        'quantity|Usage|38','price|Original unit price|38','adjustment|Landed adjustment per part|38','assetKey|New tooling asset ID|120','tooling|New tooling amount|38']
        .map(item=>{const [key,label,length]=item.split('|');return '<label>'+label+'<input name="'+key+'" maxlength="'+length+'"'+
          (['partNumber','reference','quantity','price','adjustment'].includes(key)?' required':'')+(key==='partUnit'?' value="pieces"':'')+'></label>';}).join('')+
      '<label>Quote currency<select name="currency">'+currencies.map(code=>option(code,code,data.currency)).join('')+'</select></label>'+
      '<label>Tooling currency<select name="toolingCurrency">'+currencies.map(code=>option(code,code,data.currency)).join('')+'</select></label>'+
      '<label>Existing tooling asset<select name="existing">'+option('','No existing reference','')+
      [...data.quoteOptions,...added.filter(line=>line.assetKey&&line.values.tooling).map(line=>({key:line.assetKey!,label:line.partNumber}))]
        .map(asset=>option(asset.key,asset.key+' · '+asset.label,'')).join('')+'</select></label></div>'+
      '<div class="fin-actions"><button class="primary" type="submit">Stage BOM line</button>'+button('Cancel','fin-bom-cancel-add')+'</div></form>';
  }
  function assemblyPathChanges(before:Data,after:Data){
    type Path={root:string;product:string;market:string|null;period:string;slots:string[];material:string|null;mode:string;child:string|null;
      engineering:string|null;procurement:string|null;quote:string|null;issue:string|null;subtotal:string|null};
    const index=(view:Data)=>{
      const paths:Path[]=view.expansion?.paths??view.lines.flatMap(l=>l.usage.map(u=>({root:l.quantity?.key??l.id,product:l.product,
        market:u.market,period:l.period,slots:[],material:l.material,mode:'buy',child:null,engineering:u.demand,procurement:u.demand,
        quote:view.quoteHistory.find(q=>q.selection===l.sharedQuote?.key)?.active??null,issue:l.costIssue,
        subtotal:l.cost!==null&&u.volume!==null?Decimal.from(l.cost).mul(Decimal.from(u.volume)).text(view.scale):null})));
      return new Map(paths.map(p=>[JSON.stringify([p.product,p.market,p.period,p.root,...p.slots]),p]));
    };
    const prior=index(before),next=index(after);
    const changed=[...new Set([...prior.keys(),...next.keys()])].map(k=>({old:prior.get(k),current:next.get(k)})).filter(({old,current})=>
      !old||!current||old.material!==current.material||old.mode!==current.mode||old.child!==current.child||old.engineering!==current.engineering||
      old.procurement!==current.procurement||old.quote!==current.quote||old.subtotal!==current.subtotal||old.issue!==current.issue);
    const label=(p:Path|undefined)=>p?[p.mode,p.engineering??'—',p.procurement??'—',money(p.subtotal)].join(' / '):'—';
    const lines=new Map([...before.lines,...after.lines].map(l=>[l.quantity?.key,l.part]));
    const start=reviewPage*25;
    return changed.length?table('Changed assembly paths',['Scope','Assembly position','Saved · mode / engineering / purchase / subtotal',
      'Candidate · mode / engineering / purchase / subtotal'],changed.slice(start,start+25).map(({old,current})=>{
        const p=(current??old)!;
        return '<tr>'+td([nameProduct(p.product),nameMarket(p.market),namePeriod(p.period)].join(' / '))+
          td([lines.get(p.root)??p.root,...p.slots].join(' → '))+td(label(old))+td(label(current))+'</tr>';
      }).join(''))+(changed.length>25?'<div class="fin-actions">'+button('Previous changes','fin-review-prev','small-btn',reviewPage===0)+
        html((start+1)+'–'+Math.min(start+25,changed.length)+' / '+changed.length)+button('Next changes','fin-review-next','small-btn',start+25>=changed.length)+'</div>':''):'';
  }
  function reviewPanel(){
    if(!review||!preview?.bom)return '';
    const comparison=preview.bom,after=comparison.after;
    const old=metrics(comparison.before),next=metrics(after);
    const impact=next.map((item,i)=>'<tr><th scope="row">'+html(item.label)+'</th>'+td(old[i].value)+td(item.value)+'</tr>').join('');
    const previous=new Map(comparison.before.lines.map(line=>[line.id,line]));
    const changed=new Set(preview.fields.filter(field=>field.metricKey!=='p08.tooling').map(field=>field.key));
    const lineChanges=after.lines.filter(line=>[line.quantity,line.price,line.sharedQuote,line.adjustment].some(field=>field&&changed.has(field.key)));
    const fieldLabel=(key:string)=>labels[({part_quantity:'quantity',part_price:'price',landed_adjustment:'adjustment',tooling:'tooling'} as Record<string,FieldName>)[key.slice(4)]]??key;
    const fields=preview.fields.map(field=>{
      const line=after.lines.find(item=>[item.quantity,item.price,item.sharedQuote,item.adjustment,item.tooling].some(input=>input?.key===field.key));
      const before=field.before?inputDecimal(field.before)+(field.beforeCurrency?' '+field.beforeCurrency:''):'—';
      const value=field.after?inputDecimal(field.after)+(field.currency?' '+field.currency:''):'—';
      const label=field.metricKey==='p08.tooling'&&field.before?line?.asset:line?.part;
      return '<tr><th scope="row">'+html(label??field.key)+'</th>'+
        td(field.metricKey==='p08.tooling'?'Supplier asset':nameProduct(field.productKey)+' · '+nameMarket(field.marketKey))+
        td(fieldLabel(field.metricKey))+td(namePeriod(field.period))+td(signed(before))+td(signed(value))+'</tr>';
    }).join('');
    return '<section class="fin-panel fin-bom-review" id="fin-bom-review" tabindex="-1"><h2>Review BOM changes</h2>'+
      table('Project BOM impact',['Project metric','Saved','Candidate'],impact+
        '<tr><th scope="row">Direct material spend</th>'+td(money(comparison.before.metrics.direct))+td(money(after.metrics.direct))+'</tr>')+
      (after.expansion?table('Assembly scope impact',['Product','Market','Period','Forecast','Saved direct material','Candidate direct material'],after.scopeCosts.map(c=>{
        const saved=comparison.before.scopeCosts.find(p=>p.product===c.product&&p.market===c.market&&p.period===c.period);
        return '<tr>'+td(nameProduct(c.product))+td(nameMarket(c.market))+td(namePeriod(c.period))+td(c.volume)+td(money(saved?.direct??null))+td(money(c.direct))+'</tr>';
      }).join('')):'')+
      (after.expansion?assemblyPathChanges(comparison.before,after):'')+
      (after.expansion?table('Candidate material quantities',['Material','Engineering','Purchasing','Purchase spend','Direct material spend'],after.expansion.materials.map(m=>
        '<tr>'+td(m.part)+td(m.demand)+td(m.procurement)+td(money(m.purchase))+td(money(m.direct))+'</tr>').join('')):'')+
      (lineChanges.length?table('BOM line costs',['Line','Product / period','Saved Direct BOM Cost','Candidate Direct BOM Cost'],lineChanges.map(line=>
        '<tr><th scope="row">'+html(line.part)+'</th>'+td(nameProduct(line.product)+' · '+namePeriod(line.period))+
        td(money(previous.get(line.id)?.cost??null))+td(money(line.cost))+'</tr>').join('')):'')+
      (lineChanges.length?table('Product cost impact',['Product','Saved direct material / piece','Candidate direct material / piece','Affected demand','Change in material spend'],
        after.products.filter(item=>lineChanges.some(line=>line.product===item.key)).map(item=>{
          const old=comparison.before.products.find(product=>product.key===item.key);
          const affected=lineChanges.filter(l=>l.product===item.key).flatMap(l=>l.usage.map(u=>u.demand===null?'—':textNumber(u.demand)+' '+l.unit));
          return '<tr><th scope="row">'+html(item.label)+'</th>'+td(money(old?.piece??null))+td(money(item.piece))+td(affected.join(' + '))+
            td(money(item.direct&&old?.direct?Decimal.from(item.direct).sub(Decimal.from(old.direct)).text(data.scale):null))+'</tr>';
        }).join('')):'')+
      (lineChanges.length&&after.metrics.direct&&comparison.before.metrics.direct?'<p>Project material spend change · '+
        html(money(Decimal.from(after.metrics.direct).sub(Decimal.from(comparison.before.metrics.direct)).text(data.scale)))+'</p>':'')+
      table('Changed BOM inputs',['Part or asset','Scope','Input','Period','Saved','Candidate'],fields,'fin-bom-table')+
      '<div class="fin-actions">'+button('Back to editing','fin-bom-back-edit','small-btn',lock())+
      button(pending?'Check / retry Save Draft':'Save Draft','fin-bom-save','primary',saving||stale||preview.saveBlocked)+'</div></section>';
  }
  function notices(){
    const status=view.querySelector('#fin-bom-status');
    if(status)status.textContent=problem||notice;
    const ready=view.querySelector<HTMLButtonElement>('#fin-bom-preview');
    if(ready){ready.disabled=!changes()||loading||lock();ready.textContent=loading?'Previewing…':'Preview Change';}
    const undo=view.querySelector<HTMLButtonElement>('#fin-bom-undo');
    if(undo)undo.disabled=!changes()||lock();
    const count=view.querySelector('#fin-bom-staged');
    if(count)count.textContent=changes()+' staged changes';
  }
  function render(){
    const editEntry=root.querySelector<HTMLButtonElement>('#fin-edit');
    if(editEntry&&draftOpen)editEntry.disabled=lock();
    const expanded=[...view.querySelectorAll<HTMLDetailsElement>('.fin-bom-pinned[open]')].map(item=>item.id);
    const annual=data.products.find(item=>item.key===product)?.years??[];
    const controls='<div class="fin-actions">'+button('按产品 / By product','fin-by-product',byMaterial?'small-btn':'primary')+
      button('按物料 / By material','fin-by-material',byMaterial?'primary':'small-btn')+'</div>';
    const state=data.shared?'Shared purchase quotes':workspace.archived?'Legacy archive · source review required':'Legacy row prices · awaiting migration review';
    view.innerHTML=controls+'<p class="fin-muted">'+state+'</p>'+(byMaterial?'<section class="fin-panel"><h2>Project materials</h2>'+materialOverview()+'</section>':
      '<section class="fin-panel"><h2>Product overview</h2>'+productsOverview()+'</section>'+
      '<section class="fin-panel fin-bom-ledger"><h2>'+html(nameProduct(product)||'Product')+' BOM</h2><form id="fin-bom-search">'+
      '<label>Market<select id="fin-bom-market">'+option('','All markets',market)+
      data.markets.filter(item=>!item.product||item.product===product).map(item=>option(item.key,item.label,market)).join('')+'</select></label>'+
      '<label>Period<select id="fin-bom-period">'+data.periods.map(item=>option(item.key,item.label,period)).join('')+'</select></label>'+
      '<div class="fin-bom-part-search"><label>Search all project parts<input type="search" maxlength="200" name="term" value="'+html(search)+
      '" placeholder="Part, name, supplier or quote"></label><button class="small-btn" type="submit">Find</button></div>'+
      '<label class="fin-bom-quote-filter"><input type="checkbox" id="fin-bom-unpriced"'+(unpriced?' checked':'')+'> Awaiting quote</label></form>'+
      '<div id="fin-bom-matches">'+searchResults()+'</div>'+
      (draftOpen?'<div class="fin-actions fin-bom-edit-actions">'+button('Add BOM line','fin-bom-add','small-btn',lock()||review||!product||!period)+
        (data.migrationFingerprint&&data.periods.length?button('Review shared quote migration','fin-bom-migrate','small-btn',lock()||review||!!changes()):'')+
        button('Undo changes','fin-bom-undo','small-btn',lock()||!changes())+
        (review?'':button('Preview Change','fin-bom-preview','primary',!changes()||lock()))+
        '<span id="fin-bom-staged" class="fin-muted"></span></div>':'')+
      '<p id="fin-bom-status" class="fin-muted" role="status"></p>'+(stale?button('Reload latest draft','fin-bom-latest'):'')+
      newForm()+reviewPanel()+(review?'':partRows())+
      (!review&&data.expansion?'<details class="fin-bom-pinned" id="fin-assembly-tree"><summary>Assembly tree and cost subtotals</summary><ul></ul></details><details class="fin-bom-pinned" id="fin-assembly-paths"><summary>Assembly paths</summary>'+assemblyPaths(null)+'</details>':'')+
      '<details class="fin-bom-pinned" id="fin-bom-annual"><summary>Annual direct material cost and volume</summary>'+
      (annual.length?table('Annual direct material cost',['Period','Forecast volume','Direct material / piece','Material spend','Forecast sales'],
        annual.map(year=>'<tr><th scope="row">'+html(namePeriod(year.key))+'</th>'+td(num(year.pieces))+td(money(year.piece))+td(money(year.direct))+td(money(year.sales))+'</tr>').join('')):
        '<p class="fin-muted">No annual forecast is recorded for this product.</p>')+'</details>'+
      '<details class="fin-bom-pinned" id="fin-bom-evidence"><summary>Quote evidence and source records</summary><p>'+
      financeUrl(sourceLink('',{bomView:'inputs',product,market:market||null,period,part:null}),'Purchasing source inputs')+
      (legacy?' · '+financeUrl(legacy,'Archived market BOMs and source totals')+' · '+financeUrl(sourceLink('',{bomView:'annual',product}),'Archived annual material cost'):'')+
      '</p></details></section>');
    for(const id of expanded){const disclosure=view.querySelector<HTMLDetailsElement>('#'+id);if(disclosure)disclosure.open=true;}
    const tree=view.querySelector<HTMLDetailsElement>('#fin-assembly-tree');
    if(tree)mountAssemblyTree(tree,data,product,market,period);
    notices();
  }
  function abandonForm(){
    return !adding||confirm('Discard the unstaged new BOM line?');
  }
  function loadProjection(fresh:Workspace){
    const active=fresh.current??fresh.baseline;
    if(active?.details.id!==version.details.id||!fresh.bom)throw Error('Could not load the latest BOM revision.');
    revision=active.details.revision;data=fresh.bom;canEdit=fresh.canAdd;indexFields();cards.innerHTML=bomOverview(data);
    const context=root.querySelector('.fin-heading .fin-scope');
    if(context)context.textContent=active.details.name+' · '+(active.details.draftAccess==='shared'?'Shared draft':'Read-only')+' · Revision '+revision;
  }
  function conflict(){
    invalidateWorkspace();invalidate();stale=true;problem='The draft revision changed. Reload the latest draft to continue.';
  }
  function request():CommercialRequest<Command>{
    if(migration&&data.migrationFingerprint)return {effectivePeriod:{from:data.periods[0].key,to:data.periods.at(-1)!.key},
      changeSet:[{collection:'bomMigrate',review:{fingerprint:data.migrationFingerprint,decisions:{}}}]};
    const updates:Update[]=[...drafts].map(([key,change])=>{
      const field=elements.get(key)! as Field;
      const type=data.lines.find(line=>line.tooling?.key===key)?'tooling':data.lines.find(line=>line.adjustment?.key===key)?'adjustment':'quote';
      const value=type==='tooling'?toolingValue(change.text,change.currency!):type==='adjustment'?editValue(change.text):numberField(change.text,'Usage or quote');
      return {collection:data.lines.some(l=>l.sharedQuote?.key===key)?'bomQuote':'inputs',key,periodKey:field.period,value,...(change.currency&&change.currency!==field.currency?{currency:change.currency}:{})};
    });
    const firstQuotes:FirstTooling[]=[...newTooling.values()].map(({key,periodKey,text})=>({
      collection:'bomTooling',key,periodKey,value:toolingValue(text,data.currency)
    }));
    const changeSet=[...firstQuotes,...added,...usages,...selections.values(),...supplied.values(),...childQuotes.values(),...updates,...assemblies];
    const order=data.periods.filter(item=>changeSet.some(change=>change.periodKey===item.key));
    return {effectivePeriod:{from:order[0].key,to:order.at(-1)!.key},changeSet};
  }
  async function prepare(){
    if(loading||lock()||!changes())return;
    let payload:CommercialRequest<Command>;
    try{payload=request();}catch(error){problem=(error as Error).message;notices();return;}
    loading=true;notice='Calculating candidate…';problem='';notices();
    const result=await coordinator.run({projectId,versionId:version.details.id,revision,requestKey:crypto.randomUUID()},
      token=>api(route+'/preview?view=panel',{...payload,revision,requestKey:token.requestKey,clientSequence:token.clientSequence,
        reason:'Preview BOM changes'},'POST',AbortSignal.timeout(commercialSaveWait)));
    if(disposed||result.status==='stale')return;
    loading=false;
    if(result.status==='failed'){
      if((result.error as {status?:number}).status===409)conflict();else{notice='';problem=(result.error as Error).message;}
      render();return;
    }
    preview=result.result as Preview;
    if(!preview.bom){problem='The BOM preview is unavailable.';render();return;}
    approved=payload;reviewPage=0;review=true;adding=false;notice='Preview · Unsaved';
    if(preview.saveBlocked)problem='Calculation checks blocked this save. '+preview.errors.filter(error=>error.phase==='candidate'&&
      !preview!.errors.some(old=>old.phase==='before'&&old.outputId===error.outputId&&old.code===error.code)).slice(0,3).map(error=>error.message).join(' ');
    render();view.querySelector<HTMLElement>('#fin-bom-review')?.focus();
  }
  async function save(){
    if(!approved||!preview||preview.saveBlocked||saving||stale)return;
    pending??={body:{...approved,revision,requestKey:crypto.randomUUID(),reason:'Save BOM changes',
      candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion}};
    saving=true;notice='Saving draft…';problem='';render();
    try{
      const result=await deliverFinanceSave(route,version.details.id,api,refresh,pending,AbortSignal.timeout(commercialSaveWait));
      if(disposed)return;
      if(result.status==='changed'){pending=undefined;conflict();return;}
      if(result.status==='rejected'){
        pending=undefined;
        if(result.error.status===409)conflict();else problem=result.error.message;
        return;
      }
      loadProjection(result.workspace);invalidateWorkspace();pending=undefined;clearChanges();invalidate();
      draftOpen=canEdit;notice='Saved · Revision '+result.receipt.revision;
    }catch(error){
      problem=(error as Error).message;
      notice='Select Check / retry Save Draft to recover the result.';
    }finally{saving=false;if(!disposed)render();}
  }
  async function reload(){
    saving=true;problem='';notice='Loading latest draft…';render();
    try{
      const fresh=await refresh(undefined,AbortSignal.timeout(commercialSaveWait));
      if(disposed)return;
      loadProjection(fresh);clearChanges();stale=false;invalidate();draftOpen=canEdit;notice='Loaded revision '+revision;
    }catch(error){problem=(error as Error).message;}
    finally{saving=false;if(!disposed)render();}
  }
  function changeValue(target:HTMLInputElement|HTMLSelectElement){
    const key=target.dataset.bomValue??target.dataset.bomCurrency;
    const field=key?elements.get(key):undefined;
    if(!key||!field||lock())return;
    selections.delete(key);childQuotes.delete(key);
    const prior=current(field)!;
    const next=target.dataset.bomCurrency?{...prior,currency:target.value}:{...prior,text:target.value};
    const original=valueText(field);
    const normalized=candidateValue(next.text.trim());
    if((next.text===original||normalized&&Decimal.from(normalized).cmp(Decimal.from(field.value))===0)&&next.currency===field.currency)drafts.delete(key);
    else drafts.set(key,next);
    invalidate();notices();
    for(const input of view.querySelectorAll<HTMLInputElement>('[data-bom-value="'+CSS.escape(key)+'"]')){
      if(input!==target)input.value=next.text;
      if(target.dataset.bomCurrency&&input.nextElementSibling)input.nextElementSibling.textContent=next.currency;
    }
    for(const row of view.querySelectorAll<HTMLElement>('[data-bom-line]')){
      const line=data.lines.find(line=>line.id===row.dataset.bomLine)!;
      row.querySelector('[data-bom-cost]')!.textContent=money(lineCost(line));
      if(line.id===detailId&&row.nextElementSibling?.hasAttribute('data-bom-detail-row'))
        row.nextElementSibling.querySelector('[data-bom-formula]')!.textContent=formula(line);
    }
    view.querySelector('#fin-bom-matches')!.innerHTML=searchResults();
  }
  view.addEventListener('click',event=>{
    const target=(event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if(!target)return;
    if(target.dataset.materialPaths){materialFocus=target.dataset.materialPaths;byMaterial=true;pathPage=0;render();trackedScope();return;}
    if(target.id==='fin-review-prev'||target.id==='fin-review-next'){reviewPage+=target.id==='fin-review-next'?1:-1;render();return;}
    if(target.id==='fin-path-prev'||target.id==='fin-path-next'){pathPage=Math.max(0,pathPage+(target.id==='fin-path-next'?1:-1));render();return;}
    if(target.dataset.pathIndex!==undefined&&data.expansion){
      const p=data.expansion.paths[Number(target.dataset.pathIndex)],line=data.lines.find(l=>l.quantity?.key===p.root);
      if(line){positionFocus=p.position;locate(line);market=p.market??'';render();trackedScope();
        view.querySelector<HTMLElement>('[data-position="'+CSS.escape(p.position??'')+'"] summary')?.focus();}
      return;
    }
    if(target.dataset.bomProduct){
      if(!abandonForm())return;
      if(!lock()&&(review||loading))invalidate();
      product=target.dataset.bomProduct;market='';detailId='';adding=false;render();trackedScope();return;
    }
    if(target.dataset.bomLocate){
      const line=data.lines.find(line=>line.id===target.dataset.bomLocate);
      if(line&&abandonForm()){adding=false;locate(line);trackedScope();}return;
    }
    if(target.hasAttribute('data-bom-sort')){sorted=!sorted;render();view.querySelector<HTMLButtonElement>('[data-bom-sort]')?.focus();return;}
    if(target.dataset.bomDetails){
      positionFocus=null;
      detailId=detailId===target.dataset.bomDetails?'':target.dataset.bomDetails;render();trackedScope();
      view.querySelector<HTMLButtonElement>('[data-bom-details="'+CSS.escape(target.dataset.bomDetails)+'"]')?.focus();return;
    }
    if(target.dataset.bomRemove!==undefined){
      const item=added[Number(target.dataset.bomRemove)];
      if(item?.values.tooling&&added.some(row=>row!==item&&row.assetKey===item.assetKey)){
        problem='Remove the staged references to this tooling quote first.';notices();return;
      }
      added.splice(Number(target.dataset.bomRemove),1);invalidate();render();return;
    }
    switch(target.id){
      case 'fin-by-material':case 'fin-by-product':
        if(lock()||!abandonForm())return;
        byMaterial=target.id==='fin-by-material';adding=false;render();trackedScope();break;
      case 'fin-bom-migrate':migration=true;invalidate();void prepare();break;
      case 'fin-bom-add':adding=true;render();view.querySelector<HTMLInputElement>('[name=partNumber]')?.focus();break;
      case 'fin-bom-cancel-add':adding=false;render();break;
      case 'fin-bom-undo':clearChanges();adding=false;invalidate();notice='Restored saved BOM values.';render();break;
      case 'fin-bom-preview':void prepare();break;
      case 'fin-bom-back-edit':invalidate();render();view.querySelector<HTMLButtonElement>('#fin-bom-preview')?.focus();break;
      case 'fin-bom-save':void save();break;
      case 'fin-bom-latest':void reload();break;
    }
  });
  view.addEventListener('input',event=>{
    const target=event.target as HTMLInputElement;
    if(target.dataset.bomValue)changeValue(target);
    const asset=target.dataset.bomEntry;
    if(asset&&!lock()){
      const id=target.closest<HTMLElement>('[data-bom-line]')?.dataset.bomLine;
      const line=data.lines.find(item=>item.id===id&&item.toolingEntry===asset);
      const anchor=line?.quantity??line?.price??line?.adjustment;
      if(!anchor)return;
      const first=newTooling.get(asset);
      if(target.value.trim())newTooling.set(asset,{key:first?.key??anchor.key,periodKey:first?.periodKey??anchor.period,text:target.value});
      else newTooling.delete(asset);
      for(const input of view.querySelectorAll<HTMLInputElement>('[data-bom-entry="'+CSS.escape(asset)+'"]')){
        if(input!==target)input.value=target.value;
      }
      invalidate();notices();
    }
  });
  view.addEventListener('change',event=>{
    const target=event.target as HTMLInputElement|HTMLSelectElement;
    const selection=target.dataset.quoteSelection;
    if(selection&&!lock()){
      const history=data.quoteHistory.find(h=>h.selection===selection)!;
      drafts.delete(selection);
      if(history.active===target.value)selections.delete(selection);
      else selections.set(selection,{collection:'bomSelect',key:selection,periodKey:elements.get(selection)!.period,quote:target.value});
      invalidate();render();return;
    }
    if(target.name==='selection'){
      const form=target.closest('form')!;
      for(const field of ['partNumber','partName','supplier','partUnit','reference','price','currency','tooling','toolingCurrency','assetKey','existing']){
        (form.elements.namedItem(field) as HTMLInputElement).disabled=!!target.value;
      }
      (form.elements.namedItem('position') as HTMLInputElement).required=!!target.value;
    }
    if(target.dataset.bomCurrency){changeValue(target);return;}
    if(target.id==='fin-bom-market'||target.id==='fin-bom-period'){
      if(!abandonForm()){target.value=target.id==='fin-bom-market'?market:period;return;}
      if(!lock()&&(review||loading))invalidate();
      if(target.id==='fin-bom-market')market=target.value;else period=target.value;
      detailId='';adding=false;render();trackedScope();
    }
    if(target.id==='fin-bom-unpriced'){unpriced=(target as HTMLInputElement).checked;render();}
  });
  view.addEventListener('submit',event=>{
    const form=event.target as HTMLFormElement;
    event.preventDefault();
    const entries=new FormData(form),read=(key:string)=>String(entries.get(key)??'').trim();
    if(form.id==='fin-bom-search'){search=read('term');render();trackedScope();view.querySelector<HTMLInputElement>('[name=term]')?.focus();return;}
    if(form.dataset.childQuote&&draftOpen&&!lock()){
      const sel=data.structure!.selections.find(s=>s.key===form.dataset.childQuote)!;
      try{childQuotes.set(sel.key,{collection:'bomQuote',periodKey:sel.period,key:sel.key,value:numberField(read('amount'),'Purchase quote')});
        drafts.delete(sel.key);invalidate();byMaterial=false;render();trackedScope();}
      catch(error){problem=(error as Error).message;notices();}
      return;
    }
    if(form.dataset.assemblyAction&&draftOpen&&!review&&!lock()){
      try{assemblies.push(assemblyCommand(form,data,period,market));invalidate();notice='Assembly change staged.';render();}
      catch(error){problem=(error as Error).message;notices();}
      return;
    }
    if(form.dataset.bomSupply&&!lock()){
      try{
        const key=form.dataset.bomSupply;supplied.set(key,{collection:'bomSupply',key,periodKey:period,value:numberField(read('amount'),'Quote amount'),
          reference:read('reference'),basis:read('basis'),currency:read('currency')});invalidate();notice='Supplier quote staged.';notices();
      }catch(error){problem=(error as Error).message;notices();}
      return;
    }
    if(form.id!=='fin-bom-new-form'||lock())return;
    try{
      if(read('selection')){
        usages.push({collection:'bomUsage',selection:read('selection'),position:read('position'),productKey:product,marketKey:market||null,
          periodKey:period,quantity:numberField(read('quantity'),labels.quantity),adjustment:editValue(read('adjustment'))});
        adding=false;invalidate();render();return;
      }
      const existing=read('existing'),assetKey=read('assetKey'),tooling=read('tooling'),toolingCurrency=read('toolingCurrency');
      if(workspace.archived&&!market)throw Error('Select a market for an archived BOM.');
      if(existing&&(assetKey||tooling)||!!assetKey!==!!tooling)throw Error('Choose an existing tooling asset or enter both a new asset ID and amount.');
      const line:Add={collection:'business',recordType:'bom',productKey:product,marketKey:market||null,periodKey:period,
        reference:read('reference'),partNumber:read('partNumber'),partName:read('partName'),supplier:read('supplier'),partUnit:read('partUnit'),
        currency:read('currency'),values:{part_quantity:numberField(read('quantity'),labels.quantity),
          part_price:numberField(read('price'),labels.price),landed_adjustment:editValue(read('adjustment'))}};
      if(existing||assetKey)line.assetKey=existing||assetKey;
      if(tooling){line.values.tooling=toolingValue(tooling,toolingCurrency);line.toolingCurrency=toolingCurrency;}
      added.push(line);adding=false;invalidate();render();
    }catch(error){problem=(error as Error).message;notices();}
  });
  render();
  return {dirty:()=>!!changes()||adding,saving:()=>saving,dispose:()=>{disposed=true;coordinator.invalidate();}};
}
