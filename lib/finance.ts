import {applyOfflineMappings} from './finance-bom-mappings.ts';
import type {DatabaseSync} from "node:sqlite";
import {randomUUID} from 'node:crypto';
import {canonicalFinance,financeDigest} from './finance-canonical.ts';
import {encodeFinanceChange,financeHistory,financeHistoryEntry} from './finance-history.ts';
import {financeWorkbookImport} from './finance-workbook-import.ts';
export {canonicalFinance,financeDigest} from './finance-canonical.ts';
import type {Store} from './database.ts';
import {accountByUid} from './accounts.ts';
import {policy} from './policy.ts';
import type {Capability} from './policy.ts';
import {audit} from './audit.ts';
import type {WriteContext} from './audit.ts';
import {invalid} from './contracts.ts';
import {financeCapabilities,financeEditCapabilities} from './finance-schema.ts';
import {financeSnapshot,financeCommand,financeRevision,financeKey} from './finance-contracts.ts';
import type {FinanceSnapshot,FinanceModule,FinanceProjectState,FinanceVersionSummary,FinanceWriteResult} from './finance-contracts.ts';
import {calculateFinance,compareCalculations,financeCalculationVersion} from './finance-calculation.ts';
import {FINANCE_CALCULATION_VERSION} from './finance-calculation-types.ts';
import {applyFinanceChanges,previewImpact,replacedFinanceDriver,supportsFinanceDriver} from './finance-preview.ts';
import {dashboardMarginChanges,screenReport,workspaceComparison,workspaceReport} from './finance-workspace.ts';
import {archived,businessFields,businessFx,businessInputs,hasBusinessModel,isBusiness,isBusinessSource} from './finance-business.ts';
import {commercialEntryWorkspace,commercialVersionChanges,commercialWorkspace,factoryCostWorkspace,materialCostSchedule} from './finance-commercial-workspace.ts';
import {bomEvidenceFiles,bomReferences,sourceBomComponents} from './finance-bom-components.ts';
import {bomWorkspace} from './finance-bom-workspace.ts';
import {clearMaterialBom,readMaterialBom,writeMaterialBom} from './finance-bom-storage.ts';
import {Decimal} from './finance-decimal.ts';
import {isOperationsInput,isOperationsSource} from './finance-operations.ts';
import {operationsOverview,operationsWorkspace} from './finance-operations-calculation.ts';
import {operationsEvidence} from './finance-operations-evidence.ts';
import {timeFinance} from './finance-performance.ts';
import type {FinanceTimings} from './finance-performance.ts';
import {isDevelopmentInput,isDevelopmentModule,isDevelopmentSource,supportsDevelopment} from './finance-development.ts';
import {developmentWorkspace} from './finance-development-calculation.ts';
import {validateDevelopmentApproval} from './finance-development-commitments.ts';
import {reviewedDevelopmentEvidence} from './finance-development-evidence.ts';
import {hasReviewedTemplate} from './finance-cqa-attachments.ts';
import {capitalAssets,isCapitalInput,isCapitalSource,manufacturingAsset,supportsCapital} from './finance-capital.ts';
import {isReceivableInput,isReceivableSource,receivableTermsImpact} from './finance-receivable-terms.ts';
import {capitalWorkspace,manufacturingInvestmentWorkspace} from './finance-capital-workspace.ts';
import {reviewedReturnControls} from './finance-return-controls.ts';
import {budgetAction,isBudgetEvent,isBudgetInput,isBudgetSource} from './finance-budget.ts';
import {budgetWorkspace} from './finance-budget-calculation.ts';
import {FinanceBridgeInputs} from './finance-bridge-inputs.ts';
import {financeBridges} from './finance-bridges.ts';
import {comparisonSources,financeComparisonModules,financeSourceIndex} from './finance-comparison-sources.ts';
import {financeCurrencyScales,fxEquivalences} from './finance-fx.ts';
import {compareFinanceFx,displayFinance,financeFxBasis,financeFxModes} from './finance-fx-report.ts';
import type {FinanceFxMode} from './finance-fx-report.ts';

const dimensions=['products','markets','lines','periods'] as const;
const parse=(v:any)=>JSON.parse(String(v));
const noAccess=()=>invalid('Finance project unavailable',404);
export function readFinanceSnapshot(db:DatabaseSync,projectId:string,id:string):FinanceSnapshot {
    const v=db.prepare('SELECT * FROM finance_versions WHERE project_id=? AND id=?').get(projectId,id) as any; if(!v)noAccess(); const rows=(table:string):any[]=>db.prepare('SELECT * FROM finance_'+table+' WHERE project_id=? AND version_id=? ORDER BY stable_key').all(projectId,id);
    const scope=(r:any)=>({key:r.stable_key,module:r.module,productKey:r.product_key,marketKey:r.market_key,lineKey:r.line_key,periodKey:r.period_key,sourceKey:r.source_key});
    return financeSnapshot({
      ...(v.bom_fingerprint?{materialBom:readMaterialBom(db,projectId,id,v.bom_fingerprint,v.bom_assembly_version)}:{}),
      name:v.name,currency:v.currency,currencyScale:Number(v.currency_scale),basis:v.basis,asOf:v.as_of,dictionaryVersion:v.dictionary_version,
      calculationVersion:v.calculation_version,policy:parse(v.policy_json),
      ...Object.fromEntries(dimensions.map(k=>[k,rows(k).map(r=>({key:r.stable_key,label:r.label,metadata:parse(r.metadata_json)}))])),
      sources:rows('sources').map(r=>({key:r.stable_key,system:r.system,externalKey:r.external_key,fingerprint:r.fingerprint,sheet:r.sheet,cell:r.cell,
        owner:r.owner,observation:r.observation,mappingStatus:r.mapping_status,originalCurrency:r.original_currency,originalUnit:r.original_unit,
        originalPeriod:r.original_period,effectiveFrom:r.effective_from,effectiveTo:r.effective_to,metadata:parse(r.metadata_json)})),
      inputs:rows('inputs').map(r=>({...scope(r),metricKey:r.metric_key,valueKind:r.value_kind,value:{coefficient:r.coefficient,scale:Number(r.scale)},
        unit:r.unit,currency:r.currency,effectiveFrom:r.effective_from,effectiveTo:r.effective_to,conversion:parse(r.conversion_json)})),
      events:rows('events').map(r=>({...scope(r),kind:r.kind,amount:{coefficient:r.coefficient,scale:Number(r.scale)},currency:r.currency,
        eventDate:r.event_date,relatedKey:r.related_key,evidenceKey:r.evidence_key}))
    },50000);
  }

type FinanceApprovalReview={
  version:FinanceVersionSummary;state:FinanceProjectState;
  changes:{id:string;operation:string;revision:number;actorUid:string;reason:string}[];
  fields:{collection:string;key:string;before:unknown;after:unknown}[];fieldCount:number
};
export class FinanceApprovalConflict extends Error {
  readonly status=409;
  readonly review:FinanceApprovalReview;
  constructor(review:FinanceApprovalReview){
    super('Finance draft or project changed. Review the latest revision before approving.');
    this.review=review;
  }
}

export function financeService(store:Store) {
  const db=store.db,access=policy(store);
  function authorize(user:any,projectId:string,cap:Capability='financeRead') {
    const live=user&&accountByUid(store,user.uid);
    if(!live)invalid('Please sign in',401);
    if(!access.can(live,'financeRead',projectId)||!store.get('projects',projectId))noAccess();
    if(!access.can(live,cap,projectId))invalid('Finance capability required: '+cap,403);
    return live;
  }
  function version(projectId:string,id:string):any {
    const row=db.prepare('SELECT * FROM finance_versions WHERE project_id=? AND id=? AND discarded_at IS NULL').get(projectId,id);
    if(!row)noAccess();return row;
  }
  function state(projectId:string):FinanceProjectState {
    const row=db.prepare('SELECT * FROM finance_project_state WHERE project_id=?').get(projectId);
    return {approvedBaselineId:row?.approved_baseline_id?String(row.approved_baseline_id):null,currentVersionId:row?.current_version_id?String(row.current_version_id):null,stateRevision:Number(row?.revision??0)};
  }
  function summary(row:any):FinanceVersionSummary {
    return {id:row.id,projectId:row.project_id,parentId:row.parent_id,name:row.name,status:row.status,revision:Number(row.revision),
      draftAccess:row.status==='draft'?row.draft_access:null,
      currency:row.currency,currencyScale:Number(row.currency_scale),basis:row.basis,asOf:row.as_of,
      dictionaryVersion:row.dictionary_version,calculationVersion:row.calculation_version,createdUid:row.created_uid,
      model:parse(row.policy_json)?.rules?.model,
      updatedUid:row.updated_uid,approvedUid:row.approved_uid,createdAt:row.created_at,updatedAt:row.updated_at,approvedAt:row.approved_at};
  }
  const snapshot=(p:string,id:string)=>readFinanceSnapshot(db,p,id);
  // Keep only committed workspace reads. Authorization and version metadata are read fresh on every request.
  type Calculated={source:FinanceSnapshot;calculation:ReturnType<typeof calculateFinance>;bridge?:FinanceBridgeInputs};
  const recent=new Map<string,{revision:number;result:Calculated}>();
  function calculated(p:string,id:string,revision:number,withBridge=false):Calculated {
    const key=JSON.stringify([p,id]),cached=recent.get(key);
    recent.delete(key);
    if(cached?.revision===revision&&(!withBridge||cached.result.bridge)){
      recent.set(key,cached);return cached.result;
    }
    const source=snapshot(p,id),bridge=withBridge?new FinanceBridgeInputs():undefined;
    const calculation=calculateFinance(source,bridge),result={source,calculation,bridge};
    // Very large graphs can be served once without keeping them resident on the workstation.
    let references=0;
    for(const out of Object.values(calculation.outputs))references+=1+out.upstreamInputs.length+out.dependencies.length;
    if(references<=1_000_000&&source.inputs.length+source.sources.length+source.events.length<=12000){
      if(recent.size>=2)recent.delete(recent.keys().next().value!);
      recent.set(key,{revision,result});
    }
    return result;
  }
  function outputSources(user:any,p:string,id:string,query:URLSearchParams) {
    return store.transaction(()=>{
      authorize(user,p);
      const v=version(p,id),requested=query.get('revision');
      if(requested===null||!/^\d+$/.test(requested))invalid('A version revision is required.');
      revision(v,Number(requested));
      const {calculation,source}=calculated(p,id,v.revision),key=query.get('output')??'';
      if(!Object.hasOwn(calculation.outputs,key))invalid('Finance output unavailable',404);
      const output=calculation.outputs[key];
      const inputs=output.upstreamInputs.map(input=>calculation.inputs[input]).filter(Boolean);
      let references:Record<string,string>|undefined;
      let fields:Record<string,string>|undefined;
      let locations:Record<string,NonNullable<ReturnType<ReturnType<typeof financeSourceIndex>['forEvidence']>>>|undefined;
      if(query.get('context')==='dashboard'){
        const keys=new Set(inputs.map(input=>input.sourceKey));
        references=Object.fromEntries(source.sources.filter(row=>keys.has(row.key))
          .map(row=>[row.key,row.externalKey]));
        const inputKeys=new Set(inputs.map(input=>input.inputKey));
        fields=Object.fromEntries(source.inputs.filter(row=>inputKeys.has(row.key)).map(row=>[row.key,row.metricKey]));
        const index=financeSourceIndex(source);
        locations=Object.fromEntries(inputs.flatMap(input=>{
          const location=index.forEvidence(input);
          return location?[[input.id,location] as const]:[];
        }));
      }
      return {revision:v.revision,formula:output.formula,basis:output.basis,calculationVersion:output.calculationVersion,inputs,references,fields,locations};
    });
  }
  function get(user:any,p:string,id:string) {authorize(user,p);return {...summary(version(p,id)),snapshot:snapshot(p,id),...state(p)};}
  function project(user:any,p:string) {
    const live=authorize(user,p);
    const versions=db.prepare('SELECT * FROM finance_versions WHERE project_id=? AND discarded_at IS NULL ORDER BY created_at,id').all(p).map(summary);
    const st=state(p),draft=versions.find(v=>v.draftAccess==='shared')??null;
    const candidates=versions.filter(v=>v.draftAccess==='legacy_review');
    const canCreate=access.can(live,'financeVersionEdit',p);
    return {projectId:p,state:versions.length?'ready':'empty',versions,...st,
      sharedDraft:{version:draft,candidates,canCreate,canReplace:canCreate&&!!draft,canApprove:access.can(live,'financeApprove',p),canEditModules:moduleEditor(live,p),
        parent:versions.find(v=>v.id===(draft?draft.parentId:st.approvedBaselineId))??null}};
  }
  const moduleEditor=(live:any,p:string)=>Object.values(financeEditCapabilities).some(cap=>access.can(live,cap,p));
  function sharedDraft(p:string):FinanceVersionSummary|null {
    const row=db.prepare("SELECT * FROM finance_versions WHERE project_id=? AND status='draft' AND draft_access='shared'").get(p);
    return row?summary(row):null;
  }
  function pendingDrafts(p:string) {
    return db.prepare("SELECT * FROM finance_versions WHERE project_id=? AND draft_access='legacy_review' ORDER BY created_at,id").all(p).map(summary);
  }
  function writableDraft(row:any) {
    if(row.status!=='draft')invalid('Frozen versions require a new draft',409);
    if(row.draft_access!=='shared')invalid('This finance draft is read-only. Open the shared draft or resolve the legacy candidates.',409);
  }
  function availableDraftSlot(p:string) {
    if(pendingDrafts(p).length)invalid('Resolve the legacy finance draft candidates before editing this project.',409);
    if(sharedDraft(p))invalid('This project already has a shared finance draft. Open it or approve it before creating another.',409);
  }
  function projects(user:any) {
    const live=user&&accountByUid(store,user.uid);if(!live)invalid('Please sign in',401);
    return {projects:store.all('projects').filter(p=>access.can(live,'financeRead',p.id)).map(p=>({id:p.id,title:p.title,...state(p.id)}))};
  }
  function insert(table:string,values:Record<string,any>) {
    const keys=Object.keys(values);db.prepare('INSERT INTO finance_'+table+' ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')').run(...Object.values(values));
  }
  function replaceContent(p:string,id:string,s:FinanceSnapshot) {
    if(s.materialBom)clearMaterialBom(db,p,id);
    // Delete dependants first; the deferred event self-reference permits a complete atomic replacement.
    for(const table of ['events','inputs','sources',...dimensions])db.prepare('DELETE FROM finance_'+table+' WHERE project_id=? AND version_id=?').run(p,id);
    const base={project_id:p,version_id:id};
    for(const table of dimensions)for(const r of s[table])insert(table,{...base,stable_key:r.key,label:r.label,metadata_json:canonicalFinance(r.metadata)});
    for(const r of s.sources)insert('sources',{...base,stable_key:r.key,system:r.system,external_key:r.externalKey,fingerprint:r.fingerprint,sheet:r.sheet,cell:r.cell,
      owner:r.owner,observation:r.observation,mapping_status:r.mappingStatus,original_currency:r.originalCurrency,original_unit:r.originalUnit,
      original_period:r.originalPeriod,effective_from:r.effectiveFrom,effective_to:r.effectiveTo,metadata_json:canonicalFinance(r.metadata)});
    const scoped=(r:any)=>({...base,stable_key:r.key,module:r.module,product_key:r.productKey,market_key:r.marketKey,line_key:r.lineKey,period_key:r.periodKey,source_key:r.sourceKey});
    for(const r of s.inputs)insert('inputs',{...scoped(r),metric_key:r.metricKey,value_kind:r.valueKind,coefficient:r.value.coefficient,scale:r.value.scale,
      unit:r.unit,currency:r.currency,effective_from:r.effectiveFrom,effective_to:r.effectiveTo,conversion_json:canonicalFinance(r.conversion)});
    for(const r of s.events)insert('events',{...scoped(r),kind:r.kind,coefficient:r.amount.coefficient,scale:r.amount.scale,currency:r.currency,
      event_date:r.eventDate,related_key:r.relatedKey,evidence_key:r.evidenceKey});
    if(s.materialBom)writeMaterialBom(db,p,id,s.materialBom);
  }
  function snapshotChanges<K extends 'inputs'|'events'|'sources'|typeof dimensions[number]>(
    before:FinanceSnapshot|null,after:FinanceSnapshot,collections:readonly K[]
  ) {
    const rows:{collection:K;key:string;before:any;after:any}[]=[];
    for(const collection of collections) {
      const a=new Map<string,any>((before?.[collection]??[]).map(r=>[r.key,r] as [string,any])),b=new Map<string,any>(after[collection].map(r=>[r.key,r] as [string,any]));
      for(const key of new Set([...a.keys(),...b.keys()]))if(canonicalFinance(a.get(key)??null)!==canonicalFinance(b.get(key)??null))rows.push({collection,key,before:a.get(key)??null,after:b.get(key)??null});
    }
    return rows;
  }
  const delta=(before:FinanceSnapshot|null,after:FinanceSnapshot)=>snapshotChanges(before,after,['inputs','events']);
  function changedRights(live:any,p:string,before:FinanceSnapshot|null,after:FinanceSnapshot,systemCalculationVersion=false) {
    const changes=delta(before,after),modules=new Set<FinanceModule>();
    for(const r of changes)for(const item of [r.before,r.after])if(item)modules.add(
      item.metricKey==='p11.asset'&&manufacturingAsset(item.conversion.capital)?'operations':item.module);
    for(const module of modules)authorize(live,p,financeEditCapabilities[module]);
    if(changes.some(change=>[change.before,change.after].some(row=>row?.metricKey==='p09.rate')))authorize(live,p,'financeApprove');
    if(canonicalFinance(before?.materialBom??null)!==canonicalFinance(after.materialBom??null))authorize(live,p,'financeBomEdit');
    const head=(s:FinanceSnapshot|null)=>s?Object.fromEntries(Object.entries(s).filter(([k])=>!['inputs','events','materialBom',...(systemCalculationVersion?['calculationVersion']:[])].includes(k))
      .map(([key,value])=>[key,key==='sources'&&systemCalculationVersion?s.sources.filter(source=>
        !isBusinessSource(source)&&!isOperationsSource(source)&&!isDevelopmentSource(source)&&!isCapitalSource(source)&&
        !isReceivableSource(source)&&!isBudgetSource(source)):value])):null;
    if(canonicalFinance(head(before))!==canonicalFinance(head(after)))authorize(live,p,'financeVersionEdit');
    return changes;
  }
  function protectStructuredInputs(before:FinanceSnapshot|null,after:FinanceSnapshot) {
    if(before?.policy.rules.materialBomEntry==='shared'&&!before.materialBom&&
      (after.policy.rules.materialBomEntry!=='shared'||after.inputs.some(i=>i.module==='bom')))invalid('Use BOM commands to create material usages and quotes.');
    if(before?.materialBom||after.materialBom){
      const protectedBom=(s:FinanceSnapshot|null)=>({model:s?.materialBom??null,inputs:s?.inputs.filter(row=>row.module==='bom')??[],
        sources:s?.sources.filter(row=>s.materialBom?.quotes.some(q=>q.source===row.key)||s.inputs.some(i=>i.module==='bom'&&i.sourceKey===row.key))??[]});
      if(financeDigest(protectedBom(before))!==financeDigest(protectedBom(after)))invalid('Use revision-bound BOM commands to edit material references and quotes.');
    }
    const protectedRows=(s:FinanceSnapshot|null)=>[s?.inputs.filter(row=>isOperationsInput(row)||isDevelopmentInput(row)||isCapitalInput(row)||isReceivableInput(row)||isBudgetInput(row))??[],
      s?.sources.filter(row=>isOperationsSource(row)||isDevelopmentSource(row)||isCapitalSource(row)||isReceivableSource(row)||isBudgetSource(row))??[],
      s?.events.filter(isBudgetEvent)??[]];
    if(financeDigest(protectedRows(before))!==financeDigest(protectedRows(after)))invalid('Use revision-bound business source changes to write these records.');
  }
  function authorizeMaterialCommand(live:any,p:string,raw:unknown) {
    if(Array.isArray(raw)&&raw.some(c=>['bomMigrate','bomQuote','bomSelect','bomAssembly','bomUsage','bomSupply'].includes(c?.collection))){
      authorize(live,p,'financePreview');authorize(live,p,'financeBomEdit');
    }
  }
  function authorizeOperationsCommand(live:any,p:string,raw:unknown) {
    if(!Array.isArray(raw))return false;
    const commands=raw.filter(change=>change?.collection==='operations'||change?.collection==='operationsQuote');
    if(!commands.length)return false;
    authorize(live,p,'financePreview');
    authorize(live,p,'financeOperationsEdit');
    if(commands.some(change=>change.record?.type==='rate'))authorize(live,p,'financeApprove');
    return true;
  }
  function authorizeCommercialSchedule(live:any,p:string,raw:unknown) {
    const structure=Array.isArray(raw)&&raw.some(change=>['commercialYear','commercialScope'].includes(change?.collection));
    const annual=structure||Array.isArray(raw)&&raw.some(change=>['commercial','commercialDemand'].includes(change?.collection));
    if(annual){
      authorize(live,p,'financePreview');
      authorize(live,p,financeEditCapabilities.commercial);
    }
    if(structure)authorize(live,p,'financeVersionEdit');
    return annual;
  }
  function authorizeBudgetCommand(live:any,p:string,action:ReturnType<typeof budgetAction>){
    if(!action)return;
    authorize(live,p,action==='confirm'?'financeApprove':'financeBudgetEdit');
    if(action==='policy')authorize(live,p,'financeVersionEdit');
  }
  function authorizeDevelopmentCommitments(live:any,p:string,raw:unknown) {
    if(!Array.isArray(raw))return;
    for(const command of raw.filter(change=>change?.collection==='development'&&change?.action==='commitment')) {
      authorize(live,p,'financePreview');
      if(command.module==='engineering'||command.module==='validation')authorize(live,p,financeEditCapabilities[command.module as 'engineering'|'validation']);
    }
  }
  function authorizeReceivableTerms(live:any,p:string,raw:unknown) {
    if(!Array.isArray(raw)||!raw.some(change=>change?.collection==='receivableTerms'))return false;
    authorize(live,p,'financePreview');
    authorize(live,p,financeEditCapabilities.returns);
    return true;
  }
  function blockedCalculation(before:ReturnType<typeof calculateFinance>,after:ReturnType<typeof calculateFinance>,candidate:FinanceSnapshot,allowCommercialGaps=false) {
    return after.issues.find(issue=>issue.code==='missing_fx'&&issue.outputId.endsWith(':fx')&&before.outputs[issue.outputId]?.status!=='missing_fx')??
      after.issues.find(issue=>[':route_labor',':earned_recovery',':capital_basis',':piece-earned'].some(suffix=>issue.outputId.endsWith(suffix)))??
      (hasBusinessModel(candidate)?newBusinessErrors(before,after).find(issue=>!allowCommercialGaps||
        issue.message==='Error: Landed unit cost cannot be negative.'):undefined);
  }
  const draftGaps=(raw:unknown)=>Array.isArray(raw)&&(raw.every(change=>change?.collection==='bomAssembly')||raw.some(change=>change?.collection==='commercialYear'||change?.collection==='commercialScope'||
    change?.collection==='commercial'&&change.forecastInput===true));
  function revision(v:any,expected:any) {
    if(v.revision!==financeRevision(expected))invalid('Finance revision conflict; reload before retrying',409);
  }
  function evidence(live:any,p:string,id:string,op:string,body:any,before:any,after:any,revBefore:number|null,revAfter:number,context:WriteContext):FinanceWriteResult {
    const changeSetId=randomUUID(),hash=financeDigest(after),now=new Date().toISOString();
    const beforeHash=before?financeDigest(before):null;
    insert('changes',{id:changeSetId,project_id:p,version_id:id,operation:op,revision_before:revBefore,revision_after:revAfter,actor_uid:live.uid,
      reason:body.reason,occurred_at:now,before_sha256:beforeHash,after_sha256:hash,payload_json:encodeFinanceChange(db,p,id,op,beforeHash,before,after,revAfter,revBefore)});
    // Actor identity is derived from the live account; callers cannot forge audit attribution.
    audit(db,{...context,actorId:live.uid,actorUid:live.uid,actorName:live.name},'finance',id,
      before?{id,revision:revBefore,snapshotSha256:beforeHash}:null,
      {id,projectId:p,revision:revAfter,snapshotSha256:hash,changeSetId,status:version(p,id).status},{projectId:p,revisionBefore:revBefore,revisionAfter:revAfter});
    return {ok:true,id,projectId:p,revision:revAfter,status:version(p,id).status,changeSetId,snapshotSha256:hash,...state(p)};
  }
  function receipt(live:any,p:string,op:string,body:any,run:()=>any) {
    if(op.startsWith('save')&&budgetAction(body.changeSet)!=='confirm'&&
      !access.can(live,'financeVersionEdit',p)&&!moduleEditor(live,p))invalid('Finance edit capability required',403);
    const requestHash=financeDigest({operation:op,body});
    const row=db.prepare('SELECT * FROM finance_receipts WHERE project_id=? AND actor_uid=? AND request_key=?').get(p,live.uid,body.requestKey);
    if(row) {
      if(row.operation!==op||row.request_sha256!==requestHash)invalid('Idempotency key reused with a different request',409);
      // Recheck duties from committed evidence even when the version has since changed.
      const result=parse(row.result_json);
      if(op.startsWith('create')||op.startsWith('save')||op.startsWith('cqa_import')){const payload=financeHistoryEntry(db,p,result.changeSetId);changedRights(live,p,payload.before?.snapshot??null,payload.after.snapshot,op.startsWith('save')&&body.changeSet!==undefined);}
      if(op==='open_shared_draft'){
        authorize(live,p,'financeVersionEdit');
        if(body.snapshot!==undefined)changedRights(live,p,null,financeHistoryEntry(db,p,result.changeSetId).after.snapshot);
      }
      return result;
    }
    const result=run();
    if(result.changeSetId)insert('receipts',{project_id:p,actor_uid:live.uid,request_key:body.requestKey,operation:op,request_sha256:requestHash,result_json:canonicalFinance(result),created_at:new Date().toISOString()});
    return result;
  }
  function insertDraft(live:any,p:string,s:FinanceSnapshot,parentId:string|null,body:any,context:WriteContext,id=randomUUID()) {
    const now=new Date().toISOString();
    insert('versions',{id,project_id:p,parent_id:parentId,name:s.name,status:'draft',revision:0,currency:s.currency,currency_scale:s.currencyScale,
      basis:s.basis,as_of:s.asOf,dictionary_version:s.dictionaryVersion,calculation_version:s.calculationVersion,policy_json:canonicalFinance(s.policy),
      created_uid:live.uid,updated_uid:live.uid,approved_uid:null,created_at:now,updated_at:now,approved_at:null});
    replaceContent(p,id,s);
    return evidence(live,p,id,'create',body,null,{snapshot:s,status:'draft'},null,0,context);
  }
  function create(user:any,p:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p,'financeVersionEdit'),body=financeCommand(raw,['snapshot','parentId','parentRevision','name']);
      return receipt(live,p,'create',body,()=>{
        availableDraftSlot(p);
        let parent:FinanceSnapshot|undefined;
        if(body.parentId!==undefined&&body.parentId!==null) {financeKey(body.parentId);const v=version(p,body.parentId);revision(v,body.parentRevision);parent=snapshot(p,body.parentId);}
        else if(body.parentRevision!==undefined)invalid('Parent revision requires a parent',400);
        if(body.name!==undefined&&body.snapshot!==undefined)invalid('A name override is only valid when cloning a stored parent.');
        let s=body.snapshot===undefined&&parent?financeSnapshot({...parent,name:body.name??parent.name+' draft'},50000):financeSnapshot(body.snapshot);
        if(parent?.policy.fx&&!s.policy.fx&&!archived(s))s=financeSnapshot({...s,policy:{...s.policy,
          currencyScales:{...parent.policy.currencyScales,...s.policy.currencyScales},fx:parent.policy.fx}});
        if(s.policy.fx)s.calculationVersion=financeCalculationVersion(s);
        if(body.snapshot!==undefined)protectStructuredInputs(parent?.materialBom?parent:null,s);
        changedRights(live,p,null,s);
        return insertDraft(live,p,s,body.parentId??null,body,context);
      });
    });
  }
  function openSharedDraft(user:any,p:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p),body=financeCommand(raw,['snapshot','template']);
      const initialize=body.template!==undefined;
      if(initialize&&(body.template!=='blank-cny'||body.snapshot!==undefined))invalid('Choose a supported starting template or supply a snapshot.',400);
      if(initialize)authorize(live,p,'financeVersionEdit');
      if(!access.can(live,'financeVersionEdit',p)&&!moduleEditor(live,p))invalid('Finance edit capability required',403);
      return receipt(live,p,'open_shared_draft',body,()=>{
        const draft=sharedDraft(p),st=state(p);
        if(draft&&body.snapshot===undefined)return {ok:true,id:draft.id,revision:draft.revision,parentId:draft.parentId,
          projectId:p,status:draft.status,created:false,...st};
        if(pendingDrafts(p).length)invalid('Resolve the legacy finance draft candidates before editing this project.',409);
        if(draft)invalid('This project already has a shared finance draft. The supplied snapshot was not applied.',409);
        if(!access.can(live,'financeVersionEdit',p))invalid('Ask a finance version editor to open the shared draft for this project.',403);
        const parentId=st.approvedBaselineId;
        if(initialize&&parentId)invalid('The project now has an approved Case. Reopen project finance to use it.',409);
        if(parentId&&body.snapshot!==undefined)invalid('The shared draft must start from the latest approved Case.',409);
        if(!parentId&&!initialize&&body.snapshot===undefined)invalid('Initialize project finance with a starting snapshot before opening a shared draft.',409);
        const names=db.prepare('SELECT name FROM finance_versions WHERE project_id=?').all(p).map(row=>row.name);
        if(initialize&&names.length)invalid('The blank template is only available before the first finance version.',409);
        const source=parentId||initialize?draftStartingSnapshot(p,parentId,names):financeSnapshot(body.snapshot);
        if(!parentId){
          protectStructuredInputs(null,source);
          changedRights(live,p,null,source);
        }
        if(source.policy.fx)source.calculationVersion=financeCalculationVersion(source);
        const result=insertDraft(live,p,source,parentId,body,context);
        return {...result,parentId,created:true};
      });
    });
  }
  function draftStartingSnapshot(p:string,parentId:string|null,names:unknown[]):FinanceSnapshot {
    let sequence=names.length+1;
    while(names.includes('Case '+sequence))sequence++;
    const name='Case '+sequence;
    return parentId?financeSnapshot({...snapshot(p,parentId),name},50000):financeSnapshot({
      name,currency:'CNY',currencyScale:2,basis:'website',asOf:new Date().toISOString().slice(0,10),
      dictionaryVersion:'P01.1',calculationVersion:FINANCE_CALCULATION_VERSION,
      policy:{currencyScales:{CNY:2},cashFlowOriginPeriod:'year-0',rounding:'half_away_from_zero',rules:{model:'manufacturing',materialBomEntry:'shared'}},
      periods:[{key:'year-0',label:'Year 0',metadata:{ordinal:0}}],
      products:[],markets:[],lines:[],inputs:[],sources:[],events:[]
    });
  }
  function replaceSharedDraft(user:any,p:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p,'financeVersionEdit'),body=financeCommand(raw,['versionId','revision','stateRevision','parentId','parentRevision','template']);
      return receipt(live,p,'replace_shared_draft',body,()=>{
        const draft=sharedDraft(p),st=state(p);
        if(!draft||draft.id!==financeKey(body.versionId)||draft.revision!==financeRevision(body.revision)||
          st.stateRevision!==financeRevision(body.stateRevision))return invalid('The shared draft changed. Reload versions and review your selection.',409);
        let parentId:string|null=null;
        if(body.template!==undefined){
          if(body.template!=='blank-cny'||body.parentId!==undefined||body.parentRevision!==undefined)invalid('Choose one starting baseline.',400);
          if(db.prepare("SELECT 1 FROM finance_versions WHERE project_id=? AND discarded_at IS NULL AND (status='frozen' OR draft_access='history') LIMIT 1").get(p))
            invalid('Choose an available read-only version as the starting baseline.',409);
        }else{
          parentId=financeKey(body.parentId);
          const parent=version(p,parentId);
          if(parent.status!=='frozen'&&parent.draft_access!=='history')invalid('Choose an approved Case or read-only historical version.',409);
          revision(parent,body.parentRevision);
        }
        const names=db.prepare('SELECT name FROM finance_versions WHERE project_id=?').all(p).map(row=>row.name);
        const source=draftStartingSnapshot(p,parentId,names),id=randomUUID(),old=snapshot(p,draft.id);
        if(source.policy.fx)source.calculationVersion=financeCalculationVersion(source);
        const before={snapshot:old,status:draft.status,...st};
        evidence(live,p,draft.id,'discard_shared_draft',body,before,{...before,replacementId:id,selectedBaseId:parentId},draft.revision,draft.revision,context);
        db.prepare("UPDATE finance_versions SET discarded_at=?,draft_access='history' WHERE project_id=? AND id=?").run(new Date().toISOString(),p,draft.id);
        const result=insertDraft(live,p,source,parentId,body,context,id);
        setProjectState(p,{...st,currentVersionId:id});
        return {...result,...state(p),parentId,discardedId:draft.id};
      });
    });
  }
  function setProjectState(p:string,st:FinanceProjectState) {
    db.prepare('INSERT INTO finance_project_state(project_id,approved_baseline_id,current_version_id,revision) VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET approved_baseline_id=excluded.approved_baseline_id,current_version_id=excluded.current_version_id,revision=excluded.revision')
      .run(p,st.approvedBaselineId,st.currentVersionId,st.stateRevision+1);
  }
  function resolveSharedDraft(user:any,p:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p,'financeVersionEdit'),body=financeCommand(raw,['versionId','revision','stateRevision']);
      const id=financeKey(body.versionId);
      return receipt(live,p,'resolve_shared_draft',body,()=>{
        const v=version(p,id),st=state(p);
        revision(v,body.revision);
        if(st.stateRevision!==financeRevision(body.stateRevision))invalid('Finance project state conflict',409);
        const candidates=pendingDrafts(p).map(row=>row.id);
        if(!candidates.includes(id))invalid('Select a pending legacy draft candidate for this project.',409);
        const s=snapshot(p,id);
        db.prepare("UPDATE finance_versions SET draft_access='history' WHERE project_id=? AND draft_access='legacy_review' AND id<>?").run(p,id);
        db.prepare("UPDATE finance_versions SET draft_access='shared' WHERE project_id=? AND id=?").run(p,id);
        setProjectState(p,st);
        return evidence(live,p,id,'resolve_shared_draft',body,{snapshot:s,status:v.status,candidates,...st},
          {snapshot:s,status:v.status,sharedDraftId:id,historyIds:candidates.filter(candidate=>candidate!==id),...state(p)},v.revision,v.revision,context);
      });
    });
  }
  function save(user:any,p:string,id:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p),body=financeCommand(raw,['snapshot','revision','changeSet','effectivePeriod','candidateSha256','previewCalculationVersion','fxSettings']);
      if(body.fxSettings!==undefined)authorize(live,p,'financeVersionEdit');
      authorizeMaterialCommand(live,p,body.changeSet);
      const manufacturing=authorizeOperationsCommand(live,p,body.changeSet);
      authorizeCommercialSchedule(live,p,body.changeSet);
      authorizeDevelopmentCommitments(live,p,body.changeSet);
      authorizeReceivableTerms(live,p,body.changeSet);
      const action=budgetAction(body.changeSet);
      authorizeBudgetCommand(live,p,action);
      return receipt(live,p,'save:'+id,body,()=>{
        const v=version(p,id);revision(v,body.revision);writableDraft(v);
        const before=snapshot(p,id);
        if(body.fxSettings!==undefined){
          if(body.snapshot!==undefined||body.changeSet!==undefined)invalid('Save FX settings as a separate revision.');
          const {candidate,calculation}=fxCandidate(before,body.fxSettings);
          if(body.candidateSha256!==financeDigest(candidate))invalid('Preview this revision of the FX settings before saving.',409);
          const missing=calculation.issues.find(issue=>issue.code==='missing_fx'&&issue.outputId.endsWith(':fx'));
          if(missing)invalid('Finance FX: '+missing.message);
          db.prepare('UPDATE finance_versions SET currency=?,currency_scale=?,policy_json=?,calculation_version=?,revision=revision+1,updated_uid=?,updated_at=? WHERE project_id=? AND id=?')
            .run(candidate.currency,candidate.currencyScale,canonicalFinance(candidate.policy),candidate.calculationVersion,live.uid,new Date().toISOString(),p,id);
          return evidence(live,p,id,'save_fx',body,{snapshot:before,status:'draft'},{snapshot:candidate,status:'draft'},v.revision,v.revision+1,context);
        }
        if(body.snapshot!==undefined&&body.changeSet!==undefined)invalid('Choose either a snapshot or a compact changeSet.');
        const s=body.changeSet===undefined?financeSnapshot(body.snapshot):applyFinanceChanges(before,body.changeSet,body.effectivePeriod,live.uid).candidate;
        if(s.policy.fx)s.calculationVersion=financeCalculationVersion(s);
        if(body.changeSet===undefined)protectStructuredInputs(before,s);
        changedRights(live,p,before,s,body.changeSet!==undefined);
        let calculationSha256:string|undefined;
        if(body.changeSet!==undefined) {
          s.calculationVersion=financeCalculationVersion(s);
          if(body.previewCalculationVersion!==s.calculationVersion||body.candidateSha256!==financeDigest(s))invalid('Finance preview no longer matches this candidate or calculation version; preview again.',409);
          const calculation=calculateFinance(s);
          if((manufacturing||body.changeSet.some((c:any)=>c.collection==='bomMigrate'))&&financeDigest({...s,calculationVersion:before.calculationVersion})===financeDigest(before))
            return {ok:true,id,projectId:p,revision:v.revision,status:v.status,changeSetId:null,
              snapshotSha256:financeDigest(before),calculationSha256:financeDigest(calculation),calculationVersion:s.calculationVersion,...state(p)};
          const problem=action?null:blockedCalculation(calculateFinance(before),calculation,s,draftGaps(body.changeSet));
          if(problem)invalid('The candidate makes a calculation incomplete: '+problem.message);
          calculationSha256=financeDigest(calculation);
        }
        replaceContent(p,id,s);
        db.prepare('UPDATE finance_versions SET name=?,currency=?,currency_scale=?,basis=?,as_of=?,dictionary_version=?,calculation_version=?,policy_json=?,revision=revision+1,updated_uid=?,updated_at=? WHERE project_id=? AND id=?')
          .run(s.name,s.currency,s.currencyScale,s.basis,s.asOf,s.dictionaryVersion,s.calculationVersion,canonicalFinance(s.policy),live.uid,new Date().toISOString(),p,id);
        const result=evidence(live,p,id,'save',body,{snapshot:before,status:'draft'},{snapshot:s,status:'draft'},v.revision,v.revision+1,context);
        return calculationSha256?{...result,calculationSha256,calculationVersion:s.calculationVersion}:result;
      });
    });
  }
  // Only called by offline maintenance. No HTTP action dispatches mapping batches.
  function saveOfflineBomMappings(user:any,p:string,id:string,raw:unknown,context:WriteContext){
    return store.transaction(()=>{
      const live=authorize(user,p,'financeBomEdit'),body=financeCommand(raw,['revision','records']);
      return receipt(live,p,'bom_mappings:'+id,body,()=>{
        const v=version(p,id);revision(v,body.revision);writableDraft(v);
        const before=snapshot(p,id),candidate=structuredClone(before);
        if(!candidate.materialBom)return invalid('Select a migrated material BOM.');
        applyOfflineMappings(candidate.materialBom,body.records);
        if(financeDigest(before)===financeDigest(candidate))return {id,revision:v.revision,changeSetId:null};
        replaceContent(p,id,candidate);
        db.prepare('UPDATE finance_versions SET revision=revision+1,updated_uid=?,updated_at=? WHERE project_id=? AND id=?')
          .run(live.uid,new Date().toISOString(),p,id);
        return evidence(live,p,id,'bom_mappings',body,{snapshot:before,status:'draft'},{snapshot:candidate,status:'draft'},v.revision,v.revision+1,context);
      });
    });
  }
  function fxCandidate(before:FinanceSnapshot,value:unknown){
    if(archived(before))invalid('CQA workbook versions retain the approved workbook FX basis.');
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='currency,snapshot')
      return invalid('Finance FX: provide a Case currency and snapshot.');
    const settings=value as {currency:string;snapshot:unknown};
    const currencyScales={...financeCurrencyScales,...before.policy.currencyScales};
    const candidate=financeSnapshot({...before,currency:settings.currency,currencyScale:currencyScales[settings.currency],
      policy:{...before.policy,currencyScales,fx:settings.snapshot}},50000);
    if(!candidate.policy.fx)invalid('Finance FX: snapshot required.');
    candidate.calculationVersion=financeCalculationVersion(candidate);
    return {candidate,calculation:calculateFinance(candidate)};
  }
  function previewFx(user:any,p:string,id:string,raw:unknown){
    return store.transaction(()=>{
      authorize(user,p,'financeVersionEdit');
      const body=financeCommand(raw,['revision','fxSettings']),v=version(p,id);
      revision(v,body.revision);writableDraft(v);
      const before=snapshot(p,id),{candidate,calculation}=fxCandidate(before,body.fxSettings);
      const original=calculateFinance(before),keys=['revenue','total_cost','operating_profit','operating_margin','npv','peak_funding_requirement'];
      const pick=(report:typeof original)=>Object.fromEntries(keys.filter(key=>report.metrics[key]).map(key=>[key,report.metrics[key]]));
      return {revision:v.revision,candidateSha256:financeDigest(candidate),before:pick(original),after:pick(calculation),
        equivalences:fxEquivalences(candidate.policy.currencyScales,candidate.policy.fx!),
        missingFx:[...new Set(calculation.issues.filter(issue=>issue.code==='missing_fx'&&issue.outputId.endsWith(':fx')).map(issue=>issue.message))]};
    });
  }
  function preview(user:any,p:string,id:string,raw:unknown,compactPanel=false,timings?:FinanceTimings) {
    return store.transaction(()=>{
      const live=authorize(user,p),body=financeCommand(raw,['snapshot','revision','changeSet','effectivePeriod','clientSequence','panelProjection']);
      authorizeMaterialCommand(live,p,body.changeSet);
      if(body.panelProjection!==undefined&&body.panelProjection!=='impact')invalid('Unsupported finance preview projection.');
      const action=budgetAction(body.changeSet);
      authorize(live,p,action==='confirm'?'financeApprove':'financePreview');
      authorizeBudgetCommand(live,p,action);
      const v=version(p,id);
      authorizeDevelopmentCommitments(live,p,body.changeSet);
      const annual=authorizeCommercialSchedule(live,p,body.changeSet);
      const receivable=authorizeReceivableTerms(live,p,body.changeSet);
      if(annual||receivable||v.status==='draft'||Array.isArray(body.changeSet)&&body.changeSet.some((c:any)=>['bomQuote','bomSelect','bomAssembly','bomUsage','bomSupply','bomMigrate'].includes(c?.collection)))writableDraft(v);
      const manufacturing=authorizeOperationsCommand(live,p,body.changeSet);
      revision(v,body.revision);
      const {source:before,calculation:beforeCalculation}=timeFinance(timings,'preview_saved_case',()=>calculated(p,id,v.revision));
      if(body.snapshot!==undefined&&body.changeSet!==undefined)invalid('Choose either a snapshot or a compact changeSet.');
      if(body.clientSequence!==undefined&&(!Number.isSafeInteger(body.clientSequence)||body.clientSequence<0))invalid('Invalid preview clientSequence.');
      const prepared=body.changeSet===undefined?null:applyFinanceChanges(before,body.changeSet,body.effectivePeriod,live.uid);
      const candidate=prepared?.candidate??financeSnapshot(body.snapshot);
      if(!prepared)protectStructuredInputs(before,candidate);
      const changes=changedRights(live,p,before,candidate,!!prepared);
      if(prepared)candidate.calculationVersion=financeCalculationVersion(candidate);
      const candidateCalculation=timeFinance(timings,'preview_candidate',()=>calculateFinance(candidate));
      const fields=prepared?.fields??changes.map(r=>({collection:r.collection,key:r.key,before:r.before,after:r.after}));
      const impact=timeFinance(timings,'preview_impact',()=>previewImpact(beforeCalculation,candidateCalculation,fields,
        compactPanel&&body.panelProjection==='impact'));
      const receivableImpact=receivable?receivableTermsImpact(before,candidate,fields.filter(field=>field.collection==='receivableTerms')):undefined;
      const commercial=annual&&compactPanel?{
        before:commercialWorkspace(before,beforeCalculation,businessInputs(before)),
        after:commercialWorkspace(candidate,candidateCalculation,businessInputs(candidate))
      }:undefined;
      const bom=compactPanel&&fields.some(field=>String(field.metricKey??'').startsWith('p08.')&&
        businessFields[String(field.metricKey).slice(4) as keyof typeof businessFields]?.[0]==='bom')?(()=>{
        const basis=bomBaseline(p,v.parent_id);
        return {before:bomWorkspace(before,beforeCalculation,basis),after:bomWorkspace(candidate,candidateCalculation,basis)};
      })():undefined;
      const operations=manufacturing&&prepared?(()=>{
        const period=prepared.effectivePeriod.from,product=prepared.fields[0]?.productKey??null;
        const evidence=access.read(live,p,'timing')?operationsEvidence(store,p,before):null;
        const values=(s:FinanceSnapshot,report:ReturnType<typeof calculateFinance>,key:string|null)=>{
          const overview=operationsOverview(s,report,period,key,evidence)!;
          return {share:overview.share,direct:overview.direct,weighted:overview.weighted,investment:overview.investment.tenThousands};
        };
        return {before:values(before,beforeCalculation,null),after:values(candidate,candidateCalculation,null),
          productBefore:values(before,beforeCalculation,product),productAfter:values(candidate,candidateCalculation,product)};
      })():null;
      return {projectId:p,versionId:id,revision:v.revision,requestKey:body.requestKey,clientSequence:body.clientSequence??0,
        candidateSha256:financeDigest(candidate),calculationSha256:financeDigest(candidateCalculation),calculationVersion:candidateCalculation.calculationVersion,
        saveBlocked:!action&&!!blockedCalculation(beforeCalculation,candidateCalculation,candidate,draftGaps(body.changeSet)),
        effectivePeriod:prepared?.effectivePeriod??null,changes,calculationStatus:'calculated',persisted:false,before:beforeCalculation,candidate:candidateCalculation,
        ...impact,...(receivableImpact?{receivableImpact}:{}),...(commercial?{commercial}:{}),...(bom?{bom}:{}),operations,affectedYears:candidate.periods.filter(period=>impact.affectedPeriods.includes(period.key)).map(period=>({periodKey:period.key,label:period.label,ordinal:period.metadata.ordinal,calendarYear:period.metadata.calendarYear??null}))};
    });
  }
  function newBusinessErrors(before:ReturnType<typeof calculateFinance>,after:ReturnType<typeof calculateFinance>) {
    return after.issues.filter(issue=>issue.code==='missing_input'&&
      (before.outputs[issue.outputId]?.value!=null||issue.message==='Error: Landed unit cost cannot be negative.'));
  }
  function validateCommercialApproval(s:FinanceSnapshot) {
    const entries=commercialEntryWorkspace(s,businessInputs(s));
    const managedPeriods=new Set(s.periods.filter(period=>period.metadata.commercialYear===true).map(period=>period.key));
    const planned=new Set(s.inputs.filter(row=>isBusiness(row)&&row.conversion.forecastInput===true)
      .map(row=>JSON.stringify([row.productKey,row.marketKey,row.periodKey])));
    if(!planned.size&&!managedPeriods.size)return;
    const projection=commercialWorkspace(s,calculateFinance(s),businessInputs(s));
    const child=(row:typeof entries.rows[number])=>entries.products.some(product=>product.key===row.product);
    for(const period of entries.periods){
      const rows=entries.rows.filter(row=>row.period===period.key&&child(row));
      if(managedPeriods.has(period.key)){
        const prior=entries.periods[entries.periods.indexOf(period)-1]?.key;
        const previous=entries.rows.filter(row=>row.period===prior&&child(row));
        if(!rows.length)invalid(period.label+' · Add a commercial forecast before approval.');
        for(const scope of previous)if(!rows.some(row=>row.market===scope.market&&row.product===scope.product))
          invalid(period.label+' · Add a commercial forecast for '+scopeLabel(scope)+'.');
      }
      for(const row of rows){
        if(!managedPeriods.has(period.key)&&!planned.has(JSON.stringify([row.product,row.market,row.period])))continue;
        const forecast=projection.markets.find(item=>item.period===period.key&&item.product===row.product&&item.market===row.market);
        const missing=[...(forecast?.volume==null?['volume assumptions']:[]),
          ...(forecast?.unitPrice==null?['selling price']:[]),...(!row.reference?['source reference']:[])];
        if(missing.length)invalid(period.label+' · '+scopeLabel(row)+' · Complete '+missing.join(', ')+' before approval.');
      }
    }
    function scopeLabel(row:typeof entries.rows[number]) {
      return (entries.products.find(p=>p.key===row.product)?.label??row.product)+' / '+
        (entries.markets.find(m=>m.key===row.market)?.label??row.market);
    }
  }
  function panelPreview(user:any,p:string,id:string,raw:unknown,timings?:FinanceTimings) {
    const {before,candidate,comparison,...response}=preview(user,p,id,raw,true,timings);
    type DeltaMap=typeof comparison.metrics;
    const small=(values:DeltaMap)=>Object.fromEntries(Object.entries(values).map(([key,metric])=>{
      const amount=(value:typeof metric.before|typeof metric.delta)=>value?
        {value:value.value,displayValue:value.displayValue,status:value.status,unit:value.unit,
          ...('details' in value?{details:value.details}:{})}:null;
      return [key,{before:amount(metric.before),after:amount(metric.after),delta:amount(metric.delta)}];
    }));
    const annual=response.fields.filter(field=>field.referenceAfter!==undefined);
    const scoped=new Set([...response.affectedProducts,...annual.map(field=>field.productKey)]);
    const commercialRevenue=[...new Map(annual.map(field=>[JSON.stringify([field.productKey,field.marketKey]),field])).values()].map(field=>{
      const {productKey:product,marketKey:market}=field;
      const metric='market_revenue_'+market;
      const total=(report:typeof before)=>{
        let sum=Decimal.from(0);
        for(const row of report.products[product]?.periodic??[]){
          const revenue=row[metric];
          if(!revenue)continue;
          if(!revenue.exact)return null;
          sum=sum.add(new Decimal(BigInt(revenue.exact.numerator),BigInt(revenue.exact.denominator)));
        }
        return sum;
      };
      const prior=total(before),next=total(candidate);
      const scale=candidate.products[product]?.periodic.find(row=>row[metric]?.displayValue)?.[metric].displayValue?.split('.')[1]?.length??0;
      const delta=prior&&next?next.sub(prior):null;
      return {product,market,unit:candidate.currency,delta:delta?.text(scale)??null};
    });
    const {changes,...panel}=response;
    return {...panel,...(panel.impactLinks?{}:{changes}),...(annual.length?{commercialRevenue}:{}),candidate:{periods:candidate.periods},comparison:{compatible:comparison.compatible,metrics:small(comparison.metrics),
      periodic:comparison.periodic.map(small),budget:small(comparison.budget),products:Object.fromEntries(
        Object.entries(comparison.products).filter(([key])=>scoped.has(key)).map(([key,value])=>
          [key,{metrics:small(value.metrics),periodic:value.periodic.map(small)}]))}};
  }
  function readCalculation(user:any,p:string,id:string,expected?:number) {
      authorize(user,p);const v=version(p,id);if(expected!==undefined)revision(v,expected);
      const s=snapshot(p,id),result=calculateFinance(s);
      return {projectId:p,versionId:id,revision:v.revision,snapshotSha256:financeDigest(s),calculationSha256:financeDigest(result),calculation:result};
  }
  function calculation(user:any,p:string,id:string,expected?:number) {
    return store.transaction(()=>readCalculation(user,p,id,expected));
  }
  function projectCalculations(user:any,p:string) {
    return store.transaction(()=>{authorize(user,p);const st=state(p);return {projectId:p,...st,
      baseline:st.approvedBaselineId?readCalculation(user,p,st.approvedBaselineId):null,current:st.currentVersionId?readCalculation(user,p,st.currentVersionId):null};});
  }
  function bomBaseline(p:string,parentId:string|null) {
    return parentId&&db.prepare("SELECT 1 FROM finance_versions WHERE project_id=? AND id=? AND status='frozen'").get(p,parentId)?snapshot(p,parentId):null;
  }
  function workspace(user:any,p:string,query:URLSearchParams,timings?:FinanceTimings) {
    return store.transaction(()=>{
      const live=authorize(user,p),projectInfo=project(live,p);
      return workspaceData(live,p,query,projectInfo,timings);
    });
  }
  const workspaceGeneration=randomUUID();
  function conditionalBomWorkspace(user:any,p:string,query:URLSearchParams,validator:string|undefined,timings?:FinanceTimings) {
    return store.transaction(()=>{
      const live=authorize(user,p),projectInfo=project(live,p);
      const etag=timeFinance(timings,'bom_validator',()=>{
        const scope=new URLSearchParams(query);scope.sort();
        const {can}=access.snapshot(live),attachmentRead=access.read(live,p,'timing');
        return '"'+financeDigest({generation:workspaceGeneration,actor:live.uid,epoch:live.authEpoch,projectInfo,
          title:store.get('projects',p).title,scope:scope.toString(),permissions:financeCapabilities.filter(capability=>can(capability,p)),attachmentRead,
          attachments:attachmentRead?bomEvidenceFiles(store,p):[]})+'"';
      });
      return {etag,data:validator===etag?null:workspaceData(live,p,query,projectInfo,timings)};
    });
  }
  function workspaceData(live:any,p:string,query:URLSearchParams,projectInfo:ReturnType<typeof project>,timings?:FinanceTimings) {
      const requestedBaseline=query.get('baseline'),requestedVersion=query.get('version');
      const module=query.get('module'),isComparison=module==='compare',isDashboard=!module;
      const approved=projectInfo.versions.filter(v=>v.status==='frozen');
      const preferredBaseline=approved.find(v=>v.id===requestedBaseline)?.id??projectInfo.approvedBaselineId;
      const currentId=projectInfo.versions.find(v=>v.id===requestedVersion)?.id??projectInfo.currentVersionId??
        (preferredBaseline?(isDashboard?preferredBaseline:null):projectInfo.sharedDraft.version?.id??null);
      const baselineId=requestedBaseline==='none'||isDashboard&&!currentId?null:preferredBaseline===currentId
        ?approved.findLast(v=>v.id!==currentId)?.id??null:preferredBaseline;
      const invalidBaseline=!!(requestedBaseline&&requestedBaseline!=='none'&&!approved.some(v=>v.id===requestedBaseline));
      const screen=query.get('shape')==='screen';
      const projectReport=(source:FinanceSnapshot,report:ReturnType<typeof calculateFinance>)=>
        screen?screenReport(source,report,module??''):workspaceReport(source,report);
      const currencyOptions={...financeCurrencyScales,...projectInfo.versions.reduce<Record<string,number>>((codes,item)=>
        ({...codes,[item.currency]:item.currencyScale}),{})};
      const requestedDisplay=query.get('displayCurrency');
      const cache=new Map<string,ReturnType<typeof load>>();
      function load(id:string) {
        const details=projectInfo.versions.find(v=>v.id===id)!;
        const result=timeFinance(timings,'case_calculation',()=>calculated(p,id,details.revision,isComparison));
        return {...result,view:{details,fxBasis:financeFxBasis(result.source),...projectReport(result.source,result.calculation)}};
      }
      function selected(id:string|null) {
        if(!id)return null;
        const item=cache.get(id)??load(id);cache.set(id,item);return item;
      }
      const baseline=selected(baselineId),current=selected(currentId),active=current??baseline;
      const sources=new Map(active?.source.sources.map(source=>[source.key,source]));
      const businessModule=module==='factory-costs'?'factory':module;
      const versionIds=new Set(projectInfo.versions.map(version=>version.id));
      const from=query.get('from')??(requestedBaseline==='none'?'none':baselineId??projectInfo.versions[0]?.id??null);
      const to=query.get('to')??currentId??projectInfo.versions.at(-1)?.id??null;
      const aa=isComparison&&from&&versionIds.has(from)?selected(from):null;
      const zz=isComparison&&to&&versionIds.has(to)?selected(to):null;
      Object.assign(currencyOptions,baseline?.source.policy.currencyScales,current?.source.policy.currencyScales,
        aa?.source.policy.currencyScales,zz?.source.policy.currencyScales);
      if(requestedDisplay!==null&&!Object.hasOwn(currencyOptions,requestedDisplay))invalid('Unsupported finance display currency.');
      const displayCurrency=requestedDisplay??(isComparison?zz?.source.currency:active?.source.currency)??null;
      const shown=(item:typeof active)=>{
        if(!item||!displayCurrency||!isDashboard&&module!=='returns'||module==='returns'&&displayCurrency===item.calculation.currency)return item;
        const calculation=displayFinance(item.calculation,item.source,displayCurrency,item.source,currencyOptions);
        return {...item,calculation,view:{details:item.view.details,fxBasis:item.view.fxBasis,...projectReport(item.source,calculation)}};
      };
      const displayedBaseline=shown(baseline),displayedCurrent=shown(current);
      const commercialSaveKey=module==='commercial'||module==='bom'?query.get('saveRequestKey'):null;
      const savedCommand=commercialSaveKey!==null&&active?db.prepare(`SELECT result_json FROM finance_receipts
        WHERE project_id=? AND actor_uid=? AND request_key=? AND operation=?`)
        .get(p,live.uid,financeKey(commercialSaveKey),'save:'+active.view.details.id):undefined;
      const comparison=!isComparison&&(!screen||isDashboard||module==='budget')&&displayedBaseline&&displayedCurrent
        ?workspaceComparison(displayedBaseline.calculation,displayedCurrent.calculation):null;
      const nativeView=(original:typeof active,displayed:typeof active)=>isDashboard&&original&&displayed&&
        original.view.currency!==displayed.view.currency&&displayed.calculation.issues.some(issue=>issue.code==='missing_fx')
        ?original.view:null;
      const dashboardComparison=isDashboard&&displayedBaseline&&displayedCurrent?{
        marginChanges:comparison?.compatible&&displayedBaseline.view.model===displayedCurrent.view.model
          ?dashboardMarginChanges(displayedBaseline.calculation,displayedCurrent.calculation):{},
        nativeBaseline:nativeView(baseline,displayedBaseline),nativeCurrent:nativeView(current,displayedCurrent)
      }:null;
      const mode=financeFxMode(query.get('fxMode'));
      const fxComparison=aa&&zz&&displayCurrency?compareFinanceFx(
        {snapshot:aa.source,report:aa.calculation,inputs:aa.bridge!},{snapshot:zz.source,report:zz.calculation,inputs:zz.bridge!},
        displayCurrency,mode,query.get('cutoff'),query.get('compareProduct')):null;
      const comparisonReport=aa&&zz?(()=>{
        const result=financeBridges({snapshot:aa.source,report:aa.calculation,inputs:aa.bridge!},
          {snapshot:zz.source,report:zz.calculation,inputs:zz.bridge!},query.get('cutoff'),query.get('compareProduct'));
        const {links,changes}=comparisonSources(aa.source,zz.source,aa.calculation,zz.calculation,{product:result.product});
        const withLinks=(bridge:NonNullable<typeof result.data>['profit'])=>bridge&&({...bridge,byDriver:bridge.byDriver.map(row=>({...row,
          details:row.details.map(({evidence,...item})=>({...item,before:links('before',evidence.before,item.period),
            after:links('after',evidence.after,item.period)}))}))});
        return {...result,before:aa.view.details,after:zz.view.details,changes,
          data:result.data&&{...result.data,profit:withLinks(result.data.profit),npv:withLinks(result.data.npv)}};
      })():null;
      const sourceKind=query.get('traceKind'),traceKey=query.get('traceKey'),traceRevision=query.get('traceRevision');
      const traceSide=query.get('traceSide');
      const traceVersion=traceSide==='before'?
        query.get('compareReturn')==='1'&&from&&versionIds.has(from)?selected(from):baseline:
        traceSide==='after'?current:active;
      const locatedSource=traceVersion&&traceKey&&(sourceKind==='input'||sourceKind==='event'||sourceKind==='source'||sourceKind==='policy')?
        financeSourceIndex(traceVersion.source).details(sourceKind,traceKey,query.get('tracePeriod')):null;
      const sourceTrace=traceSide&&locatedSource?.link.route!==module?null:locatedSource;
      const sourceRevisionChanged=!!(sourceTrace&&traceRevision!==null&&traceRevision!==String(traceVersion?.view.details.revision));
      const businessSections=['commercial','bom','factory'];
      const businessRows=active&&businessSections.includes(businessModule??'')?businessInputs(active.source):[];
      const materialSchedule=active&&module==='bom'?materialCostSchedule(active.calculation,businessRows):[];
      const effectivePeriod=active?.view.periods.find(item=>item.key===query.get('period'))?.key??active?.view.periods[1]?.key;
      const bomComponents=active&&module==='bom'&&access.read(live,p,'timing')?sourceBomComponents(store,p,active.source,effectivePeriod):[];
      const bomSourceReferences=active&&module==='bom'?bomReferences(active.source,effectivePeriod):{};
      const bom=active&&module==='bom'&&active.source.policy.rules.model!=='cash_series'?bomWorkspace(active.source,active.calculation,
        active.view.details.status==='draft'?bomBaseline(p,active.view.details.parentId):null,businessRows):null;
      const firstPeriod=bom&&active?active.source.periods.find(period=>period.metadata.ordinal===1)?.key:undefined;
      const bomHasSourceBreakdown=!!(bom&&active&&Object.keys(firstPeriod===effectivePeriod?bomSourceReferences:
        bomReferences(active.source,firstPeriod)).length);
      if(bom&&active&&bomHasSourceBreakdown&&access.read(live,p,'timing')){
        const components=firstPeriod===effectivePeriod?bomComponents:sourceBomComponents(store,p,active.source,firstPeriod);
        const componentIndex=new Map(components.map(row=>[JSON.stringify([row.product,row.market,row.sheet+'!'+row.row]),row]));
        for(const line of bom.lines){
          if(line.period!==firstPeriod)continue;
          const component=componentIndex.get(JSON.stringify([line.product,line.market,line.archiveAddress]));
          if(component){line.name=component.name;line.supplier=component.supplier;line.part=component.part;}
        }
      }
      const factoryCosts=active&&module==='factory-costs'&&effectivePeriod?
        factoryCostWorkspace(active.source,active.calculation,businessRows,effectivePeriod,query.get('product'),query.get('factoryHorizon')==='1'):[];
      const operationPeriod=effectivePeriod;
      const operations=active&&module==='operations'&&operationPeriod?
        timeFinance(timings,'operation_rows',()=>operationsWorkspace(active.source,active.calculation,operationPeriod,query.get('product'))):null;
      const opEvidence=active&&operations&&access.read(live,p,'timing')?operationsEvidence(store,p,active.source,timings):null;
      const operationOverview=active&&operations&&operationPeriod?
        timeFinance(timings,'operation_summary',()=>operationsOverview(active.source,active.calculation,operationPeriod,query.get('product'),opEvidence)):null;
      const operationAssets=active&&operations?capitalAssets(active.source).flatMap(row=>{
        const asset=row.conversion.capital;
        return asset.lineId?[{line:asset.lineId,key:row.key,title:asset.title,products:asset.allocations.map(item=>item.productKey)}]:[];
      }):[];
      const productionPeriod=active?.source.periods.some(row=>row.key===operationPeriod&&Number(row.metadata.ordinal)>0);
      const canOperate=!!operations&&!!productionPeriod&&access.can(live,'financePreview',p)&&access.can(live,'financeOperationsEdit',p);
      const operationCapital=active&&operations?timeFinance(timings,'operation_investment',()=>manufacturingInvestmentWorkspace(active.source,active.calculation)):null;
      const operationYears=active&&operations&&query.get('operationsHorizon')==='1'?active.source.periods
        .filter(p=>Number(p.metadata.ordinal)>0).map(p=>({period:p.key,scopes:p.key===operationPeriod?operations:
          operationsWorkspace(active.source,active.calculation,p.key,query.get('product'))??[]})):null;
      const quoteEvidence=active&&isDevelopmentModule(module)&&supportsDevelopment(active.source)&&hasReviewedTemplate(active.source)&&
        access.read(live,p,'timing')?reviewedDevelopmentEvidence(store,p):null;
      const development=active&&isDevelopmentModule(module)&&supportsDevelopment(active.source)?
        developmentWorkspace(active.source,active.calculation,module,query.get('period'),query.get('product'),query.get('source'),quoteEvidence):null;
      const developmentRights=Object.fromEntries((['engineering','prototypes','validation'] as const).map(key=>
        [key,!!development&&access.can(live,'financePreview',p)&&access.can(live,financeEditCapabilities[key],p)]));
      const returnsProduct=query.get('product');
      const capital=active&&(module==='investment'&&supportsCapital(active.source)||
        module==='returns'&&(supportsCapital(active.source)||active.source.policy.rules.model==='cash_series'))?
        capitalWorkspace(active.source,active.calculation,returnsProduct,query.get('source'),module==='investment',
          module==='investment'?query.get('period'):effectivePeriod??null,
          module==='returns'?(displayedCurrent??displayedBaseline)?.calculation:undefined):null;
      const reviewIrr=!!capital&&module==='returns'&&query.get('returnDetail')==='irr';
      const returnControls=reviewIrr&&active&&!returnsProduct&&hasReviewedTemplate(active.source)&&access.read(live,p,'timing')?
        reviewedReturnControls(store,p):null;
      const returnChecks=reviewIrr?projectInfo.versions.filter(row=>row.model==='cash_series'&&row.id!==active?.view.details.id).map(row=>{
        const version=selected(row.id)!;
        const report=version.calculation,focus=returnsProduct?report.products[returnsProduct]:report;
        const irr=focus?.metrics.irr,terminal=focus?.periodic.at(-1)?.cash_flow;
        return {id:row.id,name:row.name,currency:report.currency,period:version.view.periods.at(-1)?.label??'',
          irr:irr?.value!=null?Decimal.from(irr.value).mul(Decimal.from(100)).text(6):null,status:irr?.status??'missing_input',
          terminal:terminal?.value??null};
      }):[];
      const capitalRights={investment:!!capital&&access.can(live,'financePreview',p)&&access.can(live,'financeInvestmentEdit',p),
        returns:!!capital&&!!active&&supportsCapital(active.source)&&access.can(live,'financePreview',p)&&access.can(live,'financeReturnsEdit',p)};
      const budget=active&&module==='budget'?budgetWorkspace(active.source,active.calculation,live.uid,
        active.view.productLabels.find(item=>item.key===query.get('product'))?.key,
        active.view.periods.find(item=>item.key===query.get('period'))?.key):null;
      const budgetEdit=!!budget&&access.can(live,'financePreview',p)&&access.can(live,'financeBudgetEdit',p);
      const budgetRights={edit:budgetEdit,setup:budgetEdit&&access.can(live,'financeVersionEdit',p),
        confirm:!!budget&&access.can(live,'financeApprove',p)};
      const budgetActors=budget?Object.fromEntries([...new Set(budget.scopes.flatMap(scope=>scope.postings.flatMap(({entry})=>
        entry.type==='allocation'||entry.type==='cost'?[...entry.makers,...(entry.confirmedBy?[entry.confirmedBy]:[])]:[])))].map(uid=>
        [uid,accountByUid(store,uid)?.name??uid])):{};
      const visibleBusiness=businessRows.filter(input=>input.module===businessModule&&(input.periodKey===effectivePeriod||
        input.conversion.businessField==='tooling'||businessModule==='commercial'&&!query.get('source')));
      const applicablePeriods=new Map<string,string[]>();
      const scopedBusiness=new Map<string,Map<string,typeof visibleBusiness[number]>>();
      for(const row of businessRows){
        const identity=row.conversion.businessGroup+':'+row.metricKey;
        const periods=applicablePeriods.get(identity)??[];
        periods.push(row.periodKey);applicablePeriods.set(identity,periods);
      }
      for(const row of visibleBusiness){
        const group=row.conversion.businessGroup+':'+row.periodKey;
        const items=scopedBusiness.get(group)??new Map();
        items.set(row.conversion.businessField,row);scopedBusiness.set(group,items);
      }
      const legacy=active?.source.inputs.filter(input=>(!screen||input.module===businessModule)&&!isBusiness(input)&&supportsFinanceDriver(active.source,input.metricKey)&&!replacedFinanceDriver(active.source,input))??[];
      const previewAllowed=access.can(live,'financePreview',p);
      const editableModules=new Set([...new Set([...legacy,...visibleBusiness].map(input=>input.module))]
        .filter(name=>previewAllowed&&access.can(live,financeEditCapabilities[name],p)));
      const inputs=[...legacy,...visibleBusiness].map(input=>{
        const source=sources.get(input.sourceKey);
        const business=isBusiness(input)?input.conversion:null;
        const applicable=business?applicablePeriods.get(business.businessGroup+':'+input.metricKey)??[]:null;
        const fx=business&&input.currency?businessFx(active!.source,input.currency,input.periodKey):null;
        const siblings=business?scopedBusiness.get(business.businessGroup+':'+input.periodKey):null;
        const quote=siblings?.get('part_price'),quantity=siblings?.get('part_quantity'),adjustment=siblings?.get('landed_adjustment');
        const costFx=business?.businessField==='part_price'?fx:null;
        const adjustmentFx=adjustment?.currency?businessFx(active!.source,adjustment.currency,adjustment.periodKey):null;
        const landed=quote&&quantity&&adjustment&&costFx&&adjustmentFx?Decimal.from(quantity.value)
          .mul(Decimal.from(quote.value).mul(costFx.rate).add(Decimal.from(adjustment.value).mul(adjustmentFx.rate))).text(10):null;
        return {key:input.key,metricKey:input.metricKey,module:input.module,unit:input.unit,value:input.value,
          productKey:input.productKey,marketKey:input.marketKey,periodKey:input.periodKey,lineKey:input.lineKey,currency:input.currency,
          valueKind:input.valueKind,business,applicable,landed,label:business?businessFields[business.businessField][1]:null,
          fx:fx?{rate:fx.rate.text(),source:[fx.source?.sheet,fx.source?.cell].filter(Boolean).join('!')||fx.source?.externalKey||
            (active?.source.policy.fx&&input.currency!==(archived(active.source)?'CNY':active.source.currency)?'Version FX snapshot':null)}:null,
          overrides:input.conversion.p06Overrides??{},acrossPeriods:input.metricKey.startsWith('cqa.operations.'),
          source:source?{key:source.key,sheet:source.sheet,cell:source.cell,observation:source.observation,reference:source.externalKey}:null,
          canPreview:!business?.referenceOnly&&editableModules.has(input.module)};
      });
      const canAdd=active&&active.view.details.draftAccess==='shared'&&businessSections.includes(businessModule??'')&&
        (archived(active.source)?businessModule==='bom':active.source.policy.rules.model==='manufacturing')&&
        access.can(live,'financePreview',p)&&access.can(live,financeEditCapabilities[businessModule as FinanceModule],p);
      const commercial=active&&module==='commercial'?commercialWorkspace(active.source,active.calculation,businessRows):null;
      const moduleComparison=screen&&!traceSide&&baseline&&current&&financeComparisonModules.some(item=>item===module)?(()=>{
        const labels=(dimension:'products'|'periods'|'markets'|'lines')=>[...new Map([...baseline.source[dimension],...current.source[dimension]]
          .map(({key,label})=>[key,{key,label}])).values()];
        const periods=labels('periods'),products=labels('products'),markets=labels('markets');
        const selected=(name:string,options:{key:string}[])=>options.find(item=>item.key===query.get(name))?.key??null;
        const scope={route:module!,product:selected('product',products),period:selected('period',periods),market:selected('market',markets)};
        const {changes}=comparisonSources(baseline.source,current.source,baseline.calculation,current.calculation,scope);
        const priorCommercial=commercial&&commercialWorkspace(baseline.source,baseline.calculation,businessInputs(baseline.source));
        const sales=priorCommercial&&commercial?{beforeCurrency:priorCommercial.currency,afterCurrency:commercial.currency,
          values:commercialVersionChanges(priorCommercial,commercial,scope)}:null;
        return {before:baseline.view.details,after:current.view.details,changes,periods,products,markets,lines:labels('lines'),sales};
      })():null;
      const {sharedDraft}=projectInfo;
      const canClone=!!active&&active.view.details.draftAccess!=='shared'&&!sharedDraft.candidates.length&&
        (sharedDraft.version?sharedDraft.canCreate||sharedDraft.canEditModules:sharedDraft.canCreate&&!!sharedDraft.parent);
      return {...projectInfo,title:store.get('projects',p).title,baseline:displayedBaseline?.view??null,current:displayedCurrent?.view??null,inputs,
        ...(savedCommand?{commercialSaveReceipt:parse(savedCommand.result_json) as FinanceWriteResult}:{}),
        businessPeriod:effectivePeriod??null,archived:active?archived(active.source):false,canAdd:!!canAdd,canClone:!!canClone,businessFields,commercial,bom,bomHasSourceBreakdown,materialSchedule,factoryCosts,bomComponents,bomSourceReferences,
        ...(canAdd&&module==='commercial'&&active?{commercialEntry:{
          ...commercialEntryWorkspace(active.source,businessRows),
          canEditYears:access.can(live,'financeVersionEdit',p)
        }}:{}),
        ...(!canAdd&&commercial&&active?{commercialBrowse:{
          ...commercialEntryWorkspace(active.source,businessRows),canEditYears:false
        }}:{}),
        operations,operationYears,operationPeriod,operationAssets,operationCapital,operationOverview,canOperate,canCalibrate:canOperate&&access.can(live,'financeApprove',p),development,developmentRights,capital,capitalRights,returnControls,returnChecks,
        budget,budgetRights,budgetActors,comparisonReport,moduleComparison,fxComparison,sourceTrace,
        sourceTraceVersion:sourceTrace?traceVersion?.view.details??null:null,sourceRevisionChanged,displayCurrency,currencyOptions,
        fxCurrencyOptions:{...financeCurrencyScales,...active?.source.policy.currencyScales},
        fxBasis:active?financeFxBasis(active.source):null,
        canEditFx:!!active&&active.view.details.draftAccess==='shared'&&!archived(active.source)&&sharedDraft.canCreate,
        canCloneFx:!!canClone&&!!active&&!archived(active.source)&&sharedDraft.canCreate,
        displayFxMissing:(isDashboard||module==='returns')&&[displayedBaseline,displayedCurrent].some(item=>item?.calculation.issues.some(issue=>issue.code==='missing_fx')),
        markets:active?.source.markets.map(({key,label,metadata})=>({key,label,productKey:metadata.productKey??null}))??[],
        currencies:active?.source.policy.currencyScales??{},
        comparison,dashboardComparison,
        selectionAdjusted:!isComparison&&!traceSide&&(invalidBaseline||!!(requestedVersion&&requestedVersion!==currentId))};
  }
  function financeFxMode(value:unknown):FinanceFxMode {
    if(value===null||value===undefined)return 'own';
    if(!financeFxModes.includes(value as FinanceFxMode))return invalid('Invalid finance FX comparison mode.');
    return value as FinanceFxMode;
  }
  function compare(user:any,p:string,id:string,raw:unknown) {
    return store.transaction(()=>{authorize(user,p);const body=financeCommand(raw,['revision','otherVersionId','otherRevision','fxMode','displayCurrency','cutoff','product']);financeKey(body.otherVersionId);
      const before=readCalculation(user,p,id,financeRevision(body.revision)),after=readCalculation(user,p,body.otherVersionId,financeRevision(body.otherRevision));
      if(body.fxMode!==undefined||body.displayCurrency!==undefined){
        const a=snapshot(p,id),b=snapshot(p,body.otherVersionId),target=body.displayCurrency??b.currency;
        if(typeof target!=='string'||![financeCurrencyScales,a.policy.currencyScales,b.policy.currencyScales].some(codes=>Object.hasOwn(codes,target)))
          return invalid('Unsupported finance display currency.');
        const side=(snapshot:FinanceSnapshot)=>{const inputs=new FinanceBridgeInputs();return {snapshot,inputs,report:calculateFinance(snapshot,inputs)};};
        return {projectId:p,before,after,...compareCalculations(before.calculation,after.calculation),
          fx:compareFinanceFx(side(a),side(b),target,financeFxMode(body.fxMode),body.cutoff??null,body.product??null)};
      }
      return {projectId:p,before,after,...compareCalculations(before.calculation,after.calculation)};});
  }
  function approvalReviewData(p:string,v:any,expected:number,latest:FinanceProjectState):FinanceApprovalReview {
    const id=String(v.id);
    const notices=db.prepare(`SELECT id,operation,revision_after,actor_uid,reason FROM finance_changes
      WHERE project_id=? AND version_id=? AND revision_after>? ORDER BY rowid DESC LIMIT 30`).all(p,id,expected);
    const prior=db.prepare(`SELECT id FROM finance_changes
      WHERE project_id=? AND version_id=? AND revision_after=? ORDER BY rowid DESC LIMIT 1`).get(p,id,expected);
    const from:FinanceSnapshot|undefined=prior?financeHistoryEntry(db,p,String(prior.id)).after.snapshot:undefined;
    const to=from&&expected!==v.revision?snapshot(p,id):null;
    const fields:FinanceApprovalReview['fields']=[];
    if(from&&to){
      fields.push(...snapshotChanges(from,to,['inputs','events','sources',...dimensions]));
      for(const key of ['name','currency','currencyScale','basis','asOf','dictionaryVersion','calculationVersion','policy'] as const){
        if(canonicalFinance(from[key])!==canonicalFinance(to[key]))fields.push({collection:'version',key,before:from[key],after:to[key]});
      }
    }
    return {version:summary(v),state:latest,
      changes:notices.map(row=>({id:String(row.id),operation:String(row.operation),revision:Number(row.revision_after),
        actorUid:String(row.actor_uid),reason:String(row.reason)})),
      fields:fields.slice(0,50),fieldCount:fields.length};
  }
  function approvalReview(user:any,p:string,id:string,query:URLSearchParams) {
    return store.transaction(()=>{
      authorize(user,p,'financeApprove');
      const revision=query.get('revision');
      if(revision===null||!/^\d+$/.test(revision))invalid('A reviewed version revision is required.',400);
      return approvalReviewData(p,version(p,id),financeRevision(Number(revision)),state(p));
    });
  }
  function transition(user:any,p:string,id:string,raw:unknown,context:WriteContext,op:'freeze'|'activate') {
    return store.transaction(()=>{
      const live=authorize(user,p,op==='freeze'?'financeApprove':'financeVersionEdit'),body=financeCommand(raw,['revision','stateRevision']);
      return receipt(live,p,op+':'+id,body,()=>{
        const v=version(p,id),beforeState=state(p);
        const expected=financeRevision(body.revision),expectedState=financeRevision(body.stateRevision);
        if(op==='freeze'&&(v.revision!==expected||beforeState.stateRevision!==expectedState))
          throw new FinanceApprovalConflict(approvalReviewData(p,v,expected,beforeState));
        revision(v,expected);
        if(beforeState.stateRevision!==expectedState)invalid('Finance project state conflict',409);
        if(v.status==='draft')writableDraft(v);
        const s=snapshot(p,id),before={snapshot:s,status:v.status,...beforeState};let rev=v.revision;
        if(op==='freeze') {
          if(v.status!=='draft')invalid('Already frozen; use the original request key to retry',409);
          validateCommercialApproval(s);
          validateDevelopmentApproval(s);
          db.prepare("UPDATE finance_versions SET status='frozen',revision=revision+1,approved_uid=?,approved_at=?,updated_uid=?,updated_at=? WHERE project_id=? AND id=?")
            .run(live.uid,new Date().toISOString(),live.uid,new Date().toISOString(),p,id);rev++;
        }
        setProjectState(p,{...beforeState,...(op==='freeze'?{approvedBaselineId:id}:{currentVersionId:id})});
        return evidence(live,p,id,op,body,before,{snapshot:s,status:version(p,id).status,...state(p)},v.revision,rev,context);
      });
    });
  }
  /** Offline CQA import only. No HTTP path accepts this larger contract or caller-supplied validation. */
  function importBaseline(user:any,p:string,id:string,raw:unknown,context:WriteContext) {
    return store.transaction(()=>{
      const live=authorize(user,p,'financeVersionEdit');authorize(live,p,'financeApprove');authorize(live,p,'financePreview');
      const body=financeCommand(raw,['snapshot','revision','stateRevision','sourceSha256','mappingVersion','validatedSnapshotSha256']);
      return receipt(live,p,'cqa_import:'+id,body,()=>{
        const v=version(p,id),st=state(p);revision(v,body.revision);
        writableDraft(v);
        if(st.stateRevision!==financeRevision(body.stateRevision))invalid('Finance project state conflict',409);
        const before=snapshot(p,id);
        if(before.sources.length||before.inputs.length||before.events.length)invalid('Import target must be the empty shared draft. Existing draft data was retained.',409);
        const candidate=financeSnapshot(body.snapshot,50000),rules=candidate.policy.rules;
        if(body.mappingVersion!=='P05.1'||rules.importFormat!=='cqa-import-P05.1'||rules.sourceSha256!==body.sourceSha256||
          !/^[a-f0-9]{64}$/.test(body.sourceSha256)||candidate.sources.some(r=>r.fingerprint!==body.sourceSha256)||
          financeDigest(candidate)!==body.validatedSnapshotSha256)invalid('CQA import validation binding failed',409);
        if(candidate.materialBom)invalid('Archive imports must retain their original BOM.');
        changedRights(live,p,before,candidate);
        replaceContent(p,id,candidate);
        const now=new Date().toISOString();
        db.prepare("UPDATE finance_versions SET name=?,currency=?,currency_scale=?,basis=?,as_of=?,dictionary_version=?,calculation_version=?,policy_json=?,status='frozen',revision=revision+1,updated_uid=?,updated_at=?,approved_uid=?,approved_at=? WHERE project_id=? AND id=?")
          .run(candidate.name,candidate.currency,candidate.currencyScale,candidate.basis,candidate.asOf,candidate.dictionaryVersion,candidate.calculationVersion,canonicalFinance(candidate.policy),live.uid,now,live.uid,now,p,id);
        setProjectState(p,{...st,approvedBaselineId:id});
        return evidence(live,p,id,'cqa_import',body,{snapshot:before,status:'draft',...st},{snapshot:candidate,status:'frozen',...state(p)},v.revision,v.revision+1,context);
      });
    });
  }
  function changes(user:any,p:string,id:string) {
    authorize(user,p);version(p,id);
    const entries=Array.from(financeHistory(db,p,id),({row:r,payload})=>({
      id:r.id,operation:r.operation,revisionBefore:r.revision_before,revisionAfter:r.revision_after,actorUid:r.actor_uid,reason:r.reason,occurredAt:r.occurred_at,
      beforeSha256:r.before_sha256,afterSha256:r.after_sha256,payload
    }));
    // Preserve the API's SQLite BINARY order, including tied timestamps.
    const compare=(a:string,b:string)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
    return {changes:entries.sort((a,b)=>compare(a.occurredAt,b.occurredAt)||compare(a.id,b.id))};
  }
  const workbook=financeWorkbookImport(store,{
    authorize(user,p){authorize(user,p,'financePreview');return authorize(user,p,'financeVersionEdit');},
    writable(p,id,expected){
      const row=db.prepare('SELECT status,draft_access,discarded_at,revision FROM finance_versions WHERE project_id=? AND id=?').get(p,id);
      if(!row)noAccess();
      if(row!.discarded_at!==null||row!.status!=='draft'||row!.draft_access!=='shared'||row!.revision!==expected)
        invalid('The shared draft changed or was approved. Open the current draft and preview the workbook again.',409);
    },snapshot,rights:changedRights,
    receiptRights(user,p,changeId){
      const payload=financeHistoryEntry(db,p,changeId);
      changedRights(user,p,payload.before.snapshot,payload.after.snapshot);
    },
    confirm(live,p,id,body,candidate,context){
      return receipt(live,p,'save_workbook:'+id,body,()=>{
        if(!candidate)return invalid('Workbook receipt evidence missing',409);
        const v=version(p,id);revision(v,body.revision);writableDraft(v);
        const before=snapshot(p,id);
        changedRights(live,p,before,candidate);
        if(financeDigest(before)===body.candidateSha256)return {ok:true,id,projectId:p,revision:v.revision,unchanged:true,changeSetId:null};
        replaceContent(p,id,candidate);
        db.prepare('UPDATE finance_versions SET name=?,currency=?,currency_scale=?,basis=?,as_of=?,dictionary_version=?,calculation_version=?,policy_json=?,revision=revision+1,updated_uid=?,updated_at=? WHERE project_id=? AND id=?')
          .run(candidate.name,candidate.currency,candidate.currencyScale,candidate.basis,candidate.asOf,candidate.dictionaryVersion,candidate.calculationVersion,canonicalFinance(candidate.policy),live.uid,new Date().toISOString(),p,id);
        return evidence(live,p,id,'save_workbook',body,{snapshot:before,status:'draft'},{snapshot:candidate,status:'draft'},v.revision,v.revision+1,context);
      });
    }
  });
  return {projects,project,get,create,workbook,saveOfflineBomMappings,openSharedDraft,resolveSharedDraft,replaceSharedDraft,approvalReview,save,preview,previewFx,panelPreview,calculation,projectCalculations,workspace,conditionalBomWorkspace,outputSources,compare,changes,importBaseline,freeze:(u:any,p:string,id:string,b:unknown,c:WriteContext)=>transition(u,p,id,b,c,'freeze'),
    activate:(u:any,p:string,id:string,b:unknown,c:WriteContext)=>transition(u,p,id,b,c,'activate')};
}
