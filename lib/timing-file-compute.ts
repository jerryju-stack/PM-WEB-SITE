// Pure file/plan computation. This module never opens SQLite or authorizes a request.
import {randomUUID} from 'node:crypto';
import type {Task,TimingData} from './schedule.ts';
import {schedule,workdays,nextWorkday,template,retainSourceReferences} from './schedule.ts';
import {comparePlans,policyFor} from './timing-versions.ts';
import {objectInput,invalid} from './contracts.ts';
import {exportWorkbook,readWorkbook,orderedTasks} from './timing-workbook.ts';
import type {ParsedV3} from './timing-v3-input.ts';
import type {InputIssue} from './timing-workbook.ts';
import {exportTimingPdf} from './timing-pdf.ts';
import {exportProjectXml,readProjectXml} from './timing-project.ts';
import type {FileTask} from './file-job-types.ts';
export function computePreview(input:Extract<FileTask,{kind:'preview'}>){
 const {body,before,projectId}=input,signingKey=input.signingKey??'';
  const parsed=body.format==='xml'?readProjectXml(Buffer.from(body.file as string,'base64')):readWorkbook(Buffer.from(body.file as string,'base64'),signingKey),old=before.tasks,byId=new Map(old.map(t=>[t.id,t])),issues:InputIssue[]=[...parsed.issues],isNew=body.mode==='new';
  const v3=('v3' in parsed ? parsed.v3 : undefined) as ParsedV3|undefined;
  const sameProject=parsed.source?.projectId===projectId;
  const policy=v3?(sameProject&&parsed.source?.policy?parsed.source.policy:'input-dates-v3'):before.schedulePolicy.id;
  const reference=policy==='input-dates-v3';
  if(isNew&&old.length&&JSON.stringify(old)!==JSON.stringify(template(projectId)))invalid('建立新计划仅适用于空计划或未编辑的默认八阶段；请选择更新现有计划');
  const issue=(row:number,field:string,message:string)=>issues.push({sheet:'任务编辑',row,field,message});
  const existing=orderedTasks(old).map(r=>({id:r.task.id,wbs:r.wbs,title:r.task.title}));
  const existingByWbs=new Map<string,typeof existing>();for(const task of existing){const group=existingByWbs.get(task.wbs)??[];group.push(task);existingByWbs.set(task.wbs,group);}
  const mapping=body.mapping===undefined?{}:objectInput(body.mapping),matches:{row:number;wbs:string;title:string;id:string|null;trusted:boolean;choiceRequired:boolean;method:string;existingTitle:string|null;nameMismatch:boolean}[]=[],ids=new Map<string,number>();
  const rowId=new Map<number,string>(),byWbs=new Map<string,typeof parsed.rows[number]>();
  for(const row of parsed.rows){
   if(byWbs.has(row.wbs))issue(row.row,'WBS','编号重复（另一行 '+byWbs.get(row.wbs)!.row+'）');else byWbs.set(row.wbs,row);
   const trusted=!isNew&&parsed.source?.projectId===projectId&&!!row.identity&&byId.has(row.identity);
   const candidates=isNew?[]:existingByWbs.get(row.wbs)??[];
   let chosen=trusted?row.identity:candidates.length===1?candidates[0].id:undefined;
   let method=trusted?'identity':candidates.length===1?'wbs':candidates.length>1?'ambiguous':'new';
   const explicit=mapping[String(row.row)];
   if(explicit!==undefined){method='manual';if(explicit!=='new'&&(typeof explicit!=='string'||!byId.has(explicit)))issue(row.row,'身份匹配','所选任务不存在，请选择当前项目任务或新增任务');else chosen=explicit==='new'?undefined:explicit;}
   const choiceRequired=explicit===undefined&&method==='ambiguous';
   if(choiceRequired)issue(row.row,'身份匹配',`WBS ${row.wbs} 对应多个任务，请明确选择已有任务或新增任务`);
   const existingTitle=chosen?byId.get(chosen)?.title??null:null;
   matches.push({row:row.row,wbs:row.wbs,title:row.title,id:chosen??null,trusted,choiceRequired,method,existingTitle,nameMismatch:method==='wbs'&&existingTitle!==row.title});
   const id=chosen??randomUUID();if(ids.has(id))issue(row.row,'身份匹配',`与第 ${ids.get(id)} 行映射到同一任务，请修改匹配或清除复制的身份`);else ids.set(id,row.row);rowId.set(row.row,id);
  }
  const siblingsByParent=new Map<string|null,typeof parsed.rows>(),position=new Map<number,number>();
  const parentWbsOf=(wbs:string)=>wbs.includes('.')?wbs.slice(0,wbs.lastIndexOf('.')):null;
  const ancestorWbs=new Set<string>();for(const row of parsed.rows){let parent=parentWbsOf(row.wbs);while(parent!==null){ancestorWbs.add(parent);parent=parentWbsOf(parent);}}
  for(const row of parsed.rows){const parent=parentWbsOf(row.wbs),group=siblingsByParent.get(parent)??[];group.push(row);siblingsByParent.set(parent,group);}
  for(const group of siblingsByParent.values())group.sort((a,b)=>+a.wbs.split('.').at(-1)!-+b.wbs.split('.').at(-1)!).forEach((row,i)=>position.set(row.row,i));
  const tasks:Task[]=isNew?[]:structuredClone(old),taskPosition=new Map(tasks.map((t,i)=>[t.id,i])),deletions=new Set<string>(),inputDates:any[]=[];
  if(isNew)for(const t of old)deletions.add(t.id);
  for(const row of parsed.rows){
   const id=rowId.get(row.row)!,original=byId.get(id),parentWbs=row.wbs.includes('.')?row.wbs.slice(0,row.wbs.lastIndexOf('.')):null,parent=parentWbs?byWbs.get(parentWbs):null;
   if(parentWbs&&!parent)issue(row.row,'WBS',`缺少父任务 ${parentWbs}`);
   const hasChildren=ancestorWbs.has(row.wbs);
   const summary=body.format==='xml'?row.raw.projectSummary===true||hasChildren:hasChildren||(original?.kind==='summary'&&!row.start&&!row.end)||(!parentWbs&&!row.start&&!row.end&&row.kind!=='milestone');
   const predecessors:string[]=[];
   for(const wbs of row.predecessors){const p=byWbs.get(wbs);if(!p)issue(row.row,'前置任务 WBS',`无法解析 ${wbs}（须指向文件中的任务）`);else predecessors.push(rowId.get(p.row)!);}
   let duration=original?.duration??1;
   if(!summary&&row.operation!=='删除'){
    if((!row.start||!row.end)&&!(v3&&sameProject&&!row.start&&!row.end))issue(row.row,'输入开始 / 输入结束','未排期：请补全开始和结束日期');
    if(row.kind==='milestone'&&row.start!==row.end)issue(row.row,'叶子类型','里程碑的开始和结束须为同一天');
    if(row.start&&row.end&&row.end>=row.start){try{duration=row.kind==='milestone'?0:workdays(reference?row.start:nextWorkday(row.start),row.end);if(!reference && row.kind!=='milestone'&&duration<1)issue(row.row,'输入结束','日期范围内没有工作日');}catch(e:any){issue(row.row,'输入日期',e.message);}}
   }
   if(!reference&&summary&&predecessors.length)issue(row.row,'前置任务 WBS','汇总阶段不能设置前置任务');
   const task:Task={...(original??{notes:'',status:'计划中'}),...(body.format==='xml'&&typeof row.raw.notes==='string'?{notes:row.raw.notes}:{}),id,projectId,parentId:parent?rowId.get(parent.row)!:null,order:(!isNew&&v3?byId.get(existingByWbs.get(row.wbs)?.[0]?.id??'')?.order:undefined)??position.get(row.row)!,title:row.title,owner:row.owner,kind:summary?'summary':row.kind,start:row.start,end:row.end,duration,progress:row.progress,predecessors};
   if(v3){
     task.actualStart=row.actualStart??null;task.actualEnd=row.actualEnd??null;
     if(row.source)task.source={...row.source,...(summary?{summaryProgress:row.progress}:{}),...(summary&&row.source.status==='In Progress'?{summaryStart:row.raw.summaryStart}:{})};
     else delete task.source;
   }
   const index=taskPosition.get(id);if(index!==undefined)tasks[index]=task;else{taskPosition.set(id,tasks.length);tasks.push(task);}
   if(row.operation==='删除')deletions.add(id);
   inputDates.push({row:row.row,id,wbs:row.wbs,title:row.title,inputStart:row.start,inputEnd:row.end});
  }
  // Include descendants in both original and proposed trees in deletion impact.
  const childrenByParent=new Map<string,string[]>();for(const task of [...old,...tasks])if(task.parentId){const group=childrenByParent.get(task.parentId)??[];group.push(task.id);childrenByParent.set(task.parentId,group);}
  const pendingDeletes=[...deletions];for(let i=0;i<pendingDeletes.length;i++)for(const child of childrenByParent.get(pendingDeletes[i])??[])if(!deletions.has(child)){deletions.add(child);pendingDeletes.push(child);}
  const affectedDependencies=tasks.filter(t=>!deletions.has(t.id)&&t.predecessors.some(p=>deletions.has(p))).map(t=>({id:t.id,title:t.title,removed:t.predecessors.filter(p=>deletions.has(p))}));
  const retained=tasks.filter(t=>!deletions.has(t.id)).map(t=>({...t,predecessors:t.predecessors.filter(p=>!deletions.has(p))}));
  const rowsById=new Map<string,number>();for(const row of parsed.rows){const id=rowId.get(row.row)!;if(!rowsById.has(id))rowsById.set(id,row.row);}
  const rowFor=(id:string)=>rowsById.get(id)??10;
  const visited=new Set<string>(),visiting=new Set<string>(),retainedById=new Map(retained.map(t=>[t.id,t]));
  function visit(id:string){if(visiting.has(id)){issue(rowFor(id),'前置任务 WBS','前置关系形成循环，请修改依赖');return;}if(visited.has(id))return;visiting.add(id);for(const p of retainedById.get(id)?.predecessors??[])visit(p);visiting.delete(id);visited.add(id);}
  for(const t of retained)visit(t.id);
  if(!reference)for(const t of retained)for(const id of t.predecessors)if(retainedById.get(id)?.kind==='summary')issue(rowFor(t.id),'前置任务 WBS','前置任务不能为汇总阶段');
  let timing=before.timing;
  if(v3 && (reference||v3.details.length||v3.view||before.timing)){
    const priorRows=new Map(before.timing?.details.map(d=>[String(d.values[0]),d]));
    const exportedCodes=new Map(parsed.rows.filter(r=>r.identity&&r.exportWbs).map(r=>[r.identity!,r.exportWbs!]));
    const importedByIdentity=new Map(parsed.rows.filter(r=>r.identity).map(r=>[r.identity!,rowId.get(r.row)!]));
    const details=v3.details.map((cells,i)=>{
      const values=[...cells],taskIds:string[]=[],unmatched:string[]=[];
      const previous=priorRows.get(String(values[0]));
      const codes=String(values[16]).split(/[,，;；\s]+/).filter(Boolean);
      const priorCodes=previous?.taskIds.map(id=>exportedCodes.get(id));
      const priorUnmatched=String(previous?.values[16]??'').split(/[,，;；\s]+/).filter(Boolean);
      // If Q still matches the signed export, a WBS rename follows the task identity.
      // An explicit change to Q uses the WBS values in the edited file.
      if(sameProject && previous && priorCodes?.length && JSON.stringify([...priorCodes,...priorUnmatched])===JSON.stringify(codes)){
        taskIds.push(...previous.taskIds.map(id=>importedByIdentity.get(id)??id));
        unmatched.push(...priorUnmatched);
      }else for(const w of codes){
        const match=byWbs.get(w);
        if(match)taskIds.push(rowId.get(match.row)!);else unmatched.push(w);
      }
      values[16]=unmatched.join(', ');
      const outline=v3.outlines?.[i],literalColumns=v3.literalColumns?.[i];
      return {values,taskIds,...(outline?{outline}:{}),...(literalColumns?.length?{literalColumns}:{})};
    });
    timing={policy:reference?'input-dates-v3':'weekday-fs-v1',statusDate:v3.statusDate,...(v3.view?{view:v3.view}:{}),...(v3.sourceDate?{sourceDate:v3.sourceDate}:{}),details} satisfies TimingData;
  }
  if(timing && deletions.size)timing=retainSourceReferences(timing,new Set(retainedById.keys()));
  let normalized=retained;
  if(!issues.length){try{normalized=schedule(retained,timing);}catch(e:any){issue(10,'层级 / 依赖 / 排期',e.message);}}
  const comparison=comparePlans(before,{...before,tasks:normalized,timing,schedulePolicy:policyFor(timing)});
  const normalizedById=new Map(normalized.map(t=>[t.id,t])),importedIds=new Set(rowId.values());
  const dates=inputDates.map(r=>{const t=normalizedById.get(r.id);return {...r,finalStart:t?.start??null,finalEnd:t?.end??null,deleted:deletions.has(r.id),shifted:!!t&&(t.start!==r.inputStart||t.end!==r.inputEnd)};});
  for(const t of normalized)if(!importedIds.has(t.id)){const b=byId.get(t.id);if(b&&(b.start!==t.start||b.end!==t.end))dates.push({row:0,id:t.id,wbs:'保留项',title:t.title,inputStart:b.start,inputEnd:b.end,finalStart:t.start,finalEnd:t.end,deleted:false,shifted:true});}
  let renumbered:{id:string;before:string;after:string;dependencies:string[];sourceRows:(string|number)[]}[]=[];
  if(v3&&!issues.length&&!isNew){
    const finalWbs=new Map(orderedTasks(normalized).map(r=>[r.task.id,r.wbs]));
    renumbered=existing.flatMap(({id,wbs})=>{
      const after=finalWbs.get(id);if(!after||after===wbs)return [];
      return [{id,before:wbs,after,dependencies:normalized.filter(t=>t.predecessors.includes(id)).map(t=>finalWbs.get(t.id)!),
        sourceRows:timing?.details.filter(d=>d.taskIds.includes(id)).map(d=>d.values[0])??[]}];
    });
  }
  const result={...(renumbered.length?{renumbered}:{}),issues,matches,warnings:[...('warnings' in parsed?parsed.warnings:[]),...(policy!==before.schedulePolicy.id?['采用后切换为输入计划日期和记录型前置；任务周末日期按输入保留。']:[])],source:parsed.source??null,mode:isNew?'new':'update',comparison,dates,deletions:[...deletions].map(id=>({id,title:byId.get(id)?.title??tasks.find(t=>t.id===id)?.title??id})),affectedDependencies,revision:before.project.taskRevision,projectVersion:before.project.version,existing,requiresMapping:matches.some(m=>m.choiceRequired),previewId:null as string|null};

 return {result,tasks:normalized,...(timing?{timing}:{})};
}
export async function computeFile(task:FileTask){
 if(task.kind==='preview')return computePreview(task);
 if(task.kind==='confirm')return schedule(task.tasks,task.timing);
 if(task.kind==='export')return task.format==='xlsx'?exportWorkbook(task.plan,task.version,task.signingKey!).buffer:task.format==='xml'?exportProjectXml(task.plan):await exportTimingPdf(task.plan,task.version);
 throw Error('Unsupported file task');
}
