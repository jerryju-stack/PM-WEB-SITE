import {escapeHtml as html,financeUrl,help} from '/finance-view.js';
import {manufacturingAssetFor} from '/finance-capital.js';
import type {ManufacturingItem} from '/finance-capital.js';
import type {capitalWorkspace} from '../lib/finance-capital-workspace.ts';
import type {Dictionary} from '/finance-view.js';
import type {OperationEditor} from '/finance-impact.js';
import type {operationsOverview,operationsWorkspace} from '../lib/finance-operations-calculation.ts';
import {currencyOptions} from '/finance-fx.js';

type Scope=NonNullable<ReturnType<typeof operationsWorkspace>>[number];
export type OperationsScope=Scope;
type Source=Scope['records'][number];
type RecordLink=(scope:Pick<Scope,'productKey'|'period'>,source?:string,view?:OperationsView)=>string;
type LinkedAssets=(scope:Scope,line:string)=>{href:string;title:string}[];
const missing='Unavailable';
const text=(value:string|null|undefined)=>html(value??missing);
const cell=(value:string|null|undefined)=>'<td>'+text(value)+'</td>';
const display=(value:string|null,suffix:string)=>value===null?missing:html(value)+suffix;
const name=(item:Source)=>item.record.type==='design'?'Design '+item.record.revision:
  (item.record.stage==='pilot'?'Pilot':'Production')+' · '+item.record.batch+' · '+item.record.date+' · Rev '+item.record.revision;
const table=(head:string[],rows:string,label='')=>'<div class="fin-table-scroll'+(label?' fin-annual-scroll fin-op-scroll" tabindex="0" role="region" aria-label="'+html(label):'')+'"><table><thead><tr>'+head.map(title=>'<th scope="col">'+title+'</th>').join('')+
  '</tr></thead><tbody>'+rows+'</tbody></table></div>';

function renderSource(scope:Scope,item:Source,dictionary:Dictionary,link:RecordLink,linkedAssets:LinkedAssets) {
  const {record}=item;
  const measured=record.type==='actual',design=scope.records.find(row=>row.key===item.designKey);
  return '<h3>'+html(name(item))+'</h3><p>Reviewer '+html(record.reviewer)+' · Evidence '+html(record.reference)+'</p>'+
    (measured?'<p>Referenced design '+(design?financeUrl(link(scope,design.key),name(design),'referenced-design-'+item.key):html(item.designKey))+
      ' · '+html(record.personHours)+' person-hours · '+html(record.goodPieces)+' good pieces</p>':'')+
    '<p>Person-hours per good piece '+help(dictionary,'person_hours_per_piece')+' <strong>'+text(item.personHours)+'</strong> · Modeled route labor '+help(dictionary,'route_labor')+' <strong>'+text(item.modeledLabor)+' '+html(scope.currency)+'/piece</strong></p>'+
    (item.issues.length?'<ul class="fin-op-issues">'+item.issues.map(issue=>'<li>'+html(issue)+'</li>').join('')+'</ul>':'')+
    '<details class="fin-op-archive"><summary>Calculation basis</summary><p>Station load is CT × repeats ÷ units per cycle. Demand takt uses allocated net time and demand. '+
    'Line balance uses the number of stations and the bottleneck load. Capacity applies the equipment loss factor once. '+
    'Design labor uses independent labor efficiency. Measured labor uses actual person-hours divided by good pieces.</p></details>'+
    '<div class="fin-op-lines">'+item.lines.map(line=>{
      const equipment=linkedAssets(scope,line.line);
      return '<section class="fin-op-line"><h4>'+html(line.line)+(line.shared?' · Shared line':'')+'</h4>'+
      '<p>Equipment · '+(equipment.length?equipment.map((asset,index)=>financeUrl(asset.href,asset.title,
        'route-equipment-'+item.key+'-'+line.line+'-'+index)).join(' · '):'No linked asset in this version.')+'</p>'+
      '<p>'+html(line.shifts)+' shifts/day × '+html(line.hours)+' net hours/shift × '+html(line.days)+' days · Allocated share '+html(line.allocation)+help(dictionary,'allocated_line_share')+
      ' · '+(measured?'Measured availability × quality ':'Equipment OEE ')+text(line.factor)+help(dictionary,measured?'measured_capacity_factor':'oee')+'</p>'+
      '<dl class="fin-op-metrics"><div><dt>Demand takt '+help(dictionary,'demand_takt')+'</dt><dd>'+display(line.takt,' s/piece')+'</dd></div>'+
      '<div><dt>Bottleneck load '+help(dictionary,'bottleneck_load')+'</dt><dd>'+display(line.constraint,' s/piece')+'</dd></div><div><dt>Line balance '+help(dictionary,'line_balance')+'</dt><dd>'+display(line.balance,'%')+'</dd></div>'+
      '<div><dt>Effective capacity '+help(dictionary,'effective_capacity')+'</dt><dd>'+display(line.capacity,' good pieces/period')+'</dd></div></dl>'+
      table(['Station / operation',(measured?'Design operators':'Operators')+' '+help(dictionary,'people'),'CT s/cycle '+help(dictionary,'ct'),'Units/cycle '+help(dictionary,'units_per_cycle'),'Repeats/piece '+help(dictionary,'cycles_per_unit'),'Labor efficiency '+help(dictionary,'labor_efficiency'),'Load s/piece','Against takt'],line.stations.map((station)=>
        '<tr><th scope="row">'+html(station.station)+'<small class="fin-state">'+html(station.operation)+'</small></th>'+
        cell(station.people)+cell(station.observedCt)+cell(station.output)+cell(station.repeats)+cell(measured?'Captured in actual hours':station.efficiency)+
        cell(station.normalized)+'<td>'+html(station.overTakt===null?'Unavailable':station.overTakt?'Over takt':'Within takt')+
        (station.bottleneck?'<strong class="fin-state">Bottleneck</strong>':'')+'</td></tr>').join(''))+'</section>';
    }).join('')+'</div>';
}

export type OperationsView='stations'|'annual'|'routes';
type OperationPageOptions={
  source:string;view:OperationsView;periodLabel:string;versionLabel:string;periods:{key:string;label:string}[];
  canOperate:boolean;canCalibrate:boolean;draft:boolean;dictionary:Dictionary;linkedAssets:LinkedAssets;
  overview:NonNullable<ReturnType<typeof operationsOverview>>;
  assets:ReturnType<typeof capitalWorkspace>['assets'];
};
const selectedRecord=(scope:Scope)=>scope.records.find(record=>record.key===scope.selectedKey);
const shownDesign=(scope:Scope)=>selectedRecord(scope)??scope.records.find(record=>record.record.type==='design');
const numbering=new Intl.NumberFormat('en');
const amount=(value:number,places:number)=>new Intl.NumberFormat('en',{minimumFractionDigits:places,maximumFractionDigits:places}).format(value);
const percentages=new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:2});
const percentage=(value:string|null|undefined)=>value==null?missing:percentages.format(Number(value));
const designFields={people:'Operators',ct:'Standard CT (seconds)',repeats:'Cycles per piece',output:'Good pieces per cycle',
  efficiency:'Independent labor efficiency (0–1)',oee:'Equipment OEE (0–1)'} as const;
type DesignField=keyof typeof designFields;
const quoteScopes={pending:'Scope pending',standalone:'Purchased separately',line:'Included in line',tooling:'Included in in-house tooling'} as const;
const quoteName=(kind:string)=>kind==='fixture'?'Fixture':'Station';
const editButton=(scope:Scope,intent:string,value:string,station='',line='')=>
  '<button type="button" class="fin-link fin-op-edit-value" data-op-edit="'+html(intent)+'" data-op-product="'+html(scope.productKey)+
  '" data-op-station="'+html(station)+'" data-op-line="'+html(line)+'" id="'+html(['fin-op-edit',scope.productKey,intent,line,station].join('-'))+
  '" aria-label="'+html('Edit '+(Object.hasOwn(designFields,intent)?designFields[intent as DesignField]:
    intent==='rate'?'hourly rate':intent.startsWith('batch-')?'measured batch':quoteName(intent)+' quote')+(station?' · '+station:'')+' · '+scope.label)+'">'+html(value)+'</button>';

const money=(value:string|null|undefined,places=2)=>value==null?'—':amount(Number(value),places);
const sourceCell=(value:{sheet:string;cell:string;range:string|null}|null|undefined)=>value?html(value.sheet+'!'+(value.range??value.cell)):'—';

function manufacturingSummary({overview,periodLabel}:OperationPageOptions) {
  const {currency,investment}=overview;
  const cards=[
    ['share','Direct labor share of total cost',overview.share===null?'—':overview.share+'%',
      'Period total cost '+money(overview.cost)+' '+currency,'<a href="#fin-op-cost-basis" data-op-disclosure>View basis</a>'],
    ['direct','Period direct labor',money(overview.direct),currency+' · '+periodLabel,''],
    ['weighted','Weighted labor per good piece',money(overview.weighted,4),
      currency+' / good piece · '+money(overview.volume,0)+' pieces',''],
    ['investment','New lines and in-house tooling',money(investment.tenThousands),
      '10,000 '+investment.currency+' · Lifecycle original quote','<a href="#fin-op-investment-basis" data-op-disclosure>View breakdown</a>']
  ];
  return '<div class="fin-metrics fin-overview-metrics fin-operations-summary" aria-label="Manufacturing summary">'+
    cards.map(([key,label,value,caption,detail])=>'<section class="fin-metric" data-operations-metric="'+key+'"><div class="fin-metric-label">'+
      html(label)+'</div><div class="fin-summary-value"><strong class="fin-value">'+html(value)+'</strong></div>'+
      '<small class="fin-state">'+html(caption)+'</small>'+detail+'</section>').join('')+'</div>';
}

function summaryDetails({overview,periodLabel}:OperationPageOptions) {
  const {currency,investment}=overview;
  return '<details class="fin-op-archive" id="fin-op-cost-basis"><summary>Direct labor share calculation basis</summary>'+
    '<p>'+html(periodLabel)+' · Reported revenue less management-basis profit for the selected products.</p>'+
    table(['Period direct labor','Period total cost','Net development costs included','Forecast good pieces'],
      '<tr>'+[money(overview.direct)+' '+currency,money(overview.cost)+' '+currency,money(overview.engineering)+' '+currency,
        money(overview.volume,0)].map(cell).join('')+'</tr>')+'</details>'+
    '<details class="fin-op-archive" id="fin-op-investment-basis"><summary>Original equipment quote breakdown</summary>'+
    '<p>Full project lifecycle · '+html(investment.currency)+' · New line '+money(investment.line)+' · In-house tooling '+money(investment.tooling)+
    (investment.amount===null?' · Original quote or allocation pending':'')+'</p>'+
    table(['Product','New line allocation','In-house tooling','Tooling source'],investment.products.map(row=>
      '<tr><th scope="row">'+html(row.label)+'</th>'+cell(money(row.line))+cell(money(row.tooling))+
      '<td>'+sourceCell(row.toolingSource)+'</td></tr>').join(''))+
    (investment.fingerprint?'<p class="fin-op-fingerprint">Workbook SHA-256 '+html(investment.fingerprint)+'</p>':'')+'</details>';
}

function equipmentTable(scope:Scope,options:OperationPageOptions) {
  const {overview}=options;
  const shown=shownDesign(scope);
  const stations=shown?.lines.flatMap(line=>line.stations.map(row=>({operation:row.operation,line:line.line,station:row.station})))??
    scope.archive?.operations.map(row=>({operation:row.line,line:row.lineKey??'',station:''}))??[];
  if(!stations.length)return '';
  const rows=stations.map(row=>{
    const fields=overview.investment.lines[row.line];
    const [existing,newUnit,newQty,newTotal,tooling,quantity,toolingTotal]=fields??[];
    const isNew=newTotal?.value!=null&&Number(newTotal.value)>0;
    const original=isNew?newTotal:existing;
    const actual=(kind:ManufacturingItem['kind'])=>{
      const asset=manufacturingAssetFor(options.assets,{...row,kind});
      const physicalStation=kind==='fixture'||kind==='station';
      if(!row.line||physicalStation&&!row.station)return '';
      const quote=physicalStation?scope.quotes.find(q=>q.line===row.line&&q.station===row.station&&q.kind===kind):null;
      const included=quote?.coverage==='line'||quote?.coverage==='tooling';
      const value=asset?money(asset.originalAmount,scope.currencies[asset.sourceCurrency])+' '+asset.sourceCurrency:
        included?quoteScopes[quote.coverage]:'Not recorded';
      return '<small class="fin-state">'+(asset&&!asset.record.actualInvestment?'Registered amount':'Actual investment')+' · '+(options.draft&&options.canOperate&&(!included||asset)?
        '<button type="button" class="fin-link fin-op-edit-value" data-op-investment="'+kind+'" data-op-product="'+html(scope.productKey)+
        '" data-op-line="'+html(row.line)+'" data-op-station="'+html(row.station)+'" id="'+html(['fin-invest',scope.productKey,row.line,row.station,kind].join('-'))+'">'+html(value)+'</button>':html(value))+'</small>';
    };
    const quote=(kind:'fixture'|'station')=>{
      const quote=scope.quotes.find(q=>q.line===row.line&&q.station===row.station&&q.kind===kind);
      const value=quote?money(quote.amount,scope.currencies[quote.currency])+' '+quote.currency:'Quote pending';
      return '<td>'+(options.canOperate&&options.draft&&row.station?editButton(scope,kind,value,row.station,row.line):html(value))+
        (quote?'<small class="fin-state">'+html(quote.model+' · '+quoteScopes[quote.coverage])+'</small>'+
          '<details><summary>Quote evidence</summary>'+html(quote.reference+' · '+quote.reviewer)+'</details>':'')+actual(kind)+'</td>';
    };
    return '<tr><th scope="row">'+html(row.operation)+'<small class="fin-state">'+html(row.line+(row.station?' · '+row.station:''))+'</small></th>'+
      '<td>'+money(original?.value)+'<small class="fin-state">'+(isNew?'New line original quote':existing?.value!=null?'Existing line reference':'Original quote pending')+
      '</small>'+(fields?'<details><summary>Workbook source</summary>'+sourceCell(original)+
        '<br>New line '+money(newUnit?.value)+' × '+money(newQty?.value,0)+' = '+money(newTotal?.value)+' · '+sourceCell(newTotal)+'</details>':'')+
      actual('line')+'</td>'+
      '<td>'+money(tooling?.value)+' × '+money(quantity?.value,0)+' = '+money(toolingTotal?.value)+
      '<small class="fin-state">'+sourceCell(tooling)+' · '+sourceCell(quantity)+' · '+sourceCell(toolingTotal)+'</small>'+actual('in_house_tooling')+'</td>'+
      quote('fixture')+quote('station')+'</tr>';
  });
  return '<h4>Equipment quotes <small class="fin-state">'+html(overview.investment.currency)+'</small></h4>'+
    table(['Operation / station','Line amount','In-house tooling · unit price × quantity','Fixture / set','Station / unit'],rows.join(''),
      'Equipment quotes · '+scope.label);
}

function stationOverview(scopes:Scope[],link:RecordLink,options:OperationPageOptions) {
  const {periodLabel}=options;
  const sections=scopes.map(scope=>{
    const shown=shownDesign(scope),rate=scope.hourlyRate??scope.archive?.rate.value??null;
    const product=(first:boolean)=>financeUrl(link(scope),scope.label,first?'operations-product-'+scope.productKey:'');
    const unitCost=Number(scope.demand)===0&&scope.demand!==null?'—':scope.currentUnitLabor;
    const laborCells=[rate===null?null:amount(Number(rate),4),unitCost];
    const designCells=options.canOperate&&options.draft&&shown?.record.type==='design';
    const rateCell=options.canCalibrate&&options.draft?
      '<td>'+editButton(scope,'rate',laborCells[0]??'Enter rate')+'</td>':cell(laborCells[0]);
    const rows=(()=>{
    if(shown){
      const record=shown.record,measured=record.type==='actual';
      const origin=(shown.key===scope.selectedKey?'':'Reference · ')+(measured?'Measured · '+record.date:'Design · '+record.revision);
      return shown.lines.flatMap(line=>line.stations.map(station=>{
        const field=(field:DesignField,value:string|null,used=true)=>'<td>'+
          (designCells&&used?editButton(scope,field,value??'Enter value',station.station,line.line):text(value))+'</td>';
        return '<tr><th scope="row">'+product(line===shown.lines[0]&&station===line.stations[0])+
        '<small class="fin-state">'+financeUrl(link(scope,shown.key),station.operation,'operation-'+scope.productKey+'-'+station.station)+'</small>'+
        '<small class="fin-state">'+html(line.line)+(line.shared?' · Shared line':'')+'</small></th>'+
        field('people',measured?'—':station.people)+field('ct',measured?station.observedCt:station.ct)+field('repeats',station.repeats)+
        field('oee',measured&&line.factor!==null?percentage(line.factor)+' A × Q':percentage(measured?null:line.oee))+
        field('efficiency',measured?'Actual hours':percentage(station.efficiency))+
        (line===shown.lines[0]&&station===line.stations[0]?rateCell:cell(laborCells[0]))+cell(laborCells[1])+cell(origin)+
        field('output',station.output)+'</tr>';
      }));
    }
    return scope.archive?.operations.map((row,index)=>'<tr><th scope="row">'+product(index===0)+
      '<small class="fin-state">'+financeUrl(link(scope),row.line)+(row.shared?' · Shared line':'')+'</small></th>'+
      [row.people.value,row.ct.value,row.repeats,percentage(row.oee?.value),percentage(row.efficiency.value),...laborCells,'Archived design']
        .map(cell).join('')+cell(null)+'</tr>')??[];
    })();
    return '<details class="fin-op-overview-product" open><summary>'+html(scope.label)+'</summary>'+
      (rows.length?table(['Product / operation','Operators','CT (s/cycle)','Cycles / piece','Equipment OEE / A × Q','Labor efficiency',
        'Rate / person-hour','Labor / good piece','Evidence basis','Good pieces / cycle'],rows.join(''),'Product operations and cycle times · '+scope.label):
        '<p class="fin-muted">No station assumptions are recorded for this period.</p>')+equipmentTable(scope,options)+'</details>';
  });
  const body='<section class="fin-panel fin-business-overview fin-op-overview"><h2>Operations and direct labor</h2>'+
    '<p class="fin-muted">'+html(periodLabel)+' · '+html(options.overview.currency)+'</p>'+summaryDetails(options)+sections.join('')+'</section>';
  return {summary:manufacturingSummary(options),body};
}

function annualLabor(scopes:Scope[],periods:OperationPageOptions['periods'],link:RecordLink) {
  const forecast=periods.filter(year=>scopes.some(scope=>Number(scope.laborByPeriod.find(row=>row.period===year.key)?.volume)>0));
  const rows=scopes.map(scope=>'<tr><th scope="row">'+html(scope.label)+'</th>'+forecast.map(year=>{
    const row=scope.laborByPeriod.find(item=>item.period===year.key);
    if(row?.volume==='0')return '<td>—<small class="fin-state">No forecast volume</small></td>';
    if(row?.value==null||row.volume==null)return '<td>—<small class="fin-state">Labor forecast unavailable</small></td>';
    return '<td>'+financeUrl(link({productKey:scope.productKey,period:year.key},undefined,'stations'),row.value,'labor-year-'+scope.productKey+'-'+year.key)+'</td>';
  }).join('')+'</tr>').join('');
  return '<section class="fin-panel fin-op-overview"><h2>Unit labor by year</h2>'+
    (forecast.length?'<p class="fin-muted">'+html(scopes[0].currency)+' per good piece · Forecast production periods. Select a year and product to review its station assumptions.</p>'+
      table(['Product',...forecast.map(year=>html(year.label))],rows,'Annual unit labor forecast'):
      '<p class="fin-muted">No production demand is available for the selected products and version.</p>')+'</section>';
}

function routeRegistry(scopes:Scope[],link:RecordLink,options:OperationPageOptions) {
  const {periodLabel,canOperate,canCalibrate,draft,linkedAssets}=options;
  return '<section class="fin-panel"><h2>Routes &amp; Batch Measurements</h2>'+
    '<p class="fin-muted">'+html(periodLabel)+' · '+html(options.versionLabel)+'</p>'+
    scopes.map(scope=>{
      const selected=selectedRecord(scope),archive=scope.archive;
      const actions=canOperate&&draft?'<div class="fin-actions">'+financeUrl(link(scope,'new-design'),'Submit design','fin-design-'+scope.productKey)+
        (canCalibrate?financeUrl(link(scope,'rate'),'Calibrate rate','fin-rate-'+scope.productKey):'')+'</div>':'';
      const archived=archive?'<details class="fin-op-archive"><summary>Archived AME / Financials design</summary>'+
        '<p>Archived SOP labor '+text(archive.labor.value)+' '+html(scope.currency)+'/piece · '+html(archive.labor.reference)+
        '<br>Archived rate '+text(archive.rate.value)+' '+html(scope.currency)+'/person-hour · '+html(archive.rate.reference)+'</p>'+
        table(['Line / Financials','Operators','CT (s)','Repeats/piece','Equipment OEE','Labor efficiency / allowance'],
          archive.operations.map(row=>'<tr><th scope="row">'+html(row.line)+(row.shared?' · Shared':'')+'<small class="fin-state">'+html(row.financials)+'</small>'+
          (row.lineKey?linkedAssets(scope,row.lineKey).map(asset=>financeUrl(asset.href,asset.title)).join(' · '):'')+'</th>'+
          [row.people,row.ct,{value:row.repeats,reference:null},row.oee].map(field=>'<td>'+text(field?.value)+(field?.reference?'<small class="fin-state">'+html(field.reference)+'</small>':'')+'</td>').join('')+
          '<td>'+text(row.efficiency.value)+' / '+text(row.allowance.value)+'<small class="fin-state">'+html(row.efficiency.reference)+' · '+html(row.allowance.reference)+'</small></td></tr>').join(''))+'</details>':'';
      const records=scope.records.length?table(['Source revision / batch','Reviewer','Evidence','Timing coverage','Use'],scope.records.map(item=>
        '<tr><th scope="row">'+financeUrl(link(scope,item.key),name(item),'route-'+item.key)+'</th>'+cell(item.record.reviewer)+cell(item.record.reference)+
        cell(item.issues.length?item.issues.join(' '):'Complete')+(item.key===scope.selectedKey?'<td><strong>Active '+(item.record.type==='actual'?'measured':'design')+'</strong></td>':'<td>Available for review</td>')+
        '</tr>').join('')):'<p>No station route or measured batch has been recorded for this period.</p>';
      const batchCount=scope.records.filter(item=>item.record.type==='actual').length;
      const operationsCount=shownDesign(scope)?.lines.reduce((count,line)=>count+line.stations.length,0)??archive?.operations.length??0;
      return '<section class="fin-op-product"><h3>'+html(scope.label)+'</h3><p>Demand '+text(scope.demand)+' good pieces · Labor basis '+
        html(selected?name(selected):archive?'Archived design':'Existing labor basis')+'</p><p>Product operations '+numbering.format(operationsCount)+
        ' · Measured batches '+numbering.format(batchCount)+'</p>'+
        (scope.rate?'<p>Calibrated rate '+html(scope.rate.rate)+' '+html(scope.rateCurrency)+'/person-hour · '+html(scope.rate.reviewer)+' · '+html(scope.rate.reference)+'</p>':'')+
        (scope.selection?'<p>Basis reviewed by '+html(scope.selection.reviewer)+' · '+html(scope.selection.reference)+'</p>':'')+
        actions+archived+records+(batchCount?'':'<p class="fin-muted">No measured batch recorded for this product and period.</p>')+'</section>';
    }).join('')+'</section>';
}

export function operationsPage(scopes:Scope[],link:RecordLink,options:OperationPageOptions) {
  if(!options.source){
    if(options.view==='stations')return stationOverview(scopes,link,options);
    return {summary:'',body:options.view==='annual'?annualLabor(scopes,options.periods,link):routeRegistry(scopes,link,options)};
  }
  const scope=scopes.find(scope=>scope.records.some(record=>record.key===options.source));
  const record=scope?.records.find(record=>record.key===options.source);
  if(!scope||!record)return {summary:'',body:''};
  const actions=options.canOperate&&options.draft&&record.record.type==='design'?
    '<p>'+financeUrl(link(scope,'batch-'+record.key),'Record measured batch','fin-record-batch')+'</p>':'';
  const status=record.key===scope.selectedKey?(record.record.type==='actual'?'Active measured basis':'Active design basis'):'Reference record';
  const access=!options.canOperate?' · Read-only access':options.draft?'':' · '+html(options.versionLabel)+' · Preview only';
  return {summary:'',body:'<section class="fin-panel fin-op-product"><p class="fin-muted">'+html(status)+
    access+' · Current unit labor '+text(scope.currentUnitLabor)+' '+html(scope.currency)+'/piece</p>'+
    '<p>'+financeUrl(link(scope),'Route and batch records','fin-operation-records')+'</p>'+actions+
    renderSource(scope,record,options.dictionary,link,options.linkedAssets)+'</section>'};
}

const input=(name:string,label:string,value='',extra='required')=>'<label>'+html(label)+'<input name="'+name+'" value="'+html(value)+'" '+extra+'></label>';
const decimal=(name:string,label:string,value='',optional=false)=>input(name,label,value,'inputmode="decimal" '+(optional?'':'required'));
const identity=(name:string,label:string)=>input(name,label,'','maxlength="160" required pattern="[A-Za-z0-9][A-Za-z0-9_.:\\-]*"');
const evidence=input('reviewer','Reviewed by','','maxlength="120" required')+input('reference','Evidence reference','','maxlength="200" required');
const lineFields=()=>identity('line','Physical line ID')+decimal('shifts','Shifts/day','1')+
  decimal('hours','Net hours/shift before OEE')+decimal('days','Working days/period')+decimal('allocation','Allocated line share (0–1)','1')+
  decimal('oee','Equipment OEE (0–1)','1');
const stationFields=()=>identity('station','Station ID')+input('operation','Operation','','maxlength="120" required')+identity('line','Physical line ID')+
  decimal('people','Operators')+decimal('ct','Standard CT (seconds)',undefined,true)+decimal('output','Units/cycle','1')+
  decimal('repeats','Repeats/piece','1')+decimal('efficiency','Independent labor efficiency (>0, up to 1)','1');
const fields=(group:string)=>group==='line'?lineFields():stationFields();
const block=(group:string)=>'<fieldset data-ops-group="'+group+'"><legend>'+(group==='line'?'Physical line':'Station in route order')+'</legend>'+
  fields(group)+'<button type="button" class="small-btn" data-op-remove>Remove</button></fieldset>';
const builder=(group:string)=>'<div data-ops-list="'+group+'">'+block(group)+'</div><button type="button" class="small-btn" data-op-add="'+group+'">Add '+group+'</button>';
const entries=(form:HTMLFormElement,group:string)=>[...form.querySelectorAll('[data-ops-group="'+group+'"]')].map(node=>
  Object.fromEntries([...node.querySelectorAll('input')].map(field=>[field.name,field.value.trim()||null])));

export function operationsEditor(scope:Scope,source:string,canOperate:boolean,canCalibrate:boolean,draft:boolean):OperationEditor|undefined {
  if(!canOperate||!source)return;
  const wrap=(title:string,markup:string,serialize:(data:FormData,form:HTMLFormElement)=>Record<string,unknown>,bind?:OperationEditor['bind']):OperationEditor=>({
    period:scope.period,title,markup:markup+evidence,submit:(data,form)=>({collection:'operations',productKey:scope.productKey,record:{
      ...serialize(data,form),reviewer:data.get('reviewer'),reference:data.get('reference')
    }}),bind
  });
  if(source==='new-design'&&draft)return wrap('Submit route design',
    '<p>Use the same physical line ID across products sharing its schedule. Enter net time after breaks. Standard CT and equipment OEE must account for each equipment loss once.</p>'+
    (scope.archive?'<p>Cover both AME-linked assembly operations. Preserve repeat counts or document changes in the design evidence.</p>':'')+
    input('revision','Design revision','','maxlength="120" required')+builder('line')+builder('station'),
    (data,form)=>({type:'design',revision:data.get('revision'),lines:entries(form,'line'),stations:entries(form,'station')}),(form,clear)=>{
      form.addEventListener('click',event=>{
        const target=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-op-add],[data-op-remove]');
        if(!target)return;
        const group=target.dataset.opAdd;
        if(group){
          const container=form.querySelector('[data-ops-list="'+group+'"]')!;
          if(container.childElementCount>=(group==='line'?20:45))return;
          container.insertAdjacentHTML('beforeend',block(group));
          container.lastElementChild?.querySelector('input')?.focus();
        }else{
          const fieldset=target.closest('fieldset')!;
          if(fieldset.parentElement!.childElementCount===1)return;
          fieldset.remove();
        }
        clear();
      });
    });
  if(source==='rate'&&canCalibrate&&draft)return wrap('Calibrate hourly rate',
    '<label>Source currency<select name="currency">'+currencyOptions(scope.currencies,scope.rateCurrency)+'</select></label>'+
    decimal('hourly-rate','Hourly rate per person-hour',scope.rate?.rate),
    data=>({type:'rate',rate:data.get('hourly-rate'),currency:data.get('currency')}));
  const target=scope.records.find(record=>record.key===source||'batch-'+record.key===source);
  if(!target)return;
  if(source.startsWith('batch-')&&draft&&target.record.type==='design'){
    const design=target.record;
    return wrap('Record measured batch · '+name(target),
      input('batch','Batch / lot','','maxlength="120" required')+input('date','Measurement date','','type="date" required')+
      input('revision','Measurement revision','1','maxlength="120" required')+
      '<label>Stage<select name="stage"><option value="pilot">Pilot</option><option value="production">Production</option></select></label>'+
      '<p>Enter direct person-hours and good pieces for the whole route and this product, including allocated shared labor. Enter running CT for each station. Leave missing readings blank. '+
      'Capacity uses only the measured availability × quality factor on this CT basis. Use 1 if the CT already captures those losses.</p>'+
      decimal('person-hours','Actual person-hours')+decimal('good-pieces','Good pieces')+
      design.stations.map(station=>decimal('ct-'+station.station,'CT seconds · '+station.station+' / '+station.operation,undefined,true)).join('')+
      design.lines.map(line=>decimal('factor-'+line.line,'Availability × quality (0–1) · '+line.line,undefined,true)).join(''),
      data=>({type:'actual',designKey:target.key,batch:data.get('batch'),date:data.get('date'),revision:data.get('revision'),stage:data.get('stage'),personHours:data.get('person-hours'),
        goodPieces:data.get('good-pieces'),times:Object.fromEntries(design.stations.map(s=>[s.station,data.get('ct-'+s.station)||null])),
        capacityFactors:Object.fromEntries(design.lines.map(l=>[l.line,data.get('factor-'+l.line)||null]))}));
  }
  if(source!==target.key)return;
  return wrap('Labor basis · Design / Measured','<label>Design / Measured<select name="operation-source" required>'+
    '<option value="">Choose source</option><option value="legacy">'+(scope.archive?'Archived design':'Existing labor basis')+'</option>'+
    scope.records.map(item=>'<option value="'+html(item.key)+'" '+(item.key===target.key?'selected':'')+'>'+html(name(item))+'</option>').join('')+
    '</select></label>',data=>{
      const sourceKey=String(data.get('operation-source'));
      const mode=scope.records.find(item=>item.key===sourceKey)?.record.type??'legacy';
      return {type:'selection',sourceKey,mode};
    });
}

export function operationsCellEditor(initial:Scope,intent:string,station:string,line:string,canCalibrate:boolean):OperationEditor|undefined {
  let scope=initial;
  const designFor=(value:Scope)=>{
    const row=shownDesign(value),design=value.records.find(item=>item.key===row?.designKey)?.record;
    return design?.type==='design'?design:undefined;
  };
  const quoteFor=(value:Scope)=>value.quotes.find(q=>q.station===station&&q.line===line&&q.kind===intent);
  const stationFor=(value:Scope)=>designFor(value)?.stations.find(row=>row.station===station&&row.line===line);
  const record=(content:Record<string,unknown>,data:FormData,collection='operations')=>({collection,productKey:scope.productKey,record:{
    ...content,reviewer:data.get('reviewer'),reference:data.get('reference')}});
  const period=scope.period,saveLabel='Save and continue';
  const header=(label:string)=>'<p>'+html(scope.label+(station?' · '+station:''))+'</p>'+label;
  if(intent==='rate'){
    const base=operationsEditor(scope,'rate',true,canCalibrate,true);
    if(!base)return;
    return {...base,markup:header('')+base.markup,saveLabel,apply:true,
      rebase:(next,form)=>{
        const before=scope.rate?.rate??'',current=next.rate?.rate??'';
        const changed=before!==current||scope.rateCurrency!==next.rateCurrency||scope.rate?.reference!==next.rate?.reference;
        return {before:before+' '+scope.rateCurrency,current:current+' '+next.rateCurrency,
          candidate:String(new FormData(form).get('hourly-rate')),changed,accept:()=>{scope=next;}};
      }};
  }
  const stationRecord=stationFor(scope);
  if(!stationRecord)return;
  if(intent==='fixture'||intent==='station'){
    const quote=quoteFor(scope),title=quoteName(intent)+' quote';
    return {period,title,saveLabel,apply:true,markup:header(
      input('model','Name or model',quote?.model??'','maxlength="120" required')+
      decimal('quote-amount','Unit quote',quote?.amount)+
      '<label>Quote currency<select name="currency">'+currencyOptions(scope.currencies,quote?.currency??scope.currency)+'</select></label>'+
      '<label>Purchase scope<select name="coverage">'+Object.entries(quoteScopes).filter(([key])=>intent==='fixture'||key!=='tooling')
        .map(([key,label])=>'<option value="'+key+'" '+((quote?.coverage??'pending')===key?'selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
      input('reviewer','Reviewed by',quote?.reviewer??'','maxlength="120" required')+
      input('reference','Evidence reference',quote?.reference??'','maxlength="200" required')),
      submit:data=>record({line,station,kind:intent,model:data.get('model'),amount:data.get('quote-amount'),currency:data.get('currency'),
        coverage:data.get('coverage')},data,'operationsQuote'),
      rebase:(next,form)=>{
        if(!stationFor(next))return null;
        const old=quoteFor(scope),current=quoteFor(next),label=(quote:typeof old)=>quote?quote.amount+' '+quote.currency+' · '+quote.model:'Quote pending';
        return {before:label(old),current:label(current),candidate:String(new FormData(form).get('quote-amount')),
          changed:JSON.stringify(old)!==JSON.stringify(current),accept:()=>{scope=next;}};
      }};
  }
  if(!Object.hasOwn(designFields,intent)||shownDesign(scope)?.record.type!=='design')return;
  const field=intent as DesignField,title=designFields[field];
  const read=(value:Scope)=>field==='oee'?designFor(value)?.lines.find(item=>item.line===line)?.oee:stationFor(value)?.[field];
  // Recompute from the current route after a rebase, applying only the source field opened by the editor.
  const revision='Route edit '+crypto.randomUUID().slice(0,12);
  return {period,title,saveLabel,apply:true,markup:header(decimal('station-value',title,read(scope)??'',field==='ct')+
    '<label>Design action<select name="design-action"><option value="adopt">Revise and use this design</option>'+
    '<option value="register">Register design for review</option></select></label>'+evidence),
    submit:data=>{
      const design=designFor(scope),value=String(data.get('station-value')??'').trim()||null;
      const prior=read(scope)??null;
      if(!design||prior===value||prior!==null&&value!==null&&/^\d+(\.\d+)?$/.test(value)&&Number(prior)===Number(value))return null;
      const change=record({type:'design',revision,lines:design.lines.map(item=>field==='oee'&&item.line===line?{...item,oee:value}:item),
        stations:design.stations.map(item=>field!=='oee'&&item.station===station&&item.line===line?{...item,[field]:value}:item)},data);
      return data.get('design-action')==='register'?change:[change,record({type:'selection',sourceKey:'new-design',mode:'design'},data)];
    },
    rebase:(next,form)=>{
      if(shownDesign(next)?.record.type!=='design'||!stationFor(next))return null;
      const before=read(scope)??'—',current=read(next)??'—';
      return {before,current,candidate:String(new FormData(form).get('station-value')),changed:before!==current,accept:()=>{scope=next;}};
    }};
}
