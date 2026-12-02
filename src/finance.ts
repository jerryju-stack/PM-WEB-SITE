import {amountCell,amountText,budgetKeys,cashChart,definition,escapeHtml,evidenceRows,financeUrl,groups,help,metricLabel,moduleGroups,modules,nameOf,rowFor,scopeFor,titleFor,trace,varianceCell} from '/finance-view.js';
import type {Dictionary,FinanceLink,FinanceReport,Workspace} from '/finance-view.js';
import {inputDecimal,mountImpactPanel} from '/finance-impact.js';
import type {FinanceApi} from '/finance-impact.js';
import type {CalculationOutput} from '../lib/finance-calculation-types.ts';
import type {ScreenMetric} from '../lib/finance-workspace.ts';
import type {financeService} from '../lib/finance.ts';
import {operationsCellEditor,operationsEditor,operationsPage} from '/finance-operations.js';
import type {OperationsView} from '/finance-operations.js';
import {mountManufacturingPage} from '/finance-manufacturing.js';
import {developmentEditor,developmentPage,engineeringPage,prototypePage,validationPage} from '/finance-development.js';
import type {PrototypeView,ValidationView} from '/finance-development.js';
import type {EngineeringView} from '/finance-development.js';
import type {DevelopmentModule} from '../lib/finance-development.ts';
import {capitalEditor,investmentPage,manufacturingAssetFor} from '/finance-capital.js';
import type {ManufacturingItem} from '/finance-capital.js';
import {editReceivableTerms,returnsPage} from '/finance-returns.js';
import type {ReturnView} from '/finance-returns.js';
import {factoryOverview,purchasingOverview} from '/finance-business-view.js';
import {commercialEntryButton,mountCommercialEntry} from '/finance-commercial-entry.js';
import {bomOverview,mountBom} from '/finance-bom.js';
import type {CommercialRefresh} from '/finance-commercial-entry.js';
import {mountCommercialGrid} from '/finance-commercial-grid.js';
import {workbookDialog} from '/finance-workbook-import.js';
import type {CommercialView,PurchasingView} from '/finance-business-view.js';
import type {FactoryView} from '/finance-business-view.js';
import {budgetEditor,budgetPage,budgetSummary,budgetVersions,budgetViews,isBudgetDetail} from '/finance-budget.js';
import type {BudgetView} from '/finance-budget.js';
import {comparisonFilters,comparisonLink,comparisonPage,comparisonReturn,comparisonSource,comparisonTraceUrl,mountComparisonChart,mountModuleComparison} from '/finance-compare.js';
import {displayCurrencySelect,downloadFinanceJson,mountVersionFx,versionFxPanel} from '/finance-fx.js';

const html=escapeHtml;
const equipmentParameters=['view','assetSearch','assetCategory','assetStatus','assetSupplier','cashDetail'];
const sectionPanel=(title:string,body:string,extra='')=>'<section class="fin-panel"><div class="fin-panel-head"><h2>'+title+'</h2>'+extra+'</div>'+body+'</section>';
const empty=(title:string,description:string)=>sectionPanel(html(title),'<p class="fin-muted">'+html(description)+'</p>');
const options=(items:{key:string;label:string}[],selected:string,placeholder:string)=>
  [{key:'',label:placeholder},...items].map(({key,label})=>'<option value="'+html(key)+'" '+(key===selected?'selected':'')+'>'+html(label)+'</option>').join('');
const table=(headers:string[],body:string)=>'<div class="fin-table-scroll"><table><thead><tr>'+headers.map(header=>'<th scope="col">'+header+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
const route=()=>/^\/projects\/([a-zA-Z0-9_-]+)\/finance(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(location.pathname);
const stateKey='projectFinance';
type Position={index:number;parent?:string;focus?:string;scroll?:number;annualScroll?:number;
  periodsOpen?:boolean;overview?:{index:number;url:string}};
type HelpMode='hover'|'focus'|'pinned';
const historyPosition=():Position|undefined=>history.state?.[stateKey];
const updateHistory=(position:Position,url=location.href)=>history.replaceState({...history.state,[stateKey]:position},'',url);
function reportOverviewUrl(base:string,params:URLSearchParams,report:Workspace['comparisonReport'],origin?:string){
  if(origin&&origin.split('?')[0]===base)return origin;
  const scope=new URLSearchParams();
  const fields={
    baseline:report?.before.id??params.get('from')??params.get('baseline'),
    version:report?.after.id??params.get('to')??params.get('version'),
    period:report?report.cutoff:params.get('cutoff')??params.get('period'),
    product:report?report.product:params.get('compareProduct')??params.get('product'),
    displayCurrency:params.get('displayCurrency')
  };
  for(const [key,value] of Object.entries(fields)){
    if(value)scope.set(key,value);
  }
  return base+(scope.size?'?'+scope:'');
}
const supportedModule:Record<string,string>={operations:'operations',bom:'bom',commercial:'commercial','factory-costs':'factory',returns:'returns'};
const traceParameters=['traceKind','traceKey','tracePeriod','traceRevision','traceSide','compareReturn','returnTo'];
function screenRequest(match:RegExpExecArray,params:URLSearchParams) {
  const section=match[2]??'';
  const keys=['baseline','version','displayCurrency',...traceParameters.filter(key=>key!=='returnTo')];
  if(section==='compare')keys.push('from','to','cutoff','compareProduct','fxMode');
  if(params.has('traceSide'))keys.push('from','to');
  if(['commercial','bom','operations','factory-costs','engineering','prototypes','validation','investment','returns','budget'].includes(section))keys.push('period');
  if(section==='returns')keys.push('returnDetail');
  if(section&&section!=='compare')keys.push('product');
  if(section==='commercial'||section==='bom')keys.push('market');
  const request=new URLSearchParams({shape:'screen'});
  for(const key of keys)if(params.has(key))request.set(key,params.get(key)!);
  if(section==='factory-costs'&&(params.get('factoryView')==='annual'||params.has('factoryCost'))){
    request.set('factoryHorizon','1');
  }
  if(section)request.set('module',section);
  if(section==='operations'&&!match[3]&&params.get('opsView')!=='details'&&!params.has('traceKey')){
    request.set('operationsHorizon','1');request.delete('product');request.delete('period');
  }
  if(match[3])request.set('source',match[3]);
  return 'projects/'+encodeURIComponent(match[1])+'/finance/workspace?'+request;
}

export function mountFinanceWorkspace({root,api,user,login}:{root:HTMLElement;api:FinanceApi;user:unknown;login:()=>void}) {
  let sequence=0,stopped=false,position=historyPosition()?.index??0,restoring=false,approvedBack=false;
  let cleanChart:()=>void=()=>{},impact:ReturnType<typeof mountImpactPanel>|undefined;
  let fxEditor:ReturnType<typeof mountVersionFx>;
  let commercialEntry:ReturnType<typeof mountCommercialEntry>|undefined;
  let bomEditor:ReturnType<typeof mountBom>|undefined;
  let commercialGrid:ReturnType<typeof mountCommercialGrid>|undefined;
  const commercialExpanded=new Set<string>();
  let commercialScopeIdentity='';
  let settingsOpen=false,returnOptionsOpen=false;
  let dictionaryPromise:Promise<Dictionary>|undefined;
  let rendered:Workspace|null=null,renderedRequest='';
  const actor=user&&typeof user==='object'&&'id' in user&&typeof user.id==='string'?user.id:null;
  const retainedBom=new Map<string,{etag:string;data:Workspace}>();
  const displayedOutputs=new Map<string,CalculationOutput|ScreenMetric>();
  let activeHelp:{button:HTMLButtonElement;box:HTMLElement;mode:HelpMode}|undefined;
  const oldScrollRestoration=history.scrollRestoration;history.scrollRestoration='manual';
  if(!historyPosition())updateHistory({index:position});
  const savePosition=(focus?:string)=>updateHistory({...historyPosition(),index:position,scroll:scrollY,
    periodsOpen:root.querySelector<HTMLDetailsElement>('.fin-case-periods')?.open,
    focus:focus||document.activeElement?.id,annualScroll:root.querySelector('.fin-annual-scroll')?.scrollLeft});
  const dirty=()=>impact?.dirty()||fxEditor?.dirty()||commercialEntry?.dirty()||commercialGrid?.dirty()||bomEditor?.dirty()||!!root.querySelector('#fin-manufacturing[data-dirty=true]');
  const saving=()=>impact?.saving()||fxEditor?.saving()||commercialEntry?.saving()||commercialGrid?.saving()||bomEditor?.saving()||!!root.querySelector('#fin-manufacturing[data-saving=true]');
  const leave=()=>!saving()&&(!dirty()||confirm('Discard the unsaved finance change?'));
  function resetView() {cleanChart();impact?.dispose();commercialEntry?.dispose();commercialGrid?.dispose();bomEditor?.dispose();impact=undefined;commercialEntry=undefined;commercialGrid=undefined;bomEditor=undefined;fxEditor=undefined;rendered=null;displayedOutputs.clear();closeHelp();root.innerHTML='';}
  function navigate(href:string,focus?:string,retainPosition=false,leaveChecked=false) {
    if(!leaveChecked&&!leave())return;
    savePosition(focus);
    const parent=location.pathname+location.search;
    const overview=focus==='dashboard-compare'?{index:position,url:parent}:undefined;
    history.pushState({[stateKey]:{index:++position,parent,overview,...(retainPosition?{scroll:scrollY,focus:'fin-view-heading',
      annualScroll:historyPosition()?.annualScroll}:{})}},'',href);
    void load(retainPosition,true);
  }
  function pop() {
    if(restoring){restoring=false;return;}
    const approved=approvedBack;approvedBack=false;
    const target=historyPosition()?.index;
    if(!approved&&!leave()&&target!==undefined&&target!==position){restoring=true;history.go(position-target);return;}
    position=target??0;void load(true,true);
  }
  function unloading(event:BeforeUnloadEvent) {
    if(dirty()||saving()){event.preventDefault();event.returnValue='';}
  }
  function closeHelp() {
    if(!activeHelp)return;
    const {button,box,mode}=activeHelp;
    if(mode==='pinned') {
      button.setAttribute('aria-expanded','false');
      button.removeAttribute('aria-controls');
    } else button.removeAttribute('aria-describedby');
    box.remove();
    activeHelp=undefined;
  }
  function positionHelp() {
    if(!activeHelp)return;
    const {button,box}=activeHelp;
    const rect=button.getBoundingClientRect();
    const left=Math.max(12,Math.min(rect.left,innerWidth-box.offsetWidth-12));
    const below=rect.bottom+8;
    const above=rect.top-box.offsetHeight-8;
    const top=below+box.offsetHeight>innerHeight-12&&above>=12?above:below;
    box.style.left=left+'px';
    box.style.top=Math.max(12,Math.min(top,innerHeight-box.offsetHeight-12))+'px';
  }
  let glossary:Dictionary={metrics:{}};
  function openHelp(button:HTMLButtonElement,mode:HelpMode) {
    if(activeHelp?.button===button&&activeHelp.mode===mode)return;
    if(activeHelp?.mode==='pinned'&&mode!=='pinned')return;
    const item=definition(glossary,button.dataset.definition!);
    if(!item)return;
    closeHelp();
    const box=document.createElement('div');
    const pinned=mode==='pinned';
    box.id='fin-definition';
    box.className='fin-definition';
    box.setAttribute('role',pinned?'region':'tooltip');
    box.innerHTML='<strong>'+html(item.en)+'</strong><p lang="zh-CN">'+html(item.zh)+' · '+html(item.definition)+'</p>'+
      (item.formula?'<p lang="zh-CN">'+html(item.formula)+'</p>':'')+
      (pinned?'<button type="button" class="small-btn" data-close-help>Close</button>':'');
    (button.closest('dialog')??root).append(box);
    activeHelp={button,box,mode};
    positionHelp();
    if(pinned) {
      box.setAttribute('aria-label',item.en);
      button.setAttribute('aria-expanded','true');
      button.setAttribute('aria-controls',box.id);
      box.querySelector('button')?.focus({preventScroll:true});
    } else button.setAttribute('aria-describedby',box.id);
  }
  type SourceEvidence=ReturnType<ReturnType<typeof financeService>['outputSources']>;
  function loadSources(projectId:string,report:FinanceReport,output:ScreenMetric|CalculationOutput,context?:'dashboard'):Promise<SourceEvidence> {
    const query=new URLSearchParams({revision:String(report.details.revision),output:output.id});
    if(context)query.set('context',context);
    return api('projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(report.details.id)+'/sources?'+query);
  }
  function sourceDialog(button:HTMLElement,title:string,content:string) {
    const dialog=document.createElement('dialog');dialog.className='fin-source-dialog';
    dialog.setAttribute('aria-label','Calculation sources');
    dialog.innerHTML='<form method="dialog"><button class="small-btn">Close</button></form><h2>'+title+'</h2>'+content;
    root.append(dialog);dialog.addEventListener('close',()=>{if(activeHelp&&dialog.contains(activeHelp.button))closeHelp();dialog.remove();button.focus({preventScroll:true});});dialog.showModal();
    return dialog;
  }
  async function showSources(button:HTMLElement) {
    const report=button.dataset.side==='baseline'?rendered?.baseline:rendered?.current;
    const output=displayedOutputs.get(button.dataset.side+':'+button.dataset.source);
    if(!report||!output||!rendered)return;
    const displayFx=output.details.displayFx as {from:string;to:string;rate:string}|undefined;
    const dialog=sourceDialog(button,metricLabel(glossary,output.metricKey)+' · Sources','<div role="status">Loading sources…</div>');
    const body=dialog.querySelector<HTMLElement>('[role=status]')!;
    try {
      const evidence=await loadSources(rendered.projectId,report,output);
      if(!dialog.open||!dialog.isConnected)return;
      body.innerHTML='<p>'+html(report.details.name)+' · '+html(evidence.basis)+' · '+html(evidence.calculationVersion)+'</p><p>'+html(evidence.formula)+'</p>'+
        (displayFx?'<p>Display conversion · 1 '+html(displayFx.from)+' = '+html(displayFx.rate)+' '+html(displayFx.to)+'</p>':'')+
        '<ul>'+evidenceRows(evidence.inputs,key=>report.periods.find(item=>item.key===key)?.label??key)+'</ul>';
    }catch(error){body.textContent=(error as Error).message;}
  }
  const onFocus=(event:FocusEvent)=>{
    if(event.target instanceof HTMLButtonElement&&event.target.matches('[data-definition]:focus-visible'))openHelp(event.target,'focus');
  };
  const onBlur=(event:FocusEvent)=>{if(activeHelp?.mode==='focus'&&event.target===activeHelp.button)closeHelp();};
  const onHover=(event:PointerEvent)=>{
    if(event.pointerType==='mouse'&&event.target instanceof HTMLButtonElement&&event.target.matches('[data-definition]'))openHelp(event.target,'hover');
  };
  const onLeave=(event:PointerEvent)=>{
    if(event.pointerType==='mouse'&&activeHelp?.mode==='hover'&&event.target===activeHelp.button)closeHelp();
  };
  const onKey=(event:KeyboardEvent)=>{
    if(event.key!=='Escape'||!activeHelp||event.defaultPrevented)return;
    const modal=document.activeElement?.closest('dialog:modal');
    if(modal&&!modal.contains(activeHelp.box))return;
    event.preventDefault();
    if(activeHelp.box.contains(document.activeElement))activeHelp.button.focus({preventScroll:true});
    closeHelp();
  };
  const click=(event:MouseEvent)=>{
    const target=event.target as Element;
    const disclosure=target.closest<HTMLAnchorElement>('[data-op-disclosure]');
    if(disclosure){
      const section=document.getElementById(disclosure.hash.slice(1)) as HTMLDetailsElement|null;
      if(section){
        event.preventDefault();
        section.open=true;
        section.querySelector('summary')?.focus();
        section.scrollIntoView({block:'nearest'});
      }
      return;
    }
    if(target.closest('[data-finance-login]')){login();return;}
    const forecast=target.closest<HTMLButtonElement>('[data-commercial-entry]');
    if(forecast&&commercialEntry){if(commercialGrid&&!commercialGrid.commit())return;closeHelp();commercialEntry.open(forecast);return;}
    if(target.closest('[data-close-help]')){activeHelp?.button.focus({preventScroll:true});closeHelp();return;}
    const help=target.closest<HTMLButtonElement>('[data-definition]');if(help){openHelp(help,'pinned');return;}
    const source=target.closest<HTMLElement>('[data-source]');if(source){showSources(source);return;}
    const link=target.closest<HTMLAnchorElement>('[data-finance-nav]');
    if(!link||event.defaultPrevented||event.button||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    if(link.hasAttribute('data-finance-comparison')&&(dirty()||saving())){
      link.target='_blank';link.rel='noopener';return;
    }
    event.preventDefault();
    if(link.hasAttribute('data-finance-back-overview')){
      if(!leave())return;
      const origin=historyPosition()?.overview;
      if(origin&&origin.url===link.pathname+link.search&&origin.index<position){
        savePosition();approvedBack=true;history.go(origin.index-position);
      }else{
        updateHistory({index:position,focus:'dashboard-compare'},link.href);
        void load(true);
      }
    }else if(link.hasAttribute('data-finance-back')&&historyPosition()?.parent===link.pathname+link.search) {
      if(leave()){savePosition();approvedBack=true;history.back();}
    } else navigate(link.href,link.dataset.financeReturnFocus||link.id);
  };
  window.addEventListener('popstate',pop);window.addEventListener('beforeunload',unloading);
  window.addEventListener('scroll',positionHelp,true);window.addEventListener('resize',positionHelp);
  root.addEventListener('click',click);
  root.addEventListener('focusin',onFocus);root.addEventListener('focusout',onBlur);
  root.addEventListener('pointerenter',onHover,true);root.addEventListener('pointerleave',onLeave,true);
  document.addEventListener('keydown',onKey);

  async function readBom(request:string,actor:string,token:number):Promise<Workspace> {
    const prior=retainedBom.get(request);
    try{
      const result=await api(request,undefined,undefined,undefined,{actor,etag:prior?.etag});
      if(result.notModified&&(!prior||prior.etag!==result.etag))throw Error('The BOM workspace could not be revalidated.');
      if(!stopped&&token===sequence){
        retainedBom.delete(request);
        if(result.etag){
          if(retainedBom.size>=3)retainedBom.delete(retainedBom.keys().next().value!);
          retainedBom.set(request,{etag:result.etag,data:result.notModified?prior!.data:result.data});
        }
      }
      return result.notModified?prior!.data:result.data;
    }catch(error){
      retainedBom.clear();throw error;
    }
  }

  async function load(restore:boolean,reuseScreen=false) {
    const token=++sequence,params=new URLSearchParams(location.search),match=route();
    document.body.classList.toggle('finance-project-workspace',Boolean(match));
    const request=match?screenRequest(match,params):'';
    const revalidateBom=!!actor&&match?.[2]==='bom'&&!params.has('traceKey');
    const available=!revalidateBom&&reuseScreen&&request===renderedRequest?rendered:null;
    resetView();
    if(!user){root.innerHTML='<h1>Project Finance</h1>'+empty('Sign in to view project finance','Use your Project Station account to open the projects you can access.')+'<button type="button" class="primary" data-finance-login>Sign in</button>';return;}
    if(!available)root.innerHTML='<p role="status">Loading project finance…</p>';
    try {
      if(!match){
        const {projects}=await api('finance/projects');
        if(stopped||token!==sequence)return;
        if(projects.length===1&&params.get('choose')!=='1'){
          const path='/projects/'+encodeURIComponent(projects[0].id)+'/finance';
          updateHistory({...historyPosition(),index:position},path);return void load(restore);
        }
        root.innerHTML='<div class="fin-heading"><h1>Project Finance</h1><a class="small-btn" href="/#projects">Project Overview</a></div>'+
          (projects.length?'<div class="fin-projects">'+projects.map(project=>sectionPanel(html(project.title),
            '<p class="fin-muted">'+(project.approvedBaselineId?'Approved baseline available':'No approved baseline')+'</p>'+
            financeUrl('/projects/'+encodeURIComponent(project.id)+'/finance','Open Finance Dashboard','project-'+project.id))).join('')+'</div>':
            empty('No finance projects available','Your account has no projects with finance access.'));
      } else {
        dictionaryPromise??=fetch('/finance-dictionary.json').then(response=>{if(!response.ok)throw Error('Metric definitions could not load.');return response.json();});
        const [workspace,dictionary]=await Promise.all([available??(revalidateBom?readBom(request,actor!,token):api(request)),dictionaryPromise]);
        if(stopped||token!==sequence)return;
        glossary=dictionary;rendered=workspace;renderProject(workspace,match,params);
        renderedRequest=screenRequest(match,params);
      }
      if(restore){const target=historyPosition();requestAnimationFrame(()=>{if(!stopped&&token===sequence){let focus=document.getElementById(target?.focus??'');
        if(focus?.matches('#dashboard-compare:disabled'))focus=document.getElementById('fin-filter-version');
        for(let parent=focus?.parentElement;parent;parent=parent.parentElement)if(parent instanceof HTMLDetailsElement)parent.open=true;
        const annual=root.querySelector('.fin-annual-scroll');
        if(annual)annual.scrollLeft=target?.annualScroll??0;
        focus?.focus({preventScroll:true});
        if(target?.focus==='dashboard-compare'&&target.scroll===undefined)focus?.scrollIntoView({block:'nearest'});
        else window.scrollTo(0,target?.scroll??0);}});}
      else window.scrollTo(0,0);
    } catch(error) {
      if(stopped||token!==sequence)return;
      const status=(error as {status?:number}).status;
      root.innerHTML='<h1>'+((status===403||status===404)?'Project unavailable':status===401?'Sign in to Project Finance':'Finance could not load')+'</h1>'+
        '<p class="fin-muted">'+html(status===403||status===404?'This project is outside your finance access.':(error as Error).message)+'</p>'+
        (status===401?'<button class="primary" data-finance-login>Sign in</button>':financeUrl('/finance?choose=1','Switch Project'));
    }
  }

  function renderProject(workspace:Workspace,match:RegExpExecArray,params:URLSearchParams) {
    const projectId=match[1],section=match[2]??'',sourceKey=match[3]??'',baseline=workspace.baseline,current=workspace.current;
    const base='/projects/'+encodeURIComponent(projectId)+'/finance',isComparison=section==='compare';
    const traceView=!!(params.get('traceSide')&&params.get('traceKey'));
    const compareReport=workspace.comparisonReport,fxComparison=workspace.fxComparison,caseChanges=workspace.moduleComparison;
    const active=current??baseline,periods=active?.periods??[],products=active?.productLabels??[];
    const shared=active?.details.draftAccess==='shared';
    const browseOnly=shared&&params.get('financeMode')==='view';
    const editing=!!(shared&&params.get('financeMode')===active?.details.id);
    if(browseOnly)workspace={...workspace,canAdd:false,canEditFx:false,
      inputs:workspace.inputs.map(input=>({...input,canPreview:false}))};
    const forecastPeriods=section==='commercial'&&!sourceKey?(workspace.commercialEntry??workspace.commercialBrowse)?.periods:undefined;
    const filterPeriods=forecastPeriods??caseChanges?.periods??periods;
    const period=filterPeriods.find(p=>p.key===params.get('period'))?.key??'';
    const product=(caseChanges?.products??products).find(p=>p.key===params.get('product'))?.key??'';
    const markets=(workspace.markets??[]).filter(item=>!product||!item.productKey||item.productKey===product);
    const marketApplies=!section||section==='commercial'||section==='bom';
    const market=marketApplies?(markets.find(item=>item.key===params.get('market'))?.key??
      caseChanges?.markets.find(item=>item.key===params.get('market'))?.key??''):'';
    const marketOptions=market&&!markets.some(item=>item.key===market)?[...markets,...caseChanges?.markets.filter(item=>item.key===market)??[]]:markets;
    const effectiveModule=supportedModule[section],businessSection=['commercial','bom','factory'].includes(effectiveModule);
    const isOperations=section==='operations';
    if(isOperations&&params.has('opsSample')){
      if(!params.has('opsView'))params.set('opsView',params.get('opsSample')==='assets'?'assets':'labor');
      params.delete('opsSample');
    }
    const requestedOpsView=params.get('opsView');
    const manufacturingHome=isOperations&&!sourceKey&&!traceView&&requestedOpsView!=='details'&&!!workspace.operationYears&&!!workspace.operationOverview;
    const opsView:OperationsView=requestedOpsView==='annual'?'annual':'stations';
    if(isOperations&&requestedOpsView==='routes')params.set('opsView','stations');
    const isFactory=section==='factory-costs';
    const isEngineering=section==='engineering',requestedEngineeringView=params.get('engineeringView');
    const engineeringView:EngineeringView=requestedEngineeringView==='records'||requestedEngineeringView==='validation-hours'?
      requestedEngineeringView:'packages';
    const engineeringPackage=params.get('engineeringPackage')??'';
    const validationSpec=params.get('validationSpec')??'';
    const isPrototype=section==='prototypes',requestedPrototypeView=params.get('prototypeView');
    const prototypeView:PrototypeView=requestedPrototypeView==='delivery'||requestedPrototypeView==='records'?requestedPrototypeView:'quotes';
    const prototypeGroup=params.get('prototypeGroup')??'';
    const isValidation=section==='validation',requestedValidationView=params.get('validationView');
    const validationView:ValidationView=requestedValidationView==='coverage'||requestedValidationView==='records'?requestedValidationView:'packages';
    const validationGroup=params.get('validationGroup')??'',requestedValidationPhase=params.get('validationPhase');
    const validationPhase=requestedValidationPhase==='europe-dv'||requestedValidationPhase==='china-dv'||requestedValidationPhase==='china-pv'||
      requestedValidationPhase==='other'?requestedValidationPhase:null;
    const requestedFactoryView=params.get('factoryView');
    const factoryView:FactoryView=requestedFactoryView==='annual'||requestedFactoryView==='inputs'||requestedFactoryView==='breakdown'?
      requestedFactoryView:params.has('part')||sourceKey?'inputs':'breakdown';
    const factoryField=workspace.factoryCosts.find(row=>row.field===params.get('factoryCost'))?.field??'';
    const businessType=businessSection?effectiveModule as 'commercial'|'bom'|'factory':null;
    if(!traceView&&!isComparison)for(const [key,value] of [['baseline',baseline?.details.id],['version',current?.details.id],['period',period],['product',product],['market',market]] as const) {
      if(key==='market'&&!marketApplies)continue;
      if(key==='baseline'&&!baseline)params.set(key,'none');
      else if(value)params.set(key,value);else params.delete(key);
    }
    if(isComparison&&compareReport){
      params.set('from',compareReport.before.id);params.set('to',compareReport.after.id);
      params.set('baseline',compareReport.before.id);params.set('version',compareReport.after.id);
      if(compareReport.cutoff)params.set('cutoff',compareReport.cutoff);else params.delete('cutoff');
      if(compareReport.product)params.set('compareProduct',compareReport.product);else params.delete('compareProduct');
    }
    const routeParams=()=>{
      const target=new URLSearchParams(params);
      for(const key of traceParameters)target.delete(key);
      return target;
    };
    const link:FinanceLink=(route='')=>{
      const target=routeParams();
      if(route.split('/')[0]!=='commercial')target.delete('salesView');
      if(route.split('/')[0]!=='bom')target.delete('bomView');
      if(route.split('/')[0]!=='operations')target.delete('opsView');
      if(route.split('/')[0]!=='investment')for(const name of equipmentParameters)target.delete(name);
      if(route.split('/')[0]!=='factory-costs')for(const name of ['factoryCost','factoryView'])target.delete(name);
      if(route.split('/')[0]!=='engineering')for(const name of ['engineeringView','engineeringPackage','validationSpec'])target.delete(name);
      if(route.split('/')[0]!=='prototypes')for(const name of ['prototypeView','prototypeGroup'])target.delete(name);
      if(route.split('/')[0]!=='validation')for(const name of ['validationView','validationGroup','validationPhase'])target.delete(name);
      if(route.split('/')[0]!=='returns')for(const name of ['returnDetail','basis'])target.delete(name);
      if(route.split('/')[0]!=='budget')target.delete('budgetView');
      if(route==='compare'&&!isComparison){
        target.set('from',target.get('baseline')??'none');
        if(target.has('version'))target.set('to',target.get('version')!);else target.delete('to');
        if(period)target.set('cutoff',period);else target.delete('cutoff');
        if(product)target.set('compareProduct',product);else target.delete('compareProduct');
      }
      return base+(route?'/'+route:'')+(target.size?'?'+target:'');
    };
    const operations=section==='operations'?workspace.operations:null;
    const development=workspace.development;
    const capital=workspace.capital,isReturns=section==='returns',requestedReturnView=params.get('returnDetail');
    const returnView:ReturnView=params.get('basis')==='full'&&!capital?.cashOnly?'full':
      requestedReturnView==='working-capital'||requestedReturnView==='irr'||requestedReturnView==='funding'||requestedReturnView==='period'||
      requestedReturnView==='sources'?requestedReturnView:'cash';
    const isInvestment=section==='investment',requestedInvestmentView=params.get('view');
    const investmentView=requestedInvestmentView==='items'||requestedInvestmentView==='cash'||requestedInvestmentView==='records'?
      requestedInvestmentView:'allocation';
    const equipmentView=isInvestment&&investmentView==='items';
    const investmentCashDetail=isInvestment&&investmentView==='cash'&&params.has('cashDetail')&&!!product;
    const isBudget=section==='budget',budgetExecution=workspace.budget;
    const requestedBudgetView=params.get('budgetView')??'';
    const budgetView:BudgetView=Object.hasOwn(budgetViews,requestedBudgetView)?requestedBudgetView as BudgetView:'allocations';
    const capitalLink=(module:string,key='',changes:Record<string,string|null>={})=>{
      const next=routeParams();
      if(module!=='commercial')next.delete('salesView');
      if(module!=='bom')next.delete('bomView');
      if(module!=='operations')next.delete('opsView');
      if(module!=='investment')for(const name of equipmentParameters)next.delete(name);
      if(module!=='factory-costs')for(const name of ['factoryCost','factoryView'])next.delete(name);
      if(module!=='engineering')for(const name of ['engineeringView','engineeringPackage','validationSpec'])next.delete(name);
      if(module!=='prototypes')for(const name of ['prototypeView','prototypeGroup'])next.delete(name);
      if(module!=='validation')for(const name of ['validationView','validationGroup','validationPhase'])next.delete(name);
      if(module!=='returns')for(const name of ['returnDetail','basis'])next.delete(name);
      if(module!=='budget')next.delete('budgetView');
      for(const [name,value] of Object.entries(changes))if(value)next.set(name,value);else next.delete(name);
      return base+'/'+module+(key?'/'+key:'')+(next.size?'?'+next:'');
    };
    const budgetViewLink=(view:BudgetView,id?:string)=>capitalLink('budget','',{
      budgetView:view==='allocations'?null:view,...(id?{version:id}:{})
    });
    const budgetLink=(key='',periodKey=period,productKey=product)=>capitalLink('budget',key,{
      budgetView:budgetView==='allocations'?null:budgetView,period:periodKey,product:productKey
    });
    const developmentModule=section as DevelopmentModule;
    const developmentLink=(module:DevelopmentModule,key?:string,changes?:Record<string,string|null>)=>
      isEngineering||isPrototype||isValidation||changes?capitalLink(module,key,changes):link(module+(key?'/'+key:''));
    const operationScope=operations?.find(scope=>scope.productKey===product||scope.records.some(record=>record.key===sourceKey))??
      (operations?.length===1?operations[0]:null);
    const operationsLink=(scope:{productKey:string;period:string},source='',view:OperationsView='stations')=>
      capitalLink('operations',source,{product:scope.productKey,period:scope.period,opsView:view,market:null});
    const isDraft=shared&&!browseOnly;
    const draftState=workspace.sharedDraft;
    const draftTarget=draftState.version;
    const draftParent=draftState.parent;
    const draftLabel=(version:typeof workspace.versions[number])=>version.draftAccess==='legacy_review'?'Legacy draft · Read-only':
      version.draftAccess==='history'?'Historical draft · Read-only':version.draftAccess==='shared'?'Shared draft':'Approved Case';
    const developmentForm=development?developmentEditor(development,developmentModule,sourceKey,periods,products,period,product,workspace.developmentRights,isDraft):undefined;
    const capitalForm=capital?capitalEditor(capital,section,sourceKey,periods,products,period,product,workspace.capitalRights,isDraft)??
      (isReturns?editReceivableTerms(capital,sourceKey,periods,products,period,product,isDraft&&workspace.capitalRights.returns):undefined):undefined;
    const budgetForm=budgetExecution?budgetEditor(budgetExecution,sourceKey,periods,products,period,product,workspace.currencies,
      active!.currency,workspace.budgetRights,isDraft):undefined;
    const operation=budgetForm??capitalForm??developmentForm??(operationScope?operationsEditor(operationScope,sourceKey,workspace.canOperate,workspace.canCalibrate,isDraft):undefined);
    const routeSource=operationScope?.records.some(row=>row.key===sourceKey);
    const manufacturing=operations&&workspace.operationOverview?operationsPage(operations,operationsLink,{
      source:sourceKey,view:opsView,periodLabel:periods.find(item=>item.key===workspace.operationPeriod)?.label??'',
      overview:workspace.operationOverview,versionLabel:draftLabel(active!.details),
      assets:workspace.operationCapital?.assets??[],
      periods,canOperate:workspace.canOperate,canCalibrate:workspace.canCalibrate,draft:isDraft,dictionary:glossary,
      linkedAssets:(scope,line)=>workspace.operationAssets.filter(row=>row.line===line&&row.products.includes(scope.productKey)).map(asset=>({
        title:asset.title,href:capitalLink('investment',asset.key,{view:'items',product:scope.productKey,period:null})
      }))
    }):null;
    const developmentSource=development?.rows.some(row=>row.key===sourceKey||
      (isEngineering||isPrototype||isValidation)&&['edit-'+row.key,'actual-'+row.key].includes(sourceKey))||
      development?.commitments.some(row=>[row.key,'edit-'+row.key].includes(sourceKey))||
      development?.legacyFixtures.some(row=>row.key===sourceKey);
    const engineering=isEngineering&&development?engineeringPage(development,{
      source:sourceKey,view:engineeringView,workPackage:engineeringPackage,specification:validationSpec,period,product
    },developmentLink,periods,products,workspace.developmentRights,isDraft,glossary):null;
    const prototype=isPrototype&&development?prototypePage(development,{
      source:sourceKey,view:prototypeView,group:prototypeGroup,period,product
    },developmentLink,periods,products,workspace.developmentRights,isDraft,glossary):null;
    const validation=isValidation&&development?validationPage(development,{
      source:sourceKey,view:validationView,group:validationGroup,phase:validationPhase,period,product
    },developmentLink,periods,products,workspace.developmentRights,isDraft,glossary):null;
    const capitalSource=capital?.rows.some(row=>row.key===sourceKey||isReturns&&'edit-'+row.key===sourceKey)||
      (isReturns&&capital&&[...capital.receivableTerms.shared,...capital.receivableTerms.assignments].some(row=>[row.key,'edit-'+row.key].includes(sourceKey)))||
      capital?.archiveRows.some(row=>row.key===sourceKey)||
      capital?.toolingQuotes.some(row=>row.key===sourceKey)||isInvestment&&capital?.assets.some(row=>'edit-'+row.key===sourceKey);
    const investment=isInvestment&&capital?investmentPage(capital,sourceKey,capitalLink,periods,products,workspace.capitalRights,isDraft,glossary,params):null;
    updateHistory({...historyPosition(),index:position},params.has('traceKey')?location.pathname+'?'+params:link([section,sourceKey].filter(Boolean).join('/')));
    const labelPeriod=(key:string)=>(caseChanges?.periods??periods).find(item=>item.key===key)?.label??key;
    const labelProduct=(key:string)=>(caseChanges?.products??products).find(item=>item.key===key)?.label??key;
    const labelMarket=(key:string|null)=>key?workspace.markets.find(item=>item.key===key)?.label??key:'All markets';
    const thousandsCurrency=section?undefined:active?.currency;
    const side=(value:CalculationOutput|ScreenMetric|undefined,version:'baseline'|'current',stackUnit=false)=>{
      if(value)displayedOutputs.set(version+':'+value.id,value);
      return amountCell(value,false,version==='baseline'?'No baseline':'No forecast',stackUnit,thousandsCurrency)+trace(value,version);
    };
    const scopedDifference=product?workspace.comparison?.products[product]:workspace.comparison;
    const rowIndex=periods.findIndex(item=>item.key===period);
    const reportMetric=(data:FinanceReport|null,key:string)=>{
      const scoped=scopeFor(data,product),row=rowFor(data,product,period);
      if(period&&key==='revenue')return row?.reported_revenue;
      if(period&&['cqa.mpbitri','full_cost_management_profit'].includes(key))return row?.reported_profit;
      return scoped?.metrics[key];
    };
    const metricDelta=(key:string)=>period&&['revenue','cqa.mpbitri'].includes(key)?
      scopedDifference?.periodic[rowIndex]?.[key==='revenue'?'reported_revenue':'reported_profit']:scopedDifference?.metrics[key];
    const dashboardVersion=current?'current':'baseline';
    const returns=isReturns&&capital&&active?returnsPage(capital,{view:returnView,source:sourceKey,period,version:active.details.name},
      capitalLink,periods,products,workspace.capitalRights.returns&&isDraft,glossary,metric=>{
        if(metric)displayedOutputs.set(dashboardVersion+':'+metric.id,metric);
        return trace(metric??undefined,dashboardVersion);
      },workspace.returnChecks,workspace.returnControls):null;
    const cashOnly=active?.model==='cash_series';
    const isCommercial=section==='commercial';
    const isPurchasing=section==='bom';
    const requestedBomView=params.get('bomView');
    const bomView:PurchasingView=requestedBomView==='markets'||requestedBomView==='annual'||requestedBomView==='inputs'||requestedBomView==='parts'?
      requestedBomView:sourceKey==='new'?'inputs':market||sourceKey||params.has('part')?'parts':'markets';
    const bomHome=isPurchasing&&!sourceKey&&
      (requestedBomView==='overview'||!requestedBomView&&!params.has('market')&&!params.has('part')&&!params.has('rows'))&&workspace.bom;
    const requestedView=params.get('salesView');
    const salesView:CommercialView=requestedView==='inputs'||requestedView==='markets'||requestedView==='quotes'||requestedView==='products'?
      requestedView:params.has('part')||params.has('rows')?'inputs':period?'quotes':'products';
    const bomNavigation=isPurchasing&&!bomHome&&!sourceKey&&active?'<nav class="fin-tabs fin-sales-nav" aria-label="Purchasing views">'+
      ([['markets','Market BOMs'],['parts','Parts & suppliers'],['annual','Annual material cost'],['inputs','Source inputs']] as const).map(([view,label])=>{
        const href=capitalLink('bom','',{bomView:view,part:null,rows:null,...(view==='markets'||view==='annual'?{market:null}:{})});
        return '<a data-finance-nav id="fin-bom-'+view+'" href="'+html(href)+'"'+(bomView===view?' aria-current="page"':'')+'>'+html(label)+'</a>';
      }).join('')+'</nav>':'';
    const managementKey=['cqa.mpbitri','full_cost_management_profit','operating_profit']
      .find(key=>scopeFor(active,product)?.metrics[key])??'operating_profit';
    const profitTitle=managementKey==='operating_profit'?'Operating profit':'Full-cost management profit';
    const dashboardScope=period?labelPeriod(period):'Full horizon';
    const caseComparison=!section&&baseline&&current?{
      before:baseline,after:current,comparable:!!workspace.comparison?.compatible&&baseline.model===current.model
    }:null;
    const dashboardDelta=(key:string)=>caseComparison?.comparable
      ?period&&['revenue','cqa.mpbitri','full_cost_management_profit'].includes(key)
        ?scopedDifference?.periodic[rowIndex]?.[key==='revenue'?'reported_revenue':'reported_profit']
        :scopedDifference?.metrics[key]
      :undefined;
    const deltaLabel=(delta:Parameters<typeof amountText>[0],key:string)=>{
      if(delta?.value==null)return '<span class="fin-muted">Unavailable</span>';
      const value=Number(delta.value);
      const favorable=value>0!==['total_cost','peak_funding_requirement'].includes(key);
      return '<span'+(value?' class="'+(favorable?'fin-favorable':'fin-unfavorable')+'"':'')+'>Δ '+html(amountText(delta,true,thousandsCurrency))+'</span>';
    };
    const reviewCaseSources=async(button:HTMLButtonElement)=>{
      if(!caseComparison)return;
      const {before,after}=caseComparison,key=button.dataset.caseMetric!;
      const original=[reportMetric(before,key),reportMetric(after,key)] as const;
      const native=[workspace.dashboardComparison?.nativeBaseline,workspace.dashboardComparison?.nativeCurrent];
      const values=original.map((metric,i)=>metric?.status==='missing_fx'?reportMetric(native[i]??null,key)??metric:metric);
      const delta=dashboardDelta(key);
      const dialog=sourceDialog(button,metricLabel(glossary,key)+' · Version comparison',
        table(['Version','Value'],[before,after].map((version,i)=>
          '<tr><th scope="row">'+html(version.details.name)+'</th><td>'+amountCell(values[i])+'</td></tr>').join('')+
        '<tr><th scope="row">Change</th><td>'+deltaLabel(delta,key)+'</td></tr>')+
        '<h3>Changed inputs</h3><div role="status">Loading sources…</div>');
      const content=dialog.querySelector<HTMLElement>('[role=status]')!;
      try{
        const [a,b]=await Promise.all([before,after].map((report,i)=>
          original[i]?loadSources(projectId,report,original[i],'dashboard'):null));
        if(!dialog.open||!dialog.isConnected)return;
        const evidence=(response:SourceEvidence|null)=>new Map(response?.inputs.map(input=>{
          const cell=[input.sheet,input.cell].filter(Boolean).join('!');
          const reference=input.sourceKey?response.references?.[input.sourceKey]:undefined;
          const source=[...new Set([cell,reference].filter(Boolean))].join(' · ');
          const field=input.inputKey?response.fields?.[input.inputKey]:undefined;
          return [input.id,{input,reference:source||input.sourceKey,field,location:response.locations?.[input.id]}];
        }));
        const left=evidence(a),right=evidence(b);
        const inputText=(item:ReturnType<typeof left.get>)=>item
          ?(item.input.value===null?'Data missing':item.input.value.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')+' '+item.input.unit)+
            (item.reference?' · '+item.reference:'')
          :'—';
        const rows=[...new Set([...left.keys(),...right.keys()])].flatMap(id=>{
          const old=left.get(id),next=right.get(id),entry=(next??old)!;
          if(JSON.stringify(old)===JSON.stringify(next))return [];
          const label=entry.field?definition(glossary,entry.field)?.en??entry.input.role:entry.input.role;
          const detail=entry.location?comparisonLink(comparisonTraceUrl(base,params,entry.location,next?'after':'before',
            (next?after:before).details.revision,window.location.pathname+window.location.search),
          'View source','dashboard-change-input-'+encodeURIComponent(id),button.id):'';
          return ['<tr><th scope="row">'+html(label)+'<small class="fin-state">'+
            html(entry.input.periods.map(period=>after.periods.find(item=>item.key===period)?.label??
              before.periods.find(item=>item.key===period)?.label??period).join(', '))+'</small>'+detail+'</th><td>'+
            html(inputText(old))+'</td><td>'+html(inputText(next))+'</td></tr>'];
        });
        content.innerHTML=rows.length?table(['Input',html(before.details.name),html(after.details.name)],rows.join('')):
          '<p class="fin-muted">No changes were found in the tracked inputs for this metric.</p>';
      }catch(error){if(dialog.open&&dialog.isConnected)content.textContent=(error as Error).message;}
    };
    const cards=()=>{
      const metrics=[
        ...(!cashOnly?[
          {key:'revenue',title:'Revenue',route:'commercial',scope:dashboardScope},
          {key:managementKey,title:profitTitle,route:'operations',scope:managementKey==='operating_profit'?'Full horizon':dashboardScope}
        ]:[]),
        {key:'npv',title:'Net present value',route:'returns',scope:'Full horizon'},
        {key:'peak_funding_requirement',title:'Peak funding requirement',route:'returns',scope:'Full horizon'}
      ];
      return '<div class="fin-metrics fin-overview-metrics" aria-label="Key financial metrics">'+metrics.map(({key,title,route,scope})=>
        '<section class="fin-metric"><div class="fin-metric-label">'+financeUrl(link(route),title,'metric-'+(key===managementKey?'operating_profit':key))+help(glossary,key)+
        '</div><div class="fin-summary-value">'+side(reportMetric(active,key),dashboardVersion,true)+'</div><small class="fin-state">'+html(scope)+'</small>'+
        (caseComparison?'<button class="fin-link fin-case-delta" type="button" id="fin-case-'+key+'" data-case-metric="'+key+
          '" aria-label="'+html(title+' change versus '+caseComparison.before.details.name+', view sources')+'">'+
          deltaLabel(dashboardDelta(key),key)+' <span class="fin-muted">vs '+html(caseComparison.before.details.name)+'</span></button>':'')+'</section>'
      ).join('')+'</div>';
    };
    const comparison=()=>{
      if(!baseline||!current)return empty('Version Comparison','Select a baseline and a forecast to see changes.');
      if(!workspace.comparison?.compatible)return empty('Version Comparison','The selected versions have incompatible calculation scopes.');
      const keys=['revenue','total_cost','operating_profit','operating_margin','cqa.mpbitri','npv','irr','payback_period','peak_funding_requirement'];
      return sectionPanel('Version Comparison',table(['Metric','Baseline','Forecast','Change'],keys.filter(key=>reportMetric(baseline,key)||reportMetric(current,key)).map(key=>
        '<tr><th scope="row">'+metricLabel(glossary,key)+'</th><td>'+amountCell(reportMetric(baseline,key),false,undefined,false,baseline.currency)+
        '</td><td>'+amountCell(reportMetric(current,key),false,undefined,false,current.currency)+
        '</td><td>'+varianceCell(metricDelta(key),key,undefined,thousandsCurrency)+'</td></tr>').join('')));
    };
    const budget=()=>{
      const keys=[...budgetKeys,...['draft_cost','recorded_payments','unpaid_confirmed'].filter(key=>baseline?.budget[key]||current?.budget[key])];
      return sectionPanel('Budget Execution <small>· Project total</small>',table(['Metric','Baseline','Forecast','Change'],keys.map(key=>
        '<tr><th scope="row">'+metricLabel(glossary,key)+'</th><td>'+side(baseline?.budget[key],'baseline')+'</td><td>'+side(current?.budget[key],'current')+
        '</td><td>'+varianceCell(workspace.comparison?.budget[key],key)+'</td></tr>').join('')),section?'':financeUrl(link('budget'),'Open budget'));
    };
    const chartPeriods=caseComparison?[...new Map([...caseComparison.before.periods,...periods].map(item=>[item.key,item])).values()]
      .sort((a,b)=>a.ordinal-b.ordinal):section?periods.slice(0,period?rowIndex+1:undefined):periods;
    const cashMeasures=[['cash_flow','Period cash flow'],['cumulative_cash','Cumulative cash flow']] as const;
    const cashSeries:{name:string;report:FinanceReport|null;key:string;bars:boolean;reference?:boolean}[]=caseComparison?cashMeasures.flatMap(([key,label])=>[
      {name:caseComparison.before.details.name+' · '+label,report:caseComparison.before,key,bars:key==='cash_flow',reference:true},
      {name:caseComparison.after.details.name+' · '+label,report:caseComparison.after,key,bars:key==='cash_flow',reference:false}
    ]):section?[
      {name:'Baseline',report:baseline,key:'cumulative_cash',bars:false},{name:'Forecast',report:current,key:'cumulative_cash',bars:false}
    ]:[
      {name:'Period cash flow',report:active,key:'cash_flow',bars:true},{name:'Cumulative cash flow',report:active,key:'cumulative_cash',bars:false}
    ];
    const series=cashSeries.map(({name,report,key,bars,reference})=>({name,bars,reference,values:chartPeriods.map(p=>{
      const value=report?.currency===active?.currency?rowFor(report,product,p.key)?.[key]?.value:null;
      return value==null?null:Number(value);
    })}));
    const chartValues=(key:string,measure:string)=>{
      const shownBefore=rowFor(baseline,product,key)?.[measure],shownAfter=rowFor(current,product,key)?.[measure];
      const native=workspace.dashboardComparison;
      const before=shownBefore?.status==='missing_fx'?rowFor(native?.nativeBaseline??null,product,key)?.[measure]??shownBefore:shownBefore;
      const after=shownAfter?.status==='missing_fx'?rowFor(native?.nativeCurrent??null,product,key)?.[measure]??shownAfter:shownAfter;
      const index=periods.findIndex(item=>item.key===key);
      return [before,after,caseComparison?.comparable?scopedDifference?.periodic[index]?.[measure]:undefined] as const;
    };
    const periodChange=(key:string)=>!baseline?.periods.some(item=>item.key===key)?'Added':
      !current?.periods.some(item=>item.key===key)?'Removed':'';
    const periodDetail=()=>table(['Period','Cash measure',html(baseline?.details.name),html(current?.details.name),'Change'],
      chartPeriods.map(({key,label})=>cashMeasures.map(([measure,title],i)=>
        '<tr>'+(i===0?'<th scope="rowgroup" rowspan="2">'+html(label)+
          (periodChange(key)?'<small class="fin-state">'+periodChange(key)+'</small>':'')+'</th>':'')+
        '<th scope="row">'+title+'</th>'+chartValues(key,measure).map((amount,j)=>'<td>'+
          (amount?amountCell(amount,j===2):'—')+'</td>').join('')+'</tr>').join('')).join(''));
    const focusReturns=scopeFor(active,product)?.metrics;
    const hasCashValues=series.some(item=>item.values.some(value=>value!==null));
    const peakPeriod=focusReturns?.peak_funding_requirement?.details.firstPeriod;
    const recoveryPeriod=focusReturns?.payback_period?.details.recoveryPeriod;
    const recoverySummary=(report:FinanceReport)=>{
      const returns=scopeFor(report,product)?.metrics;
      const peak=returns?.peak_funding_requirement?.details.firstPeriod;
      const recovery=returns?.payback_period?.details.recoveryPeriod;
      const year=(key:unknown)=>typeof key==='string'?report.periods.find(item=>item.key===key)?.label??key:'—';
      return '<p class="fin-muted fin-case-recovery">'+html(report.details.name)+
        ' · First recovery: '+html(year(recovery))+' · Payback: '+html(amountText(returns?.payback_period))+
        (typeof peak==='string'?' · Peak funding: '+html(year(peak)):'')+
        (returns?.irr?.status==='ok'?' · IRR: '+html(amountText(returns.irr)):'')+'</p>';
    };
    const chart=()=>sectionPanel((section?'Cumulative Cash Flow':'Cash flow and payback')+' '+help(glossary,'cumulative_cash'),
      (hasCashValues?
      '<div class="fin-chart"><div class="fin-chart-legend">'+series.map((item,index)=>caseComparison||item.values.some(v=>v!==null)?
        '<span class="fin-series-'+(caseComparison?item.reference?0:1:index)+(item.bars?item.reference?' fin-series-reference-bars':' fin-series-bars':'')+'">'+html(item.name)+'</span>':'').join('')+
      '<span>'+html(active?.currency)+'</span></div><canvas role="img"></canvas>'+
      (caseComparison?'<div class="fin-case-chart-tip" aria-hidden="true" hidden></div>':'')+'</div>':
      '<p class="fin-muted">No cumulative cash flow is available for this scope.</p>')+
      (caseComparison?'<p class="fin-muted">Full horizon</p>'+recoverySummary(caseComparison.before)+recoverySummary(caseComparison.after)+
        '<details class="fin-case-periods"><summary>Period values</summary></details>':
      hasCashValues?'<p class="fin-muted">'+html(current?'Forecast':'Baseline')+' · Full horizon'+
      (typeof peakPeriod==='string'?' · Peak funding: '+html(labelPeriod(peakPeriod)):'')+
      (typeof recoveryPeriod==='string'?' · First recovery: '+html(labelPeriod(recoveryPeriod)):'')+
      (!section?' · Payback: '+amountCell(focusReturns?.payback_period)+
        (focusReturns?.irr?.status==='ok'?' · IRR: '+amountCell(focusReturns.irr):''):'')+'</p>':''),section?'':financeUrl(link('returns'),'Open returns'));
    const productContribution=()=>{
      const removed=caseComparison?.before.productLabels.filter(item=>!products.some(current=>current.key===item.key))??[];
      const rows=[...products,...removed].filter(item=>!product||item.key===product);
      if(cashOnly||!rows.length)return '';
      const marginText=(revenue:Parameters<typeof amountText>[0],profit:Parameters<typeof amountText>[0])=>
        revenue?.value&&profit?.value!=null&&Number(revenue.value)>0
          ?new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:2}).format(Number(profit.value)/Number(revenue.value)):'—';
      return sectionPanel('Product contribution <small>· Full horizon</small>','<div class="fin-product-contribution">'+table(['Product','Revenue','Total cost',profitTitle,'Margin'],rows.map(item=>{
        const values=scopeFor(active,item.key)?.metrics,revenue=values?.revenue,profit=values?.[managementKey];
        const margin=marginText(revenue,profit);
        const before=scopeFor(baseline,item.key),after=scopeFor(current,item.key);
        const movement=caseComparison?before?after?'':'Removed':'Added':'';
        const deltas=caseComparison?.comparable?workspace.comparison?.products[item.key]?.metrics:undefined;
        const baselineValues=before?.metrics,nativeBefore=scopeFor(workspace.dashboardComparison?.nativeBaseline??null,item.key)?.metrics;
        const baselineValue=(key:string)=>baselineValues?.[key]?.status==='missing_fx'
          ?nativeBefore?.[key]??baselineValues[key]:baselineValues?.[key];
        const reference=(text:string)=>caseComparison&&before&&(!caseComparison.comparable||movement==='Removed')
          ?'<small class="fin-case-delta fin-muted">'+html(caseComparison.before.details.name+' · '+text)+'</small>':'';
        const line=(delta:Parameters<typeof amountText>[0],key:string)=>caseComparison&&!movement?
          '<small class="fin-case-delta">'+deltaLabel(delta,key)+'</small>':'';
        return '<tr><th scope="row">'+(movement==='Removed'?html(item.label):
          financeUrl(capitalLink('commercial','',{product:item.key,market:null,salesView:'products'}),item.label,'dashboard-product-'+item.key))+
          (movement?'<small class="fin-state">'+movement+'</small>':'')+'</th>'+
          ([[revenue,'revenue'],[values?.total_cost,'total_cost'],[profit,managementKey]] as const).map(([value,key])=>
            '<td>'+side(value,dashboardVersion)+reference(amountText(baselineValue(key)))+line(deltas?.[key],key)+'</td>').join('')+
          '<td>'+html(margin)+reference(marginText(baselineValue('revenue'),baselineValue(managementKey)))+
          line(workspace.dashboardComparison?.marginChanges[item.key],'margin')+'</td></tr>';
      }).join(''))+'</div>');
    };
    const reviewItems=()=>{
      const operating=reportMetric(active,'operating_profit'),irr=focusReturns?.irr;
      const draftBudget=Number(active?.budget.draft_allocation?.value)>0?active?.budget.draft_allocation:active?.budget.draft_cost;
      return [
        ...(irr&&irr.status!=='ok'?[{text:'Review IRR',metric:irr,route:'returns',id:'metric-irr'}]:[]),
        ...(!cashOnly&&operating?.status==='pending_finance'?[{text:'Confirm operating profit definition',metric:operating,route:'operations',id:'dashboard-profit-review'}]:[]),
        ...(Number(draftBudget?.value)>0?[{text:'Review draft budget',metric:draftBudget,route:'budget',id:'dashboard-budget-review'}]:[])
      ];
    };
    const dashboard=()=>{
      const items=reviewItems();
      return (cashOnly?'<p class="fin-muted">Cash-flow reconciliation version. The forecast supplies cash and return metrics.</p>':'')+
        (caseComparison&&!caseComparison.comparable?'<p class="fin-muted">The selected versions use different reporting scopes or calculation bases. Comparable changes are unavailable.</p>':'')+
        (workspace.displayFxMissing?'<p class="fin-muted">A display exchange rate is missing for some values.'+
          (caseComparison?' The comparison details show native amounts where available.':'')+'</p>':'')+cards()+
        '<div class="fin-analysis'+(items.length?'':' fin-analysis-single')+'">'+chart()+(items.length?
          sectionPanel('Needs review','<ul class="fin-review-list">'+items.map(item=>'<li>'+
            financeUrl(item.id==='metric-irr'?capitalLink('returns','',{returnDetail:'irr'}):link(item.route),item.text,item.id)+
             ' '+amountCell(item.metric,false,undefined,false,thousandsCurrency)+'</li>').join('')+'</ul>'):'')+'</div>'+productContribution();
    };
    const reportHome=isComparison?reportOverviewUrl(base,params,compareReport,historyPosition()?.overview?.url):null;
    const sectionLink=(key:string,title:string,id:string,number?:number)=>
      '<a id="'+id+'" data-finance-nav'+(!key&&reportHome?' data-finance-back-overview':'')+' href="'+html(!key&&reportHome?reportHome:key==='investment'?capitalLink(key,'',{
        view:null,assetSearch:null,assetCategory:null,assetStatus:null,assetSupplier:null,cashDetail:null
      }):key==='commercial'?
        capitalLink(key,'',{salesView:params.has('market')?'markets':'products',part:null,rows:null}):key==='bom'?
        capitalLink(key,'',{bomView:'overview',part:null,rows:null}):key==='factory-costs'?
        capitalLink(key,'',{factoryView:'breakdown',factoryCost:null,part:null,rows:null}):key==='engineering'?
        capitalLink(key,'',{engineeringView:'packages',engineeringPackage:null,validationSpec:null}):key==='prototypes'?
        capitalLink(key,'',{prototypeView:null,prototypeGroup:null}):key==='validation'?
        capitalLink(key,'',{validationView:null,validationGroup:null,validationPhase:null}):key==='returns'?
        capitalLink(key,'',{returnDetail:null,basis:null}):key==='budget'?
        capitalLink(key,'',{budgetView:null}):link(key))+'"'+
      (section===key?' aria-current="page"':!key&&reportHome?' aria-current="location"':'')+'>'+
      (number?'<span class="fin-section-number" aria-hidden="true">'+String(number).padStart(2,'0')+'</span>':'')+html(title)+'</a>';
    const navigation='<nav class="fin-sections" aria-label="Finance sections">'+
      sectionLink('','Project Finance Overview','fin-dashboard')+
      moduleGroups.map((group,index)=>'<div class="fin-section-group" role="group" aria-labelledby="fin-group-'+index+'">'+
        '<div class="fin-group-title" id="fin-group-'+index+'">'+html(group.title)+'</div>'+
        group.modules.map(module=>sectionLink(module[0],module[3]??module[1],'module-'+module[0],modules.indexOf(module)+1)).join('')+'</div>').join('')+
      '</nav>';
    const context='<div class="fin-context"><span>Approved baseline · <strong>'+html(workspace.versions.find(v=>v.id===workspace.approvedBaselineId)?.name??'None')+
      '</strong></span><span>Current forecast · <strong>'+html(workspace.versions.find(v=>v.id===workspace.currentVersionId)?.name??'None')+
      '</strong></span><span>Viewed as of · <strong>'+html(active?.asOf??'—')+'</strong></span><span>Currency · <strong>'+html(active?.currency??'—')+'</strong></span></div>';
    const referenceOptions=[{key:'none',label:'No comparison'},...workspace.versions.filter(v=>v.status==='frozen'&&v.id!==current?.details.id)
      .map(v=>({key:v.id,label:v.name}))];
    const baselineSelect='<label for="fin-filter-baseline">Compare with<select id="fin-filter-baseline" data-filter-key="baseline">'+
      referenceOptions.map(({key,label})=>'<option value="'+html(key)+'"'+(key===(baseline?.details.id??'none')?' selected':'')+'>'+html(label)+'</option>').join('')+'</select></label>';
    const versionFilter='<label for="fin-filter-version">'+(section?'Forecast version':'Current version')+'<select id="fin-filter-version" data-filter-key="version">'+options(workspace.versions.map(v=>({key:v.id,label:v.name+(v.status==='draft'?' · '+draftLabel(v):'')})),current?.details.id??'','Use current forecast')+'</select></label>'+
      (section&&!isComparison&&!bomHome?baselineSelect:'');
    const reportEntry=caseComparison&&caseComparison.before.details.id!==caseComparison.after.details.id
      ?'<a class="small-btn" id="dashboard-compare" data-finance-nav data-finance-comparison href="'+html(link('compare'))+'">Full version comparison</a>'
      :'<button class="small-btn" id="dashboard-compare" type="button" disabled>Full version comparison</button>';
    const periodFilter='<label>Period<select id="fin-filter-period" data-filter-key="period">'+options(filterPeriods,period,
      isOperations||isFactory?'Default period':'All periods')+'</select></label>';
    const productFilter='<label>Product<select id="fin-filter-product" data-filter-key="product">'+options(caseChanges?.products??products,product,'All products')+'</select></label>';
    const marketFilter=businessSection&&effectiveModule!=='factory'?'<label>Market<select id="fin-filter-market" data-filter-key="market">'+options(marketOptions,market,'All markets')+'</select></label>':'';
    const salesForecast=isCommercial&&!sourceKey;
    const bomForecast=isPurchasing&&!sourceKey&&(bomHome||bomView==='markets'||bomView==='annual');
    const opsOverview=isOperations&&!sourceKey;
    const factoryLanding=isFactory&&!sourceKey&&factoryView!=='inputs'&&!factoryField;
    const engineeringLanding=isEngineering&&!sourceKey&&engineeringView!=='records';
    const engineeringNavigation=isEngineering&&!sourceKey&&!engineeringPackage&&!validationSpec&&active?
      '<nav class="fin-tabs fin-sales-nav fin-engineering-nav" aria-label="Engineering views">'+
      ([['packages','Work packages'],['validation-hours','Validation hours'],['records','Cost records']] as const).map(([view,label])=>
        '<a data-finance-nav id="fin-eng-'+view+'"'+(engineeringView===view?' aria-current="page"':'')+
        ' href="'+html(capitalLink('engineering','',{engineeringView:view,engineeringPackage:null,validationSpec:null}))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const prototypeNavigation=isPrototype&&!sourceKey&&!prototypeGroup&&active&&!cashOnly?
      '<nav class="fin-tabs fin-sales-nav fin-prototype-nav" aria-label="Prototype views">'+
      ([['quotes','Quote packages'],['delivery','Delivery & evidence'],['records','Cost records']] as const).map(([view,label])=>
        '<a data-finance-nav id="fin-prototype-'+view+'"'+(prototypeView===view?' aria-current="page"':'')+
        ' href="'+html(capitalLink('prototypes','',{prototypeView:view}))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const validationNavigation=isValidation&&!sourceKey&&!validationGroup&&active&&!cashOnly?
      '<nav class="fin-tabs fin-sales-nav fin-validation-nav" aria-label="Validation views">'+
      ([['packages','Test packages'],['coverage','Certification & coverage'],['records','Cost records']] as const).map(([view,label])=>
        '<a data-finance-nav id="fin-validation-'+view+'"'+(validationView===view?' aria-current="page"':'')+
        ' href="'+html(capitalLink('validation','',{validationView:view,validationPhase:null}))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const investmentNavigation=isInvestment&&!sourceKey&&!investmentCashDetail&&capital?
      '<nav class="fin-tabs fin-sales-nav" aria-label="Investment views">'+
      ([['allocation','Investment allocation','fin-investment-allocation'],['cash','Payments & recovery','fin-investment-cash'],
        ['items','Equipment & tooling','fin-equipment-items'],['records','Capital records','fin-investment-records']] as const).map(([view,label,id])=>
        '<a data-finance-nav id="'+id+'"'+(investmentView===view?' aria-current="page"':'')+' href="'+html(capitalLink('investment','',{
          view:view==='allocation'?null:view,cashDetail:null,period:view==='cash'?period:null,
          ...(view==='items'?{}:{assetSearch:null,assetCategory:null,assetStatus:null,assetSupplier:null})
        }))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const returnsNavigation=isReturns&&!sourceKey&&returnView!=='period'&&capital?
      '<nav class="fin-tabs fin-sales-nav" aria-label="Returns views">'+
      ([['cash','Cash flow','fin-returns-cash'],['working-capital','Working capital','fin-returns-working-capital'],
        ['irr','IRR review','fin-returns-review'],['sources','Sources & settings','fin-returns-sources']] as const)
        .filter(([view])=>view!=='working-capital'||!capital.cashOnly).map(([view,label,id])=>
          '<a data-finance-nav id="'+id+'"'+(returnView===view||view==='sources'&&returnView==='full'?' aria-current="page"':'')+
          ' href="'+html(capitalLink('returns','',{returnDetail:view==='cash'?null:view,basis:null}))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const budgetNavigation=isBudget&&!sourceKey&&active?'<nav class="fin-tabs fin-sales-nav" aria-label="Budget views">'+
      (Object.entries(budgetViews) as [BudgetView,string][]).map(([view,label])=>
        '<a data-finance-nav id="fin-budget-view-'+view+'"'+(budgetView===view?' aria-current="page"':'')+
        ' href="'+html(budgetViewLink(view))+'">'+html(label)+'</a>').join('')+'</nav>':'';
    const factoryNavigation=isFactory&&!sourceKey&&!factoryField&&active?'<nav class="fin-tabs fin-sales-nav fin-factory-nav" aria-label="Factory cost views">'+
      ([['breakdown','Cost breakdown'],['annual','Annual trends'],['inputs','Source inputs']] as const).map(([view,label])=>{
        const href=capitalLink('factory-costs','',{factoryView:view,factoryCost:null,part:null,rows:null});
        return '<a data-finance-nav id="fin-factory-'+view+'" href="'+html(href)+'"'+(factoryView===view?' aria-current="page"':'')+'>'+html(label)+'</a>';
      }).join('')+'</nav>':'';
    const opsNavigation=isOperations&&!sourceKey&&active?'<nav class="fin-tabs fin-sales-nav" aria-label="Manufacturing views">'+
      ([['stations','Operations & cycle times'],['annual','Unit labor by year']] as const).map(([view,label])=>{
        const href=capitalLink('operations','',{opsView:view,market:null});
        return '<a data-finance-nav id="fin-ops-'+view+'" href="'+html(href)+'"'+(opsView===view?' aria-current="page"':'')+'>'+html(label)+'</a>';
      }).join('')+'</nav>':'';
    const projectActions='<div class="fin-actions">'+financeUrl('/finance?choose=1','Switch Project','fin-switch')+'<a class="small-btn" href="/#projects">Project Overview</a>'+
      '<a class="small-btn" href="/projects/'+encodeURIComponent(projectId)+'/timing">Timing</a></div>';
    const filters=isBudget?(sourceKey?'':
      budgetView==='versions'?'<div class="fin-filters fin-op-scope">'+versionFilter+'</div>'+projectActions:
        '<div class="fin-filters fin-op-scope">'+productFilter+(budgetView==='policy'?'':periodFilter)+'</div>'):
      isReturns?'<div class="fin-filters fin-op-scope">'+productFilter+
      (['cash','working-capital','period','full'].includes(returnView)&&!sourceKey?periodFilter:'')+'</div>'+
      '<details class="fin-settings fin-sales-options"'+(returnOptionsOpen?' open':'')+' id="fin-more-settings"><summary>Returns options</summary><div class="fin-filters">'+
      versionFilter+(active?displayCurrencySelect(workspace):'')+'</div>'+projectActions+'</details>':
      isInvestment?'<div class="fin-filters fin-op-scope">'+productFilter+(investmentView==='cash'?periodFilter:'')+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Investment options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':isValidation?'<div class="fin-filters fin-op-scope">'+productFilter+(validationView==='coverage'?'':periodFilter)+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Validation options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':isPrototype?'<div class="fin-filters fin-op-scope">'+productFilter+periodFilter+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Prototype options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':engineeringLanding?'<div class="fin-filters fin-op-scope">'+productFilter+(engineeringView==='validation-hours'?'':periodFilter)+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Engineering options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':factoryLanding?'<div class="fin-filters fin-op-scope">'+productFilter+(factoryView==='annual'?'':periodFilter)+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Factory options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':opsOverview?'<div class="fin-filters fin-op-scope">'+productFilter+(opsView==='annual'?'':periodFilter)+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>Manufacturing options</summary><div class="fin-filters">'+versionFilter+
      '</div>'+projectActions+'</details>':bomHome?'<div class="fin-filters fin-sales-scope">'+versionFilter+'</div>':
      bomForecast?'<div class="fin-filters fin-sales-scope">'+productFilter+'</div>'+
      '<details class="fin-settings fin-sales-options"><summary>BOM options</summary><div class="fin-filters">'+versionFilter+(bomView==='annual'?'':periodFilter)+
      '</div>'+projectActions+'</details>':salesForecast?'<div class="fin-filters fin-commercial-scope">'+productFilter+
      marketFilter.replace('Market<select','Market / variant<select')+periodFilter+'</div><details class="fin-settings fin-sales-options"><summary>Forecast options</summary><div class="fin-filters">'+
      versionFilter+'</div></details>':
      '<div class="fin-filters">'+(section?versionFilter:'<div class="fin-case-versions" role="group" aria-label="Case versions">'+versionFilter+baselineSelect+reportEntry+'</div>')+
      periodFilter+productFilter+marketFilter+'</div>';
    const unavailable=workspace.state==='empty'?empty('Project finance has not been initialized',draftState.canCreate?
      'Open Edit project finance to create the first shared draft from a starting snapshot.':
      'A finance version editor can initialize this project.') : !active?empty('No finance version selected','Select an available version or open the shared draft.'):'';
    const settings=()=>'<details class="fin-settings" id="fin-more-settings"'+(settingsOpen?' open':'')+'><summary>More settings</summary>'+
      '<div class="fin-settings-body"><div class="fin-filters">'+(active?displayCurrencySelect(workspace):'')+'</div>'+
      (!workspace.approvedBaselineId?'<p class="fin-muted">No approved baseline.</p>':'')+
      (active?versionFxPanel(workspace,active)+comparison():'')+'</div></details>';
    const module=modules.find(item=>item[0]===section);
    const driverScope=workspace.inputs.filter(input=>input.module===effectiveModule&&(!product||input.productKey===product||(!input.productKey&&effectiveModule!=='bom'))&&
      (!market||!input.marketKey||input.marketKey===market)&&(!period||input.acrossPeriods||input.periodKey===period||input.business?.assetKey));
    const picked=sourceKey?(effectiveModule==='bom'||effectiveModule==='factory'?driverScope:workspace.inputs)
      .find(input=>input.key===sourceKey&&input.module===effectiveModule):undefined;
    const creating=!!(active&&workspace.canAdd&&sourceKey==='new'&&businessType);
    const annualEntry=isCommercial&&!browseOnly?workspace.commercialEntry:undefined;
    const gridData=workspace.commercialEntry??workspace.commercialBrowse;
    const commercialScope={product,market,period};
    let commercialLedgerInputs=workspace.inputs;
    const grid=!!(salesForecast&&gridData&&active&&workspace.commercial&&!cashOnly);
    const editingCommercial=!!(grid&&annualEntry&&editing);
    let commercialDraftClosed=false;
    if(grid&&commercialScopeIdentity!==projectId){
      commercialScopeIdentity=projectId;commercialExpanded.clear();
    }
    if(grid&&!editingCommercial&&salesView==='quotes'&&product)commercialExpanded.add(product);
    const singleSource=!!(annualEntry&&(creating||picked?.business&&picked.productKey&&picked.marketKey));
    const entries=driverScope.filter(input=>input.business);
    const drivers=entries.length?entries:[...driverScope.filter(input=>!input.business)];
    const term=(params.get('part')??'').slice(0,100);
    const matching=term?drivers.filter(input=>[input.business?.label,input.label,input.source?.reference,input.metricKey]
      .some(value=>String(value??'').toLowerCase().includes(term.toLowerCase()))):drivers;
    const pageCount=Math.max(1,Math.ceil(matching.length/50)),page=Math.max(1,Math.min(pageCount,Number(params.get('rows'))||1));
    const rowHref=(key:string,sourcePeriod:string)=>{
      const next=new URLSearchParams(params);
      if(businessSection&&sourcePeriod)next.set('period',sourcePeriod);
      return base+'/'+section+'/'+key+(next.size?'?'+next:'');
    };
    const renderDriverRows=(items:Workspace['inputs'],periodName=labelPeriod)=>items.map(input=>
      '<tr><th scope="row">'+financeUrl(rowHref(input.key,input.business?input.periodKey:''),input.label??nameOf(glossary,input.metricKey),'source-'+input.key)+help(glossary,input.metricKey)+
      (input.business?.label?'<small class="fin-state">'+html(input.business.label)+'</small>':'')+
      (input.business?.normalizedDemand?'<small class="fin-state">Archived equivalent volume</small>':'')+
      '</th><td>'+html(input.productKey?labelProduct(input.productKey):input.lineKey??'Shared')+
      (input.marketKey?'<small class="fin-state">'+html(markets.find(item=>item.key===input.marketKey)?.label??input.marketKey)+'</small>':'')+
       '</td><td>'+html(periodName(input.periodKey))+'</td>'+
      (businessSection?'<td>'+html(inputDecimal(input.value)+' '+input.unit)+(input.fx?.source?'<small class="fin-state">FX '+html(input.fx.source)+'</small>':'')+
        (input.landed!=null?'<small class="fin-state">Landed · '+html(input.landed)+' '+html(workspace.archived?'CNY':active?.currency)+'/piece</small>':'')+
        (input.business?.assetKey?'<small class="fin-state">'+html(input.business.assetKey)+' · M08</small>':'')+'</td>':'')+
      '<td>'+html([input.source?.sheet,input.source?.cell].filter(Boolean).join('!')||input.source?.reference||input.source?.key)+
      (effectiveModule==='bom'&&input.business?.assetKey?
           '<br>'+financeUrl(capitalLink('investment',input.key,{view:'items'}),'Equipment & tooling','tooling-'+input.key):'')+'</td></tr>').join('');
    const driverRows=renderDriverRows(matching.slice((page-1)*50,page*50));
    const controlLink=(target:number,label:string)=>{
      const next=new URLSearchParams(params);next.set('rows',String(target));
      return financeUrl(base+'/'+section+'?'+next,label);
    };
    let commercialLedgerPeriods=gridData?.periods;
    function commercialLedgerRows(inputs:Workspace['inputs']){
      const selected={product:params.get('product'),market:params.get('market'),period:params.get('period')};
      const candidates=inputs.filter(input=>input.module==='commercial'&&(!selected.product||input.productKey===selected.product)&&
        (!selected.market||!input.marketKey||input.marketKey===selected.market)&&(!selected.period||input.periodKey===selected.period));
      const business=candidates.filter(input=>input.business);
      const matches=(business.length?business:candidates).filter(input=>!term||[input.business?.label,input.label,input.source?.reference,input.metricKey]
        .some(value=>String(value??'').toLowerCase().includes(term.toLowerCase())));
      const total=Math.max(1,Math.ceil(matches.length/50));
      const current=Math.max(1,Math.min(total,Number(params.get('rows'))||1));
      const periodName=(key:string)=>commercialLedgerPeriods?.find(period=>period.key===key)?.label??labelPeriod(key);
      return (matches.length?table(['Input','Product / market','Effective period','Value','Source'],renderDriverRows(matches.slice((current-1)*50,current*50),periodName)):
        '<p class="fin-muted">No matching inputs in this scope.</p>')+
        (total>1?'<div class="fin-actions fin-pagination">'+(current>1?controlLink(current-1,'Previous'):'')+'<span>Page '+current+' / '+total+'</span>'+
          (current<total?controlLink(current+1,'Next'):'')+'</div>':'');
    }
    const anchors=workspace.canAdd&&!creating&&!annualEntry?'<div class="fin-actions">'+financeUrl(link(section+'/new'),'Add record','fin-add-business')+'</div>':'';
    const lookup=businessSection?'<form id="fin-business-search" class="fin-actions"><label>'+
      (isCommercial?'Find a commercial input':isFactory?'Find a factory cost input':isPurchasing&&bomView==='parts'?'Find a part, supplier or source':'Find input or part')+
      '<input id="fin-business-search-text" type="search" name="part" maxlength="100" value="'+html(term)+'"></label>'+
      '<button class="small-btn" type="submit">Find</button></form>':'';
    const bizIntro=effectiveModule==='bom'?'Recurring material uses quantity × (converted quote + landed adjustment per part). Supplier tooling is listed separately for Equipment & Investment.':
      effectiveModule==='commercial'?'Volume uses vehicle demand, configuration rate and units per vehicle. Annual reductions apply to the previous effective selling price.':
      'Scrap and warranty use percentage rates. Packaging and freight, launch and division allocation have separate inputs.';
    const commercialControls=annualEntry?.periods.length&&annualEntry.markets.length&&annualEntry.products.length&&(!grid||editingCommercial)?
      '<div class="fin-actions fin-commercial-entry">'+(grid?'':commercialEntryButton('Edit annual forecast','fin-open-annual-forecast',
        picked?.productKey&&picked.marketKey?{product:picked.productKey,market:picked.marketKey,period:picked.periodKey}:undefined))+
      (!sourceKey?commercialEntryButton('Paste from Excel','fin-open-batch-forecast',undefined,true):'')+'</div>':'';
    const sourceDescription=singleSource&&picked?sectionPanel('Forecast input',
      '<p>'+html(inputDecimal(picked.value)+' '+picked.unit)+'</p><p class="fin-muted">'+html(picked.source?.reference??picked.source?.key??'')+'</p>'):'';
    const purchasing=isPurchasing&&!bomHome&&!sourceKey&&bomView!=='inputs'&&!cashOnly?purchasingOverview(
      workspace.inputs.filter(input=>input.module==='bom'&&input.business),
      {product,market,term,period:workspace.businessPeriod??'',view:bomView,archived:workspace.archived,periods,
        markets:workspace.markets.map(row=>({...row,productKey:typeof row.productKey==='string'?row.productKey:null})),
        components:workspace.bomComponents??[],references:workspace.bomSourceReferences??{}},
      labelMarket,workspace.archived?'CNY':active?.details.currency??'',(key,filters)=>capitalLink('bom',key,filters),
      (key,filters)=>capitalLink('investment',key,{...filters,view:'items'}),workspace.materialSchedule,labelPeriod,labelProduct):null;
    const factory=isFactory&&!cashOnly&&(factoryField||!sourceKey&&factoryView!=='inputs')?factoryOverview(workspace.factoryCosts,
        {product,period:workspace.businessPeriod??'',field:factoryField,view:factoryView,source:sourceKey,periods},labelProduct,labelPeriod,
        (key,filters)=>capitalLink(section,key,filters),metric=>{
          displayedOutputs.set(dashboardVersion+':'+metric.id,metric);
          return trace(metric,dashboardVersion);
        }):null;
    const businessOverview=grid?'<section class="fin-panel fin-commercial-grid" id="fin-commercial-grid"></section>':
      salesForecast&&cashOnly?empty('Commercial forecast unavailable','This version contains cash flows only. Select an operating forecast to view volume and selling prices.'):
      isPurchasing?(bomHome?'<div id="fin-bom-view"></div>':cashOnly?empty('Purchasing forecast unavailable','This version contains cash flows only. Select an operating forecast to view material costs.'):purchasing?.body??''):
      isFactory?(cashOnly?empty('Factory cost forecast unavailable','This version contains cash flows only. Select an operating forecast to view factory costs.'):factory?.body??''):'';
    const details=(module&&!isEngineering&&!isPrototype&&!isValidation&&!isInvestment&&!isReturns&&!businessSection&&!operations&&!development&&!capital&&!budgetExecution?'<p class="fin-muted">Full '+html(module[1])+' workflow is scheduled for '+module[2]+'.</p>':'')+
      (sourceKey&&!picked&&!creating&&!operation&&!routeSource&&!developmentSource&&!capitalSource&&!(budgetExecution&&isBudgetDetail(budgetExecution,sourceKey))?
        empty('Source unavailable','This input is not available for the selected version and period.'):'')+
      (budgetExecution?(budgetView==='versions'&&!sourceKey?budgetVersions(workspace.versions,active!.details.id,workspace.currentVersionId,
        workspace.approvedBaselineId,id=>budgetViewLink('allocations',id),
        (isDraft&&draftState.canApprove?'<button class="small-btn" id="fin-approve-case" type="button">Review and approve Case</button>':'')):
        budgetPage(budgetExecution,budgetView,sourceKey,budgetLink,link(),periods,products,product,workspace.budgetRights,isDraft,
          workspace.budgetActors,glossary,period,budgetView==='execution'&&!sourceKey?budget():'',
          budgetForm?'<div id="fin-impact-mount"></div>':'')):'')+
      (investment?investment.body:
        isInvestment?empty('Investment forecast unavailable',cashOnly?'This version contains cash flows only. Select an operating forecast to review investment and equipment.':
          'Select an operating forecast with investment records.'):
        returns?returns.body+(!sourceKey&&returnView==='funding'?chart():''):
        isReturns?empty('Return forecast unavailable','Select a version with operating forecasts or period cash records.'):'')+
      (engineering?engineering.body:
        isEngineering&&cashOnly?empty('Engineering forecast unavailable','This version contains cash flows only. Select an operating forecast to review work packages.'):
        prototype?prototype.body:
        isPrototype?empty('Prototype forecast unavailable',cashOnly?'This version contains cash flows only. Select an operating forecast to review sample packages.':
          'Select an operating forecast with development cost records.'):
        validation?validation.body:
        isValidation?empty('Validation forecast unavailable',cashOnly?'This version contains cash flows only. Select an operating forecast to review test packages.':
          'Select an operating forecast with development cost records.'):
        development?developmentPage(development,developmentModule,sourceKey,developmentLink,periods,products,workspace.developmentRights,isDraft,glossary):
        manufacturing?manufacturing.body:
        isOperations?empty('Manufacturing forecast unavailable',cashOnly?'This version contains cash flows only. Select an operating forecast to view routes and direct labor.':
          'This version has no manufacturing cost model. Select a manufacturing forecast to review its operations and labor.'):'')+
      (businessSection?(isPurchasing&&!bomHome&&bomView==='parts'&&!sourceKey&&!cashOnly?lookup:'')+businessOverview+
        (isPurchasing&&picked?.business?.assetKey?
          '<p>'+financeUrl(capitalLink('investment',picked.key,{view:'items'}),'Open equipment and tooling record','fin-open-quoted-tooling')+'</p>':'')+
         (salesForecast&&!cashOnly?'<details class="fin-settings fin-commercial-ledger" id="fin-commercial-ledger"'+(salesView==='inputs'?' open':'')+
           '><summary>Source inputs</summary>'+sectionPanel('Commercial source inputs',
             '<p class="fin-muted" id="fin-commercial-ledger-revision">Saved inputs · Revision '+active?.details.revision+'</p>'+lookup+
             '<div data-commercial-ledger-rows>'+commercialLedgerRows(workspace.inputs)+'</div>')+'</details>':'')+
         (!sourceKey&&(isPurchasing&&bomView==='inputs'||isFactory&&factoryView==='inputs'&&!factoryField)&&!cashOnly?
         sectionPanel(isPurchasing?'Purchasing source inputs':'Factory cost inputs',
        '<p class="fin-muted">'+html(bizIntro)+' · '+html(labelPeriod(workspace.businessPeriod??''))+'</p>'+
        lookup+(matching.length?table(['Input','Product / market','Effective period','Value','Source'],driverRows):'<p class="fin-muted">No matching inputs in this scope.</p>')+
        (pageCount>1?'<div class="fin-actions fin-pagination">'+(page>1?controlLink(page-1,'Previous'):'')+'<span>Page '+page+' / '+pageCount+'</span>'+
          (page<pageCount?controlLink(page+1,'Next'):'')+'</div>':''),anchors):''):
        drivers.length&&!isOperations&&(!isReturns||!sourceKey&&returnView==='sources')?
        sectionPanel('Connected Calculation Inputs',table(['Input','Product / line','Source period','Source'],driverRows)):
        module&&!isOperations&&!development&&!capital&&section!=='budget'&&section!=='returns'?empty('Business entry pending','Connected values are available in the finance dashboard where the selected version provides them.'):'');
    const origin=historyPosition()?.parent??(traceView?params.get('returnTo'):null),originPath=origin?.split('?')[0];
    const safeOrigin=originPath===base||originPath?.startsWith(base+'/');
    const comparisonOrigin=!isComparison&&params.get('compareReturn')==='1';
    const factoryParent=isFactory&&!sourceKey&&(factoryField||factoryView!=='breakdown');
    const engineeringParent=isEngineering&&(!!sourceKey||!!engineeringPackage||!!validationSpec||engineeringView!=='packages');
    const prototypeParent=isPrototype&&(!!sourceKey||!!prototypeGroup||prototypeView!=='quotes');
    const validationParent=isValidation&&(!!sourceKey||!!validationGroup||validationView!=='packages');
    const investmentParent=isInvestment&&(!!sourceKey||investmentView!=='allocation');
    const returnsParent=isReturns&&(!!sourceKey||returnView!=='cash');
    const budgetParent=isBudget&&(!!sourceKey||budgetView!=='allocations');
    const returnsSourceView=sourceKey&&capital?.rows.some(row=>(row.key===sourceKey||'edit-'+row.key===sourceKey)&&row.record.kind==='terms')?
      'working-capital':'sources';
    const investmentSourceView=investmentView==='allocation'&&sourceKey?
      (capital?.assets.some(row=>row.key===sourceKey||'edit-'+row.key===sourceKey)||
        capital?.toolingQuotes.some(row=>row.key===sourceKey)||capital?.estimateDetails.some(row=>row.key===sourceKey)?'items':'records'):
      investmentView;
    const salesParent=requestedView==='inputs'||picked?.business?.businessField!=='sales_price'?'inputs':'quotes';
    const backHref=reportHome??(safeOrigin?origin!:comparisonOrigin?comparisonReturn(base,params):
      investmentParent?capitalLink('investment','',{
        view:sourceKey?investmentSourceView:investmentCashDetail?'cash':null,cashDetail:null,
        ...(!sourceKey&&!investmentCashDetail?{period:null,assetSearch:null,assetSupplier:null,assetCategory:null,assetStatus:null}:{})
      }):
      returnsParent?capitalLink('returns','',{returnDetail:sourceKey?returnsSourceView:null,basis:null}):
      budgetParent?budgetViewLink(sourceKey?budgetView:'allocations'):
      isOperations&&(sourceKey||opsView!=='stations')?capitalLink('operations','',{opsView:'stations'}):
      isPurchasing&&sourceKey?capitalLink('bom','',{bomView}):
      isPurchasing&&!bomHome&&bomView!=='markets'?capitalLink('bom','',{bomView:'markets',market:null,part:null,rows:null}):
      isCommercial&&sourceKey?capitalLink('commercial','',{salesView:salesParent}):
      isFactory&&sourceKey?capitalLink('factory-costs','',{factoryView:factoryField?null:'inputs'}):
      engineeringParent?capitalLink('engineering','',{
        engineeringView:sourceKey&&!engineeringPackage?'records':validationSpec?'validation-hours':'packages',
        ...(!sourceKey?{engineeringPackage:null,validationSpec:null}:{})
      }):
      prototypeParent?capitalLink('prototypes','',{
        prototypeView:sourceKey&&!prototypeGroup?'records':prototypeGroup?prototypeView:null,
        prototypeGroup:sourceKey?prototypeGroup:null
      }):
      validationParent?capitalLink('validation','',{
        validationView:sourceKey&&!validationGroup?'records':validationGroup?validationView:null,
        validationGroup:sourceKey?validationGroup:null,validationPhase:sourceKey?validationPhase:null
      }):
      factoryParent?capitalLink('factory-costs','',{factoryView:'breakdown',factoryCost:null}):
      sourceKey?link(section):link());
    const backLabel=safeOrigin?titleFor(originPath!.slice(base.length+1).split('/')[0]):comparisonOrigin?'Version Comparison':
      sourceKey||factoryParent||engineeringParent||prototypeParent||validationParent||investmentParent||returnsParent||budgetParent?titleFor(section):'Finance Dashboard';
    const originParams=new URLSearchParams(origin?.split('?')[1]);
    const previousSalesView=safeOrigin?originParams.get('salesView')??(originParams.has('period')?'quotes':'products'):
      sourceKey?salesParent:'products';
    const salesPageNames:Record<string,string>={products:'Annual Forecast',markets:'Annual Forecast',quotes:'Annual Forecast',inputs:'Source Inputs'};
    const previousBomView=safeOrigin?originParams.get('bomView')??(originParams.has('market')?'parts':'markets'):sourceKey?bomView:'markets';
    const bomPageNames:Record<string,string>={markets:'Market BOMs',parts:'Parts & Suppliers',annual:'Annual Material Cost',inputs:'Source Inputs'};
    const previousOpsView=safeOrigin&&originParams.get('opsView')==='annual'?'annual':'stations';
    const opsPageNames={stations:'Operations & Cycle Times',annual:'Annual Unit Labor'};
    const factoryPageNames:Record<string,string>={breakdown:'Cost Breakdown',annual:'Annual Trends',inputs:'Factory Cost Inputs'};
    const previousFactoryView=safeOrigin?originParams.get('factoryView')??'breakdown':sourceKey&&!factoryField?'inputs':'breakdown';
    const previousEngineeringView=safeOrigin?originParams.get('engineeringView'):sourceKey&&!engineeringPackage?'records':validationSpec?'validation-hours':'packages';
    const engineeringPageNames:Record<string,string>={packages:'Work Packages','validation-hours':'Validation Hours',records:'Cost Records'};
    const previousPrototypeView=safeOrigin?originParams.get('prototypeView'):sourceKey&&!prototypeGroup?'records':prototypeGroup?prototypeView:'quotes';
    const prototypePageNames:Record<string,string>={quotes:'Quote Packages',delivery:'Delivery & Evidence',records:'Cost Records'};
    const previousValidationView=safeOrigin?originParams.get('validationView'):sourceKey&&!validationGroup?'records':validationGroup?validationView:'packages';
    const validationPageNames:Record<string,string>={packages:'Test Packages',coverage:'Certification & Coverage',records:'Cost Records'};
    const previousInvestmentView=safeOrigin?originParams.get('view'):sourceKey?investmentSourceView:
      investmentCashDetail?'cash':'allocation';
    const investmentPageNames:Record<string,string>={allocation:'Investment Allocation',cash:'Payments & Recovery',items:'Equipment & Tooling Details',records:'Capital Records'};
    const previousReturnView=safeOrigin?originParams.get('returnDetail'):sourceKey?returnsSourceView:'cash';
    const returnPageNames:Record<string,string>={cash:'Cash Flow','working-capital':'Working Capital',irr:'IRR Review',sources:'Sources & Settings',
      period:'Period Cash and Sources',funding:'Funding Sources'};
    const previousBudgetView=safeOrigin?originParams.get('budgetView')??'allocations':sourceKey?budgetView:'allocations';
    const backTitle=isBudget&&backLabel===titleFor(section)?
      budgetViews[previousBudgetView as BudgetView]??backLabel:
      isReturns&&backLabel===titleFor(section)?
      returnPageNames[previousReturnView??'cash']??backLabel:
      isInvestment&&backLabel===titleFor(section)?
      investmentPageNames[previousInvestmentView??'allocation']??backLabel:
      isValidation&&backLabel===titleFor(section)?
      (safeOrigin&&originParams.has('validationGroup')||!safeOrigin&&sourceKey&&validationGroup?'Test Package':
        validationPageNames[previousValidationView??'packages']??backLabel):
      isPrototype&&backLabel===titleFor(section)?
      (safeOrigin&&originParams.has('prototypeGroup')||!safeOrigin&&sourceKey&&prototypeGroup?'Quote Package':
        prototypePageNames[previousPrototypeView??'quotes']??backLabel):
      isEngineering&&backLabel===titleFor(section)?
      (safeOrigin&&originParams.has('engineeringPackage')||!safeOrigin&&sourceKey&&engineeringPackage?'Work Package Periods':
        engineeringPageNames[previousEngineeringView??'packages']??backLabel):
      isFactory&&backLabel===titleFor(section)?
      (safeOrigin&&originParams.has('factoryCost')||!safeOrigin&&sourceKey&&factoryField?'Cost Detail':factoryPageNames[previousFactoryView]??backLabel):
      isOperations&&(backLabel===titleFor(section)||!safeOrigin&&opsView!=='stations')?
      opsPageNames[previousOpsView]:
      isCommercial&&backLabel===titleFor(section)?salesPageNames[previousSalesView]??backLabel:
      isPurchasing&&(!safeOrigin&&!!sourceKey||!safeOrigin&&bomView!=='markets'||backLabel===titleFor(section))?bomPageNames[previousBomView]??backLabel:backLabel;
    const pageTitle=manufacturingHome?'制造与人工':isPurchasing&&sourceKey?(creating?'New purchasing input':picked?.business?.label??'Purchasing input'):
      isCommercial&&sourceKey?(creating?'New commercial input':picked?.label??'Commercial input'):
      isFactory&&sourceKey?(creating?'New factory cost input':picked?.label??'Factory cost input'):
      isEngineering?'Engineering & Project Management':
      isBudget?'Budget & Versions':
      equipmentView?'Equipment & Tooling Details':isReturns?'Working Capital & Returns':section?titleFor(section):'Project Finance Dashboard';
    const scopePeriod=isReturns&&returnView==='working-capital'?capital?.workingPeriod:isOperations?(opsOverview&&opsView==='annual'?'':workspace.operationPeriod):
      isFactory?(factoryLanding&&factoryView==='annual'?'':workspace.businessPeriod):
      isEngineering&&engineeringView==='validation-hours'?'':isPurchasing&&bomView!=='annual'?workspace.businessPeriod:period;
    const scope=active&&manufacturingHome?'<p class="fin-scope">'+html(active.details.name)+' · <span data-manufacturing-scope></span></p>':
      active&&bomHome?'<p class="fin-scope">'+html(active.details.name)+' · '+html(draftLabel(active.details))+
      (active.details.status==='frozen'?' · Read-only':'')+' · Revision '+active.details.revision+'</p>':
      active&&!isComparison?'<p class="fin-scope">'+html(product?labelProduct(product):'All products')+' · '+
      html(isValidation&&validationView==='coverage'?'Full workbook quote':isInvestment&&investmentView==='allocation'&&!sourceKey?'Lifecycle quote':
        isInvestment&&investmentView!=='cash'&&!sourceKey?'All periods':isReturns&&['irr','funding'].includes(returnView)?'Full horizon':
          scopePeriod?labelPeriod(scopePeriod):'All periods')+
      ((isCommercial||isPurchasing)&&market?' · '+html(labelMarket(market)):'')+' · '+
      html(isBudget?budgetExecution?.policy?.currency??active.details.currency:
        isPurchasing||isOperations||isFactory||isEngineering||isPrototype||isValidation||isInvestment?(workspace.archived?'CNY':active.details.currency):isCommercial?workspace.commercial?.currency??active.currency:active.currency)+
      (isBudget?' · '+html(active.details.name)+' · '+html(draftLabel(active.details))+' · Revision '+active.details.revision:
        isFactory||isEngineering||isPrototype||isValidation||isInvestment||isReturns?' · '+html(shared?'Shared draft':
          active.details.status==='frozen'?'Frozen version':draftLabel(active.details)):'')+
      (!section?' · As of '+html(active.asOf):'')+'</p>':'';
    const headingActions=salesForecast||bomForecast||opsOverview||factoryLanding||engineeringLanding||isPrototype||isValidation||isInvestment||isReturns||isBudget?'':projectActions;
    const editHint=editing?'Editing '+active!.details.name+' · Revision '+active!.details.revision:
      draftTarget?'Open '+draftTarget.name+(draftParent?' · Based on '+draftParent.name:''):
      draftParent&&!draftState.candidates.length?'Open a shared draft based on '+draftParent.name+'.':'';
    const editDraft=!isComparison&&!traceView&&(draftState.canCreate||draftState.canEditModules)?
      '<div><div class="fin-actions"><button class="primary" id="fin-edit" type="button" aria-describedby="fin-edit-status">'+
      (editing?'Exit editing':'Edit project finance')+'</button>'+
      (!section&&active&&shared&&draftState.canCreate?'<button class="small-btn" type="button" id="fin-import-workbook">Import Excel</button>':'')+
      (draftState.canReplace?'<button class="small-btn" type="button" id="fin-replace-draft">Delete draft and reselect baseline</button>':'')+
      '</div><p class="fin-muted" id="fin-edit-status" role="status">'+html(editHint)+'</p></div>':'';
    const heading='<div class="fin-heading fin-project-heading"><div><p class="fin-project-name">'+html(workspace.title)+
      '</p><h1 id="fin-view-heading" tabindex="-1">'+html(pageTitle)+'</h1>'+
      (workspace.state==='empty'?'<p class="fin-scope">Project finance · No financial version yet</p>':scope)+'</div>'+
      (editDraft?'<div class="fin-actions'+(!section?' fin-dashboard-actions':'')+'">'+headingActions+editDraft+'</div>':headingActions)+'</div>';
    const back=section&&workspace.state==='empty'&&!isComparison?'<a class="fin-link fin-back" data-finance-nav href="'+html(base)+'">← Back to Finance Dashboard</a>':
      section?'<a class="fin-link fin-back" data-finance-nav data-finance-back'+(isComparison?' data-finance-back-overview':'')+' href="'+html(backHref)+'">← Back to '+
      html(isComparison?'Overview':backTitle==='Dashboard'?'Finance Dashboard':backTitle)+'</a>':'';
    const pairText=(comparison:Workspace['moduleComparison'])=>comparison?
      comparison.before.name+' (revision '+comparison.before.revision+') → '+comparison.after.name+' (revision '+comparison.after.revision+')'+
      ' · '+((isCommercial?commercialScope.period:period)?labelPeriod(isCommercial?commercialScope.period:period):'All periods')+
      (!comparison.changes.length&&!comparison.sales?.values.length?' · No saved changes in this scope':''):'';
    if(traceView){
      root.innerHTML='<div class="fin-workbench">'+navigation+'<div class="fin-workbench-content">'+heading+back+
        comparisonSource(workspace,true)+'</div></div>';
      return;
    }
    if(manufacturingHome&&active){
      const summary=document.createElement('div');summary.className='fin-metrics fin-overview-metrics fin-operations-summary';summary.setAttribute('role','group');
      const host=document.createElement('div');host.id='fin-manufacturing';host.className='ops-forecast';
      root.innerHTML='<div class="fin-workbench">'+navigation+'<div class="fin-workbench-content">'+heading+back+'</div></div>';
      root.querySelector('.fin-workbench-content')!.append(summary,host);
      mountManufacturingPage(host,summary,workspace,params,{api,version:active.details.id,revision:active.details.revision,periods,
        mode:editing,reviewer:actor??'Project Finance',endpoint:'projects/'+encodeURIComponent(projectId)+'/finance',
        investmentUrl:capitalLink('investment','',{view:'items',period:null,product:null}),
        sourceUrl:(p,y)=>capitalLink('operations','',{opsView:'details',product:p,period:y})});
    }else root.innerHTML='<div class="fin-workbench">'+navigation+'<div class="fin-workbench-content">'+heading+(isComparison?context:'')+
      back+
      (bomHome?'<div id="fin-bom-cards">'+bomOverview(bomHome)+'</div>':
        grid?'<div id="fin-grid-summary"></div>':purchasing?.summary??manufacturing?.summary??factory?.summary??engineering?.summary??prototype?.summary??validation?.summary??investment?.summary??returns?.summary??'')+
      (budgetExecution&&budgetView==='allocations'&&!sourceKey?budgetSummary(budgetExecution,product,period):'')+
      (isComparison?comparisonFilters(workspace,params):workspace.state==='empty'?'':'<div class="fin-toolbar'+(!section?' fin-dashboard-toolbar':'')+'">'+filters+(!section?settings():'')+'</div>')+
      bomNavigation+opsNavigation+factoryNavigation+engineeringNavigation+prototypeNavigation+validationNavigation+investmentNavigation+returnsNavigation+budgetNavigation+
      (workspace.selectionAdjusted?'<p role="status">An unavailable version selection was reset.</p>':'')+
      (draftState.candidates.length?'<p class="fin-muted" role="status">Legacy drafts are read-only pending a finance version editor’s selection.</p>':
        section&&!isComparison&&shared?'<p class="fin-muted" id="fin-draft-context">Shared draft · '+html(active?.details.name)+
          (draftParent?' · Based on '+(bomHome?financeUrl(capitalLink('bom','',{version:draftParent.id}),draftParent.name):html(draftParent.name)):'')+'</p>':
        section&&!isComparison&&!isDraft&&!draftTarget&&!draftState.canCreate&&draftState.canEditModules?
          '<p class="fin-muted">Ask a finance version editor to open the shared draft for this project.</p>':'')+
      (caseChanges?'<p class="fin-muted fin-case-pair"><span id="fin-case-pair">'+html(pairText(caseChanges))+'</span></p>':'')+
      (isComparison?comparisonPage(compareReport,base,params,glossary,fxComparison):unavailable+comparisonSource(workspace,params.has('traceKey'))+
        (active?
        (!section?dashboard():
          commercialControls+sourceDescription+(caseChanges?'<div id="fin-module-details">'+details+'</div>':details)+
          (!singleSource&&!budgetForm&&(picked||creating||operation)?'<div id="fin-impact-mount"></div>':'')):''))+'</div></div>';
    const refreshCommercial:CommercialRefresh=(requestKey,signal)=>{
      const request=screenRequest(match,params);
      return api(request+(requestKey?'&saveRequestKey='+encodeURIComponent(requestKey):''),undefined,undefined,signal);
    };
    if(bomHome&&active){
      const refreshBom:CommercialRefresh=(requestKey,signal)=>{
        const scope=new URLSearchParams(location.search);
        scope.set('version',active.details.id);
        return api(screenRequest(match,scope)+(requestKey?'&saveRequestKey='+encodeURIComponent(requestKey):''),undefined,undefined,signal);
      };
      bomEditor=mountBom(root,editing,workspace,active,projectId,api,refreshBom,
        {product,market,period},(key,filters)=>capitalLink('bom',key,filters),
        (key,filters)=>capitalLink('investment',key,{...filters,view:'items'}),
        workspace.archived||workspace.bomHasSourceBreakdown?
          capitalLink('bom','',{bomView:'markets',market:null,period:null,part:null,rows:null}):'',()=>{rendered=null;});
    }
    const surface=root.querySelector<HTMLElement>('#fin-module-details');
    const drawChanges=(comparison:Workspace['moduleComparison'])=>{
      if(surface&&!(isBudget&&budgetView==='versions'))mountModuleComparison(surface,comparison,base,section,params,sourceKey);
    };
    let latestCommercialComparison=caseChanges,commercialScopeRequest=0;
    const updateCommercialComparison=(comparison:Workspace['moduleComparison'])=>{
      latestCommercialComparison=comparison;
      const pair=root.querySelector('#fin-case-pair');
      if(pair)pair.textContent=pairText(comparison);
    };
    if(!grid)drawChanges(caseChanges);
    if(grid){
      commercialGrid=mountCommercialGrid(root.querySelector<HTMLElement>('#fin-commercial-grid')!,root.querySelector<HTMLElement>('#fin-grid-summary')!,
      gridData!,workspace.commercial!,active!,
      projectId,api,commercialScope,salesView==='markets',editingCommercial,commercialExpanded,refreshCommercial,()=>{renderedRequest='';},
      (key,filters)=>capitalLink(section,key,filters),approved=>{
        commercialDraftClosed=true;
        const context=root.querySelector('#fin-draft-context');
        if(context)context.textContent=(approved?'Approved Case':'Version')+' · '+active!.details.name+' · Read-only';
        for(const entry of root.querySelectorAll<HTMLButtonElement>('[data-commercial-entry]'))entry.disabled=true;
        const edit=root.querySelector<HTMLButtonElement>('#fin-edit');
        if(edit)edit.textContent='Edit project finance';
        const status=root.querySelector('#fin-edit-status');
        if(status)status.textContent='';
      },fresh=>{
        if(fresh){
          updateCommercialComparison(fresh.moduleComparison);
          const revision=(fresh.current??fresh.baseline)?.details.revision;
          const status=root.querySelector('#fin-edit-status');
          if(status&&editingCommercial&&!commercialDraftClosed)status.textContent='Editing '+active!.details.name+' · Revision '+revision;
          const ledgerRevision=root.querySelector('#fin-commercial-ledger-revision');
          if(ledgerRevision)ledgerRevision.textContent='Saved inputs · Revision '+revision;
          const ledger=root.querySelector('[data-commercial-ledger-rows]');
          commercialLedgerInputs=fresh.inputs;
          const forecast=fresh.commercialEntry??fresh.commercialBrowse;
          commercialLedgerPeriods=forecast?.periods;
          if(ledger)ledger.innerHTML=commercialLedgerRows(commercialLedgerInputs);
          const periodSelect=root.querySelector<HTMLSelectElement>('#fin-filter-period');
          if(periodSelect&&forecast){
            const selected=periodSelect.value;
            periodSelect.innerHTML=options(forecast.periods,selected,'All periods');
            if(!forecast.periods.some(item=>item.key===selected)&&selected)periodSelect.dispatchEvent(new Event('change'));
          }
        }
        drawChanges(latestCommercialComparison);
      });
    }
    if(annualEntry&&active)commercialEntry=mountCommercialEntry(root,annualEntry,active,projectId,api,commercialScope,
      refreshCommercial,(focus,removed)=>{
        if(sourceKey==='new'||removed?.includes(sourceKey)){
          updateHistory({...historyPosition(),index:position},capitalLink(section,'',{salesView:'quotes'}));
          focus='fin-open-annual-forecast';
        }
        savePosition(focus);
        void load(true);
      },editingCommercial?commercialGrid?.draft:undefined);
    const activeSection=root.querySelector<HTMLElement>('.fin-sections [aria-current="page"]');
    if(activeSection&&matchMedia('(max-width: 1180px)').matches) {
      const menu=activeSection.closest<HTMLElement>('.fin-sections')!;
      menu.scrollLeft=activeSection.offsetLeft-(menu.clientWidth-activeSection.offsetWidth)/2;
    }
    const settingsElement=root.querySelector<HTMLDetailsElement>('#fin-more-settings');
    if(settingsElement)settingsElement.ontoggle=()=>{
      if(isReturns)returnOptionsOpen=settingsElement.open;
      else settingsOpen=settingsElement.open;
    };
    const assetSearch=root.querySelector<HTMLFormElement>('#fin-asset-search');
    if(assetSearch)assetSearch.onsubmit=event=>{
      event.preventDefault();
      const query=new FormData(assetSearch);
      navigate(capitalLink('investment','',Object.fromEntries(
        ['assetSearch','assetCategory','assetStatus','assetSupplier'].map(name=>[name,String(query.get(name)??'').trim()])
      )),'fin-asset-search-submit');
    };
    if(!section&&active){
      const keys=[...groups.flatMap(group=>group.keys),'total_cost','cqa.mpbitri','full_cost_management_profit'];
      const selection=(full:Workspace)=>({period:period||null,product:product||null,
        metrics:Object.fromEntries(keys.map(key=>[key,{baseline:reportMetric(full.baseline,key)??null,forecast:reportMetric(full.current,key)??null,
          difference:metricDelta(key)??null}]))});
      fxEditor=mountVersionFx(root,workspace,active,api,'projects/'+encodeURIComponent(projectId)+'/finance',glossary,selection,()=>void load(false));
    }
    const comparisonExport=root.querySelector<HTMLButtonElement>('#fin-export-comparison');
    if(comparisonExport&&compareReport&&fxComparison)comparisonExport.onclick=()=>downloadFinanceJson('finance-comparison.json',{
      format:'finance-comparison-v1',before:compareReport.before,after:compareReport.after,cutoff:compareReport.cutoff,product:compareReport.product,...fxComparison});
    const search=root.querySelector<HTMLFormElement>('#fin-business-search');
    if(search)search.onsubmit=event=>{
      event.preventDefault();
      const next=new URLSearchParams(params),input=String(new FormData(search).get('part')??'').trim();
      if(input)next.set('part',input);else next.delete('part');next.delete('rows');
      if(isCommercial)next.set('salesView','inputs');
      if(isPurchasing)next.set('bomView',bomView);
      if(isFactory)next.set('factoryView','inputs');
      navigate(base+'/'+section+(next.size?'?'+next:''),'fin-business-search-text');
    };
    const importButton=root.querySelector<HTMLButtonElement>('#fin-import-workbook');
    if(importButton&&active)importButton.onclick=()=>{
      const dialog=sourceDialog(importButton,'Import CASE-001 workbook','<div data-workbook></div>');
      dialog.setAttribute('aria-label','Import CASE-001 workbook');
      workbookDialog(dialog,api,'projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(active.details.id)+'/workbook-imports',
        active.details.revision,actor??'',()=>void load(false));
    };
    const approve=root.querySelector<HTMLButtonElement>('#fin-approve-case');
    if(approve&&active)approve.onclick=()=>{
      const {id,name,revision,parentId}=active.details;
      const approvalPath='projects/'+encodeURIComponent(projectId)+'/finance/versions/'+encodeURIComponent(id);
      const reviewScope=new URLSearchParams({version:id,baseline:parentId??'none'});
      if(params.has('displayCurrency'))reviewScope.set('displayCurrency',params.get('displayCurrency')!);
      const dialog=sourceDialog(approve,'Approve finance Case',
        '<p><strong>'+html(name)+'</strong> · Revision '+revision+'</p>'+
        (parentId?'<p><a class="fin-link" href="'+html(base+'?'+reviewScope)+'" target="_blank" rel="noopener">Review in Overview</a></p>':'')+
        '<form class="fin-approve-case-form"><label>Approval reason<input name="reason" required maxlength="2000"></label>'+
        '<button class="primary" type="submit">Confirm approval</button></form><div role="status"></div>');
      dialog.setAttribute('aria-label','Approve finance Case');
      const form=dialog.querySelector<HTMLFormElement>('.fin-approve-case-form')!;
      const submit=form.querySelector<HTMLButtonElement>('button')!;
      const input=form.elements.namedItem('reason') as HTMLInputElement;
      const status=dialog.querySelector<HTMLElement>('[role=status]')!;
      let request:{requestKey:string;reason:string}|undefined;
      const reload=()=>{
        dialog.close();
        void load(false);
      };
      form.onsubmit=async event=>{
        event.preventDefault();
        if(submit.disabled)return;
        const reason=input.value.trim();
        if(!reason){status.textContent='Enter an approval reason.';input.focus();return;}
        if(request?.reason!==reason)request={requestKey:crypto.randomUUID(),reason};
        submit.disabled=true;
        status.textContent='Approving Case…';
        try{
          await api(approvalPath+'/freeze',{...request,revision,stateRevision:workspace.stateRevision});
          if(dialog.open&&dialog.isConnected)reload();
        }catch(error){
          if(!dialog.open||!dialog.isConnected)return;
          status.textContent=(error as Error).message;
          if((error as {status?:number}).status!==409){submit.disabled=false;return;}
          form.hidden=true;
          const refresh=document.createElement('button');
          refresh.type='button';refresh.className='small-btn';refresh.textContent='Reload version for review';refresh.onclick=reload;
          status.after(refresh);
          try{
            const review:ReturnType<ReturnType<typeof financeService>['approvalReview']>=await api(approvalPath+'/approval-review?revision='+revision);
            if(!dialog.open||!dialog.isConnected)return;
            const value=(item:unknown)=>{
              if(item==null)return '—';
              const record=item as {value?:Parameters<typeof inputDecimal>[0];amount?:Parameters<typeof inputDecimal>[0];unit?:string;currency?:string};
              const fixed=record.value??record.amount;
              return fixed?inputDecimal(fixed)+' '+(record.unit??record.currency??''):
                typeof item==='object'?JSON.stringify(item):String(item);
            };
            const reviewedFields=review.fields.map(field=>{
              const record=(field.after??field.before) as {metricKey?:string;productKey?:string;marketKey?:string;periodKey?:string};
              const label=record?.metricKey?nameOf(glossary,record.metricKey):field.key;
              const location=[record?.productKey?labelProduct(record.productKey):'',record?.marketKey?labelMarket(record.marketKey):'',
                record?.periodKey?labelPeriod(record.periodKey):''].filter(Boolean);
              return '<tr><th scope="row">'+html(label)+(location.length?'<small class="fin-state">'+html(location.join(' · '))+'</small>':'')+
                '</th><td>'+html(value(field.before))+'</td><td>'+html(value(field.after))+'</td></tr>';
            });
            status.innerHTML='<p>Review the latest version before approving. Revision '+revision+' → '+review.version.revision+
              ' · '+html(draftLabel(review.version))+'</p>'+
              (reviewedFields.length?table(['Input or setting','Reviewed value','Latest value'],reviewedFields.join('')):'')+
              (review.fieldCount>review.fields.length?'<p>'+review.fieldCount+' fields changed. Open Full version comparison from Project Finance Overview to review the cases.</p>':'')+
              (review.changes.length?'<ul>'+review.changes.map(change=>'<li>Revision '+change.revision+' · '+html(change.reason)+'</li>').join('')+'</ul>':'');
          }catch(reviewError){status.textContent=(reviewError as Error).message;}
        }
      };
    };
    const editButton=root.querySelector<HTMLButtonElement>('#fin-edit');
    if(editButton){
      const status=root.querySelector<HTMLElement>('#fin-edit-status')!;
      const endpoint='projects/'+encodeURIComponent(projectId)+'/finance/shared-draft';
      const keys=new Map<string,string>();
      function selectMode(id:string,mode:string,startingBase?:Workspace['versions'][number]|null) {
        const next=new URLSearchParams(location.search);
        next.set('version',id);next.set('financeMode',mode);
        if(startingBase!==undefined)next.set('baseline',startingBase?.status==='frozen'?startingBase.id:'none');
        const path=startingBase!==undefined&&sourceKey?base+'/'+section:location.pathname;
        rendered=null;
        navigate(path+'?'+next,'fin-edit',true,true);
      }
      const replace=root.querySelector<HTMLButtonElement>('#fin-replace-draft');
      if(replace&&draftTarget)replace.onclick=async()=>{
        if(!leave())return;
        replace.disabled=true;
        let latest:Pick<Workspace,'versions'|'sharedDraft'|'stateRevision'>;
        try{latest=await api('projects/'+encodeURIComponent(projectId)+'/finance');}
        catch(error){status.textContent=(error as Error).message;return;}
        finally{replace.disabled=false;}
        if(!replace.isConnected)return;
        const reviewed=latest.sharedDraft.version;
        if(!latest.sharedDraft.canReplace||reviewed?.id!==draftTarget.id){void load(true);return;}
        const bases=latest.versions.filter(v=>v.status==='frozen'||v.draftAccess==='history');
        const dialog=document.createElement('dialog');dialog.className='fin-source-dialog fin-draft-entry-dialog';
        dialog.setAttribute('aria-labelledby','fin-replace-title');
        dialog.innerHTML='<h2 id="fin-replace-title">Delete draft and reselect baseline</h2><p>Delete <strong>'+
          html(reviewed.name)+'</strong> · Revision '+reviewed.revision+' and create a shared draft at Revision 0. '+
          'The new draft starts with the selected baseline. Edits in the deleted draft will be lost.</p>'+
          '<form><label for="fin-replace-base">New starting baseline</label><select id="fin-replace-base" required>'+
          '<option value="">Select a baseline</option>'+(bases.length?bases.map(v=>'<option value="'+html(v.id)+'">'+
            html(v.name)+' · '+(v.status==='frozen'?'Approved Case':'Read-only history')+' · Revision '+v.revision+'</option>').join(''):
            '<option value="blank">Blank CNY project template</option>')+'</select>'+
          '<div class="fin-actions"><button type="button" class="small-btn">Cancel</button><button class="primary" type="submit">Delete and create draft</button></div></form>'+
          '<p role="status"></p>';
        root.append(dialog);
        dialog.onclose=()=>{dialog.remove();replace.focus({preventScroll:true});};
        dialog.querySelector<HTMLButtonElement>('[type=button]')!.onclick=()=>dialog.close();
        const select=dialog.querySelector('select')!,message=dialog.querySelector<HTMLElement>('[role=status]')!;
        const confirm=dialog.querySelector<HTMLButtonElement>('[type=submit]')!;
        confirm.disabled=true;
        select.onchange=()=>{confirm.disabled=!select.value;};
        let pending=false;
        dialog.showModal();
        dialog.querySelector('form')!.onsubmit=async event=>{
          event.preventDefault();
          if(pending||!select.value)return;
          const parent=bases.find(v=>v.id===select.value);
          if(!parent&&bases.length)return;
          const key='replace:'+select.value;
          if(!keys.has(key))keys.set(key,crypto.randomUUID());
          pending=true;confirm.disabled=select.disabled=true;
          const cancel=dialog.querySelector<HTMLButtonElement>('[type=button]')!;
          cancel.disabled=true;dialog.oncancel=e=>e.preventDefault();
          message.textContent='Replacing shared draft…';
          try{
            const result=await api(endpoint+'/replace',{requestKey:keys.get(key),reason:'Delete shared draft and reselect baseline',
              versionId:reviewed.id,revision:reviewed.revision,stateRevision:latest.stateRevision,
              ...(parent?{parentId:parent.id,parentRevision:parent.revision}:{template:'blank-cny'})},'POST',AbortSignal.timeout(30_000));
            if(dialog.isConnected){dialog.close();selectMode(result.id,result.id,parent??null);}
          }catch(error){
            message.textContent=(error as Error).message;
            if((error as {status?:number}).status===409){
              const reload=document.createElement('button');reload.type='button';reload.className='small-btn';reload.textContent='Reload versions';
              reload.onclick=()=>{dialog.close();void load(true);};message.append(' ',reload);
            }
          }finally{
            pending=false;confirm.disabled=select.disabled=cancel.disabled=false;dialog.oncancel=null;
          }
        };
      };
      async function openDraft(initialize:boolean,candidate?:Workspace['versions'][number],dialog?:HTMLDialogElement) {
        if(!editButton||editButton.disabled)return;
        const key=candidate?.id??(initialize?'initialize':'open');
        if(!keys.has(key))keys.set(key,crypto.randomUUID());
        const body={requestKey:keys.get(key),reason:candidate?'Select shared finance draft':initialize?'Initialize project finance':'Open shared finance draft',
          ...(candidate?{versionId:candidate.id,revision:candidate.revision,stateRevision:workspace.stateRevision}:initialize?{template:'blank-cny'}:{})};
        const message=dialog?.querySelector<HTMLElement>('[role=status]')??status;
        editButton.disabled=true;
        if(dialog){for(const control of dialog.querySelectorAll<HTMLButtonElement|HTMLSelectElement>('button,select'))control.disabled=true;dialog.oncancel=e=>e.preventDefault();}
        message.textContent='Opening shared draft…';
        try{
          const result=await api(endpoint+(candidate?'/resolve':''),body,'POST',AbortSignal.timeout(15_000));
          if(!editButton.isConnected)return;
          dialog?.close();selectMode(result.id,result.id);
        }catch(error){
          message.textContent=(error as Error).message;
          if((error as {status?:number}).status===409){
            const reload=document.createElement('button');reload.className='small-btn';reload.textContent='Reload versions';
            reload.onclick=()=>{dialog?.close();void load(true);};message.append(' ',reload);
          }
        }finally{
          editButton.disabled=false;
          if(dialog){dialog.oncancel=null;for(const control of dialog.querySelectorAll<HTMLButtonElement|HTMLSelectElement>('button,select'))control.disabled=false;}
        }
      }
      editButton.onclick=async()=>{
        if(!leave())return;
        if(editing&&!commercialDraftClosed){selectMode(active!.details.id,'view');return;}
        if(draftTarget||draftState.canCreate&&draftParent&&!draftState.candidates.length){await openDraft(false);return;}
        if(!draftState.canCreate){
          editButton.disabled=true;
          try{
            const latest=await api(endpoint);
            if(!editButton.isConnected)return;
            if(latest.version){editButton.disabled=false;await openDraft(false);return;}
          }catch(error){status.textContent=(error as Error).message;return;}
          finally{editButton.disabled=false;}
        }
        const candidates=draftState.candidates,initialize=workspace.state==='empty',choose=!!candidates.length;
        const actionable=draftState.canCreate&&(initialize||choose);
        const title=actionable?(choose?'Select the shared draft':'Initialize project finance'):'Shared draft unavailable';
        const copy=actionable?(choose?'Select one version for project-wide editing. All other candidates will be retained as read-only history.':
          'Create the first shared draft for this project and continue in this module.'):
          'Ask a finance version editor to '+(choose?'select a legacy draft':initialize?'initialize project finance':'open the shared draft')+' for this project.';
        const dialog=document.createElement('dialog');dialog.className='fin-source-dialog fin-draft-entry-dialog';
        dialog.setAttribute('aria-labelledby','fin-draft-entry-title');
        dialog.innerHTML='<p class="fin-muted">'+html(pageTitle)+'</p><h2 id="fin-draft-entry-title">'+html(title)+'</h2><p>'+html(copy)+'</p>'+
          '<form>'+(actionable&&choose?'<label for="fin-draft-candidate">Version</label><select id="fin-draft-candidate" name="candidate" required><option value="">Select a version</option>'+candidates.map(v=>
            '<option value="'+html(v.id)+'">'+html(v.name)+' · Revision '+v.revision+'</option>').join('')+'</select>':'')+
          (actionable&&initialize?'<dl><dt>Starting snapshot</dt><dd>Blank CNY project template</dd><dt>Project access</dt><dd>One draft shared across finance modules</dd></dl>':'')+
          '<div class="fin-actions"><button type="button" class="small-btn">'+(actionable?'Cancel':'Close')+'</button>'+
          (actionable?'<button class="primary" type="submit">'+(choose?'Confirm selection and edit':'Create draft and edit')+'</button>':'')+
          '</div></form><div role="status"></div>';
        root.append(dialog);
        dialog.onclose=()=>{dialog.remove();editButton.focus({preventScroll:true});};
        dialog.querySelector<HTMLButtonElement>('[type=button]')!.onclick=()=>dialog.close();
        dialog.showModal();
        const form=dialog.querySelector('form')!;
        form.onsubmit=e=>{
          e.preventDefault();const candidate=candidates.find(v=>v.id===new FormData(form).get('candidate'));
          if(actionable&&(!choose||candidate))void openDraft(initialize,candidate,dialog);
        };
      };
    }
    for(const filter of root.querySelectorAll<HTMLSelectElement>('[data-filter-key]'))filter.onchange=()=>{
      const next=new URLSearchParams(bomHome?location.search:params);if(filter.value)next.set(filter.dataset.filterKey!,filter.value);else next.delete(filter.dataset.filterKey!);
      if(salesForecast)next.set('salesView',filter.dataset.filterKey==='market'&&salesView!=='inputs'?'products':salesView);
      if(isPurchasing&&!bomHome)next.set('bomView',bomView);
      if(isEngineering&&filter.dataset.filterKey==='product'){
        next.delete('engineeringPackage');next.delete('validationSpec');
      }
      if(isPrototype&&filter.dataset.filterKey==='product'&&!sourceKey)next.delete('prototypeGroup');
      if(isInvestment&&investmentView==='cash'&&filter.dataset.filterKey==='product')next.delete('cashDetail');
      if(isValidation&&filter.dataset.filterKey==='product'&&!sourceKey){
        next.delete('validationGroup');next.delete('validationPhase');
      }
      if((effectiveModule==='bom'||isCommercial)&&filter.dataset.filterKey==='product'&&filter.value){
        const marketProduct=workspace.markets.find(item=>item.key===next.get('market'))?.productKey;
        if(marketProduct&&marketProduct!==filter.value)next.delete('market');
      }
      next.delete('rows');
      if(editingCommercial&&commercialGrid&&['product','market','period'].includes(filter.dataset.filterKey!)){
        for(const key of ['product','market','period','rows','salesView']){
          const value=next.get(key);if(value)params.set(key,value);else params.delete(key);
        }
        const selected={product:next.get('product')??'',market:next.get('market')??'',period:next.get('period')??''};
        const marketControl=root.querySelector<HTMLSelectElement>('#fin-filter-market');
        if(marketControl){
          marketControl.innerHTML=options(workspace.markets.filter(item=>!selected.product||!item.productKey||item.productKey===selected.product),
            selected.market,'All markets');
        }
        history.replaceState(history.state,'',location.pathname+(next.size?'?'+next:''));
        const ledger=root.querySelector('[data-commercial-ledger-rows]');
        if(ledger)ledger.innerHTML=commercialLedgerRows(commercialLedgerInputs);
        const mounted=commercialGrid;
        if(caseChanges){
          const selector=++commercialScopeRequest;
          updateCommercialComparison(null);
          void refreshCommercial().then(fresh=>{
            if(commercialGrid!==mounted||commercialScopeRequest!==selector||
              (fresh.current??fresh.baseline)?.details.revision!==mounted.draft.revision())return;
            updateCommercialComparison(fresh.moduleComparison);
            drawChanges(latestCommercialComparison);
          }).catch(()=>{});
        }
        mounted.scope(selected);return;
      }
      if(!leave()){filter.value=params.get(filter.dataset.filterKey!)??'';return;}
      savePosition(filter.id);
      const pathname=sourceKey&&(businessSection||operations||development||capital||budgetExecution)?base+'/'+section:location.pathname;
      const focusState=section?{}:{focus:filter.id,scroll:scrollY};
      history.pushState({[stateKey]:{index:++position,parent:historyPosition()?.parent,overview:historyPosition()?.overview,...focusState}},'',pathname+(next.size?'?'+next:''));
      void load(!section,true);
    };
    for(const button of root.querySelectorAll<HTMLButtonElement>('[data-case-metric]'))button.onclick=()=>void reviewCaseSources(button);
    const yearDetails=root.querySelector<HTMLDetailsElement>('.fin-case-periods');
    if(yearDetails&&historyPosition()?.periodsOpen){
      yearDetails.open=true;
      yearDetails.insertAdjacentHTML('beforeend',periodDetail());
    }
    if(yearDetails)yearDetails.ontoggle=()=>{
      if(yearDetails.open&&!yearDetails.querySelector('table'))yearDetails.insertAdjacentHTML('beforeend',periodDetail());
    };
    const chartNode=root.querySelector<HTMLElement>('.fin-chart');
    const chartTip=chartNode?.querySelector<HTMLElement>('.fin-case-chart-tip');
    const inspect=chartNode&&chartTip&&caseComparison?(index:number|null,event?:PointerEvent)=>{
      chartTip.hidden=index===null;
      if(index===null||!event)return;
      const {key,label}=chartPeriods[index];
      chartTip.innerHTML='<strong>'+html(label)+(periodChange(key)?' · '+periodChange(key):'')+'</strong>'+
        cashMeasures.map(([measure,title])=>{
          const [before,after,delta]=chartValues(key,measure);
          return '<div>'+title+' · '+html(caseComparison.before.details.name)+' '+html(amountText(before))+
            ' → '+html(caseComparison.after.details.name)+' '+html(amountText(after))+
            (delta?.value!=null?' (Δ '+html(amountText(delta,true))+')':'')+'</div>';
        }).join('');
      const localX=event.clientX-chartNode.getBoundingClientRect().left;
      chartTip.style.left=Math.max(0,Math.min(localX+8,chartNode.clientWidth-chartTip.offsetWidth))+'px';
    }:undefined;
    if(isComparison)cleanChart=mountComparisonChart(root,compareReport,fxComparison);
    else if(chartNode)cleanChart=cashChart(chartNode,series,chartPeriods.map(p=>p.label),active!.currency,!section,inspect);
    if(!singleSource&&(picked||creating||operation)&&active)impact=mountImpactPanel({root:root.querySelector('#fin-impact-mount')!,projectId,version:active,driver:picked,operation,
      entry:creating&&businessType?{module:businessType,fields:workspace.businessFields,products,markets,product,market,archived:workspace.archived}:undefined,
      dictionary:glossary,period,currencies:workspace.currencies,api,labelPeriod,labelProduct,
      onSaved:(fieldKey,accountingPeriod)=>{
        savePosition();
        if(budgetForm){
          const target=sourceKey==='policy'?'':sourceKey.startsWith('forecast-')?sourceKey.slice('forecast-'.length):fieldKey;
          updateHistory({...historyPosition(),index:position},budgetLink(target,accountingPeriod));
        }
        else if(capitalForm)updateHistory({...historyPosition(),index:position},capitalLink(section,fieldKey));
        else if(developmentForm){
          const destination=sourceKey==='combine'?link(section):developmentLink(developmentModule,fieldKey?.replace(/:actual$/,''));
          const parent=historyPosition()?.parent;
          if(parent&&new URL(parent,location.origin).pathname===new URL(destination,location.origin).pathname){
            approvedBack=true;history.back();return;
          }
          updateHistory({...historyPosition(),index:position},destination);
        }
        else if(creating||sourceKey==='rate'&&operation)updateHistory({...historyPosition(),index:position},link(section));
        else if(operationScope&&fieldKey&&(sourceKey==='new-design'||sourceKey.startsWith('batch-')))
          updateHistory({...historyPosition(),index:position},operationsLink(operationScope,fieldKey));
        void load(true);
      }});
    if(isOperations&&operations&&active&&isDraft&&workspace.canOperate){
      for(const opener of root.querySelectorAll<HTMLButtonElement>('[data-op-edit],[data-op-investment]'))opener.onclick=()=>{
        const {opProduct,opEdit,opInvestment,opStation='',opLine=''}=opener.dataset;
        const scope=operations.find(row=>row.productKey===opProduct);
        if(!scope)return;
        const register=workspace.operationCapital,item=opInvestment?{line:opLine,station:opStation,kind:opInvestment as ManufacturingItem['kind']}:null;
        const asset=item&&register?manufacturingAssetFor(register.assets,item):null;
        const editor=item&&register?capitalEditor(register,'operations',asset?'edit-'+asset.key:'new-asset',periods,products,
          scope.period,scope.productKey,{investment:workspace.canOperate,returns:false},isDraft,item):
          opEdit?operationsCellEditor(scope,opEdit,opStation,opLine,workspace.canCalibrate):undefined;
        if(!editor)return;
        closeHelp();
        const dialog=document.createElement('dialog');
        dialog.className='fin-source-dialog fin-operation-dialog';
        dialog.setAttribute('aria-labelledby','fin-operation-dialog-title');
        dialog.innerHTML='<div class="fin-operation-dialog-head"><h2 id="fin-operation-dialog-title">'+html(editor.title)+
          '</h2><button class="small-btn" type="button">Close</button></div><div class="fin-operation-dialog-body"></div>';
        root.append(dialog);
        let targetVersion=active.details.id;
        const mounted=mountImpactPanel({root:dialog.querySelector('.fin-operation-dialog-body')!,projectId,version:active,operation:editor,
          dictionary:glossary,period:scope.period,currencies:workspace.currencies,api,labelPeriod,labelProduct,
          refreshOperations:async openDraft=>{
            const projectPath='projects/'+encodeURIComponent(projectId)+'/finance';
            if(openDraft){
              const draft=await api(projectPath+'/shared-draft',{requestKey:crypto.randomUUID(),reason:'Continue interrupted manufacturing edit'},'POST');
              targetVersion=draft.id;
            }
            const query=new URLSearchParams({version:targetVersion,module:'operations',period:scope.period,product:scope.productKey});
            const updated:Workspace=await api(projectPath+'/workspace?'+query);
            const version=[updated.current,updated.baseline].find(row=>row?.details.id===targetVersion);
            const latest=updated.operations?.find(row=>row.productKey===scope.productKey);
            if(!updated.canOperate||opEdit==='rate'&&!updated.canCalibrate)throw Error('Your account no longer has permission to edit this source.');
            return version?.details.draftAccess==='shared'&&latest?{scope:latest,version}:null;
          },
          onSaved:()=>{
            savePosition(opener.id);
            dialog.close();
            const next=new URLSearchParams(location.search);
            next.set('version',targetVersion);
            updateHistory({...historyPosition(),index:position},location.pathname+'?'+next);
            void load(true);
          }});
        impact=mounted;
        dialog.addEventListener('close',()=>{
          mounted.dispose();
          if(impact===mounted)impact=undefined;
          dialog.remove();
          opener.focus({preventScroll:true});
        });
        const close=()=>{if(!mounted.saving())dialog.close();};
        dialog.querySelector('button')!.onclick=close;
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        dialog.showModal();
        dialog.querySelector<HTMLInputElement>('input:not([type=hidden])')?.focus();
      };
    }
  }
  void load(true);
  return ()=>{
    stopped=true;sequence++;retainedBom.clear();cleanChart();impact?.dispose();closeHelp();history.scrollRestoration=oldScrollRestoration;
    window.removeEventListener('popstate',pop);window.removeEventListener('beforeunload',unloading);
    window.removeEventListener('scroll',positionHelp,true);window.removeEventListener('resize',positionHelp);
    root.removeEventListener('click',click);
    root.removeEventListener('focusin',onFocus);root.removeEventListener('focusout',onBlur);
    root.removeEventListener('pointerenter',onHover,true);root.removeEventListener('pointerleave',onLeave,true);
    document.removeEventListener('keydown',onKey);
  };
}
