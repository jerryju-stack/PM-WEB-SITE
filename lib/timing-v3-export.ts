import {readFileSync} from 'node:fs';
import type {PlanSnapshot,TimingVersion} from './timing-versions.ts';
import {orderedTasks,sign,excelDate,shanghaiDate} from './timing-workbook.ts';
import type {WorkbookSource} from './timing-workbook.ts';
import {editHeaders,summaryLookup} from './timing-v3-input.ts';
import {formulaEngine} from './timing-formulas.ts';
import {unpack,pack,cells,patchCells,col,textPart,putPart,sheetParts,xml,translate} from './timing-xml.ts';
export const V3_TEMPLATE=readFileSync(new URL('../assets/Timing_v3.xlsx',import.meta.url));
export function exportWorkbook(plan:PlanSnapshot,version:TimingVersion|null,key:string){
 const rows=orderedTasks(plan.tasks);
 const reject=(message:string):never=>{throw Object.assign(Error(message),{status:400});};
 if(rows.length>120)reject('新版模板最多支持 120 项，无法无损导出 '+rows.length+' 项');
 if(rows.some(r=>r.depth>3))reject('新版模板最多支持三级 WBS');
 const parts=unpack(V3_TEMPLATE),paths=sheetParts(parts);
 const [view,edit,calc,detail]=['Timing浏览','任务编辑','排期计算','5252执行明细'].map(name=>{
   const path=paths.get(name)!,source=textPart(parts,path);return {name,path,source,map:cells(source)};
 });
 const sheets=[view,edit,calc,detail];
 const statusDate=plan.timing?.statusDate??(version?version.savedAt.slice(0,10):shanghaiDate());
 const source:WorkbookSource={format:1,projectId:plan.project.id,revision:version?.revision??plan.project.taskRevision,projectVersion:version?.projectVersion??plan.project.version,versionId:version?.id??'current',policy:plan.timing?.policy??'weekday-fs-v1',statusDate,token:''};
 source.token=sign(key,JSON.stringify({...source,token:''}));
 const set=(sheet:typeof edit,ref:string,value:number|string,formula?:string)=>{
   const row=Number(ref.replace(/\D/g,'')),column=ref.replace(/\d/g,''),prototype=sheet.map.get(ref)??sheet.map.get(column+(sheet===detail?8:10));
   const attrs=prototype?prototype.attrs.replace(/\br="[^"]*"/,'r="'+ref+'"'):' r="'+ref+'"';
   sheet.map.set(ref,{ref,value,formula,attrs,raw:''});
 };
 const editEnd=Math.max(29,rows.length+9),wbs=new Map(rows.map(r=>[r.task.id,r.wbs])),parents=new Set(rows.map(r=>r.task.parentId));
 const dates=(value:string|null|undefined)=>value?excelDate(value):'';
 const proto=new Map(edit.map);
 for(let r=10;r<=editEnd;r++){
   const item=rows[r-10],t=item?.task,summary=t?.kind==='summary',group=t&&parents.has(t.id);
   const inputs:(string|number)[]=[item?.wbs??'',t?.title??'',t?.owner??'',dates(t?.start),dates(t?.end),dates(t?.actualStart),dates(t?.actualEnd),'',
     t?(summary?(t.source?.summaryProgress??0):t.progress)/100:'',t?.predecessors.map(id=>wbs.get(id)).join(',')??'',t?(t.kind==='milestone'?'里程碑':'普通任务'):'',t?'保留':'','','','','','','',t?.source?.row??'',t?.source?.status??'',t?.source?.note??''];
   editHeaders.forEach((_,i)=>{
     const column=col(i+1),ref=column+r,f=proto.get(column+'10')?.formula;
     set(edit,ref,inputs[i],group&&i>=3&&i<=6?summaryLookup(['M','N','AJ','AK'][i-3]):f);
   });
 }
 set(view,'A2',plan.project.title+' 项目排期');set(edit,'A2',plan.project.title+' · 任务编辑');
 set(view,'B4',excelDate(statusDate));set(view,'B5',dates(rows.find(r=>r.task.start)?.task.start)||excelDate(statusDate));
 const details=plan.timing?.details??[],detailEnd=Math.max(8,7+details.length);
 set(detail,'A2',plan.project.title+' · 执行明细');set(detail,'K3',dates(plan.timing?.sourceDate));
 const sourcePrototype=new Map(detail.map);
 if(!details.length){for(const ref of detail.map.keys())if(/^[A-Z]+8$/.test(ref))detail.map.delete(ref);}
 details.forEach((record,index)=>{
   const r=index+8;
   for(let i=0;i<17;i++){const column=col(i+1),ref=column+r,f=sourcePrototype.get(column+'8')?.formula;
     const value=i===16?record.taskIds.map(id=>wbs.get(id)).filter(Boolean).join(', '):record.values[i]??'';
     set(detail,ref,value,f?translate(f,column+'8',ref):undefined);
   }
 });
 for(const c of calc.map.values())if(c.formula)c.formula=c.formula.replaceAll('$279','$'+detailEnd);
 const byName=new Map(sheets.map(sheet=>[sheet.name,sheet])),cache=new Map<string,string|number>(),pending=new Set<string>();
 function get(name:string,ref:string):string|number {
   const id=name+'!'+ref;if(cache.has(id))return cache.get(id)!;
   const cell=byName.get(name)?.map.get(ref);if(!cell)return '';
   if(pending.has(id))throw Error('模板公式循环 '+id);
   pending.add(id);
   const v=cell.formula?evaluate(cell.formula,name,Number(ref.replace(/\D/g,''))):cell.value;
   pending.delete(id);if(typeof v==='number'&&!Number.isFinite(v))throw Error('模板计算错误 '+id);
   cache.set(id,v);return v;
 }
 const evaluate=formulaEngine(get,(header,row)=>{
   const index=editHeaders.indexOf(header);if(index<0)throw Error('未知编辑字段 '+header);
   const column=col(index+1);
   return row?[get(edit.name,column+row)]:Array.from({length:editEnd-9},(_,i)=>get(edit.name,column+(i+10)));
 },excelDate(statusDate));
 for(const sheet of sheets)for(const c of sheet.map.values())if(c.formula)c.value=get(sheet.name,c.ref);
 const links=rows.map(({task},i)=>{
   const payload=Buffer.from(JSON.stringify({projectId:source.projectId,source:source.token,id:task.id})).toString('base64url'),ref='R'+(i+10);
   return '<hyperlink ref="'+ref+'" location="\'任务编辑\'!'+ref+'" tooltip="PS1.'+payload+'.'+sign(key,payload)+'"/>';
 }).join('');
 for(const sheet of sheets){
   let value=patchCells(sheet.source,sheet.map);
   if(sheet===edit){
     value=value.replace(/(A1:U|A10:C|H10:U|R10:R)10\b/g,(_,prefix)=>prefix+editEnd);
     if(links)value=value.replace(/<(?:printOptions|pageMargins|pageSetup)\b/,match=>'<hyperlinks>'+links+'</hyperlinks>'+match);
   }
   if(sheet===view)value=value.replace(/<row\b[^>]*\br="(\d+)"[^>]*>/g,(tag,r)=>rows[r-10]?tag.replace(/\soutlineLevel="[^"]*"/,'').replace('>',' outlineLevel="'+(rows[r-10].depth-1)+'">'):tag);
   if(sheet===detail)value=value.replaceAll('A7:Q8','A7:Q'+detailEnd);
   putPart(parts,sheet.path,value);
 }
 const table='xl/tables/table1.xml';putPart(parts,table,textPart(parts,table).replaceAll('A9:U10','A9:U'+editEnd));
 const ends=rows.flatMap(r=>r.task.end?[excelDate(r.task.end)]:[]);
 let last=13;while(last<108&&ends.length&&Number(get(view.name,col(last)+'6'))<Math.max(...ends))last++;
 putPart(parts,'xl/workbook.xml',textPart(parts,'xl/workbook.xml').replace(/Timing浏览!\$A\$1:\$[A-Z]+\$\d+/g,()=> 'Timing浏览!$A$1:$'+col(last)+'$'+Math.max(10,rows.length+9)).replace(/<calcPr\b[^>]*\/>/,'<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>'));
 putPart(parts,'docProps/custom.xml',textPart(parts,'docProps/custom.xml').replace('</Properties>',()=>'<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ProjectStationTiming"><vt:lpwstr>'+xml(JSON.stringify(source))+'</vt:lpwstr></property></Properties>'));
 return {buffer:pack(parts),source};
}
