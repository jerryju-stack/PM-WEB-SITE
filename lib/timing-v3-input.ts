import { attr,cells,col,sheetParts,strings,textPart,worksheetXml } from './timing-xml.ts';
import type {Cell} from './timing-xml.ts';
import type {TimingData} from './schedule.ts';
import {dateValue} from './schedule.ts';
import type {InputIssue,InputRow,WorkbookSource} from './timing-workbook.ts';

export const editHeaders=['WBS','任务名称','负责人','计划开始','计划结束','实际开始','实际结束','工期(叶子)','输入完成度','前置任务 WBS','叶子类型','操作','实际类型','层级','生效开始','生效结束','生效完成度','填写检查','5252 源行','源状态','回填说明'];
export const detailHeaders=['原行号','任务名称','源状态','源完成度','计划开始','计划结束','实际开始','实际结束','Start（源）','Finish（源）','回填口径','任务负责人','角色','原工期','前置任务（原编号）','源备注','主表 WBS'];
export const summaryLookup=(column:string)=>{
 const lookup='INDEX(排期计算!$'+column+'$10:$'+column+'$129,MATCH("W"&TimingTasks[[#This Row],[WBS]],排期计算!$AG$10:$AG$129,0))';
 return 'IF(COUNT('+lookup+')=1,'+lookup+',"")';
};
export function inputDate(value:string|number){
 if(value==='')return null;
 if(typeof value==='number'&&!Number.isInteger(value))throw Error('日期必须为整日');
 const date=typeof value==='number'?new Date((value-25569)*86400000).toISOString().slice(0,10):value;
 dateValue(date);return date;
}
export function sourceActual(values:(string|number)[],asOf:number){
 const status=values[2],progress=values[3],start=values[8],end=values[9],duration=values[13];
 const rule=status==='In Progress' && Number(progress)>0 && !['0','0d'].includes(String(duration)) && typeof start==='number' && start<=asOf?'进行中，仅采用开始日'
   :status==='Cancelled'?'已取消':status!=='Complete'?'进行中，实际日期待确认':typeof start!=='number'||typeof end!=='number'?'源日期不完整'
   :end>asOf?'完成状态与未来日期冲突':start<=0||end<start?'源日期异常':'按已完成记录回填';
 return {rule,start:rule==='按已完成记录回填'||rule==='进行中，仅采用开始日'?start:'',end:rule==='按已完成记录回填'?end:''};
}
export type ParsedV3={statusDate:string;view?:TimingData['view'];sourceDate?:string;details:(string|number)[][]; outlines?:number[]; literalColumns?:number[][]};
export function readV3(parts:Record<string,Uint8Array>,map:Map<string,Cell>,headerRow:number,source:WorkbookSource|undefined,identities:Map<string,string>,exportWbs:Map<string,string>){
 const rows:InputRow[]=[],issues:InputIssue[]=[],paths=sheetParts(parts),ss=strings(parts);
 const issue=(row:number,field:string,message:string,sheet='任务编辑')=>issues.push({sheet,row,field,message});
 const read=(sheet:string)=>{const part=paths.get(sheet);if(!part)issue(1,'工作表','缺少「'+sheet+'」',sheet);return cells(part?textPart(parts,part):'',ss);};
 const view=read('Timing浏览'),detail=read('5252执行明细');if(!paths.has('排期计算'))issue(1,'工作表','缺少排期计算','排期计算');
 function columns(cells:Map<string,Cell>,row:number,headers:string[],sheet:string) {
   return headers.map((header,i)=>{
     const found=[...cells.values()].filter(c=>c.value===header && Number(c.ref.replace(/\D/g,''))===row);
     if(found.length!==1)issue(row,col(i+1),'缺少或重复表头「'+header+'」',sheet);
     return found[0]?.ref.replace(/\d/g,'')??'';
   });
 }
 const indexes=columns(map,headerRow,editHeaders,'任务编辑'), detailCols=columns(detail,7,detailHeaders,'5252执行明细');
 const date=(value:string|number,row:number,field:string,sheet='任务编辑')=>{try{return inputDate(value);}catch{issue(row,field,'请输入有效 Excel 日期或 YYYY-MM-DD（2000–2100 年）',sheet);return null;}};
 const statusDate=date(view.get('B4')?.value??'',4,'B4 状态日期','Timing浏览')??new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
 const settings:NonNullable<TimingData['view']>={};
 const dropdown=(ref:string,choices:string[])=>{
   const value=String(view.get(ref)?.value??choices[0]);
   if(!choices.includes(value))issue(Number(ref.slice(1)),ref,'请选择 '+choices.join(' / '),'Timing浏览');
   return value;
 };
 const scale=dropdown('B3',['全项目','日','周','月']),origin=dropdown('D3',['项目开始','今天','手动']),level=dropdown('D5',['全部','1级','2级','3级','仅里程碑']);
 const offset=Number(view.get('F3')?.value??0),manualStart=date(view.get('B5')?.value??'',5,'B5 手动起点','Timing浏览');
 if(!Number.isInteger(offset)||Math.abs(offset)>10000)issue(3,'F3 偏移格数','请输入 -10000 至 10000 的整数','Timing浏览');
 if(scale!=='全项目')settings.scale=scale;
 if(origin!=='项目开始')settings.origin=origin;
 if(offset)settings.offset=offset;
 if(manualStart!==statusDate)settings.manualStart=manualStart;
 if(level!=='全部')settings.level=level;
 const sourceDate=date(detail.get('K3')?.value??'',3,'K3 源表导出日期','5252执行明细');
 const rowNumbers=(sheet:Map<string,Cell>,min:number)=>[...new Set([...sheet.keys()].map(ref=>Number(ref.replace(/\D/g,''))).filter(n=>n>min))].sort((a,b)=>a-b);
 const details:(string|number)[][]=[],detailIds=new Set<string>();
 const literalColumns:number[][]=[],outlines:number[]=[],outlineByRow=new Map<number,number>();
 const detailXml=worksheetXml(textPart(parts,paths.get('5252执行明细')??''));
 for(const match of detailXml.matchAll(/<row\b([^>]*)>/g))outlineByRow.set(Number(attr(match[1],'r')),Number(attr(match[1],'outlineLevel'))||0);
 for(const r of rowNumbers(detail,7)){
   const values=detailCols.map(c=>detail.get(c+r)?.value??'');if(values.every((v,i)=>v===''||([6,7,10].includes(i)&&!!detail.get(detailCols[i]+r)?.formula)))continue;
   if(!values[0]||detailIds.has(String(values[0])))issue(r,'原行号','来源行号须唯一且非空','5252执行明细');detailIds.add(String(values[0]));
   const calc=sourceActual(values,sourceDate?Date.parse(sourceDate)/86400000+25569:0);
   const hasFormula=(i:number)=>!!detail.get(detailCols[i]+r)?.formula;
   if(hasFormula(10))values[10]=calc.rule;
   if(hasFormula(6))values[6]=['按已完成记录回填','进行中，仅采用开始日'].includes(String(values[10]))?values[8]:'';
   if(hasFormula(7))values[7]=values[10]==='按已完成记录回填'?values[9]:'';
   literalColumns.push([6,7,10].filter(i=>!hasFormula(i)));
   details.push(values);outlines.push(outlineByRow.get(r)??0);
 }
 const sourceRows=new Map(details.map(v=>[String(v[0]),v]));
 const calculatedInputs=new Map<number,string[]>(),wbsSet=new Set<string>();
 for(const row of rowNumbers(map,headerRow)){
   const get=(i:number)=>map.get(indexes[i]+row),v=(i:number)=>get(i)?.value??'';
   if([0,1,2,3,4,5,6,9,18,19,20].every(i=>v(i)===''&&!get(i)?.formula)&&Number(v(8))===0)continue;
   const wbs=String(v(0)).trim(),title=String(v(1)).trim(),progress=Number(v(8)),operation=String(v(11)||'保留');
   wbsSet.add(wbs);
   if(!/^[1-9]\d{0,2}(?:\.[1-9]\d{0,2}){0,2}$/.test(wbs))issue(row,'WBS','须为 1–3 级正整数文本（每段 1–999）');
   if(!title||title.length>200)issue(row,'任务名称','须为 1–200 字');
   if(String(v(2)).length>100)issue(row,'负责人','最多 100 字');
   if(!Number.isFinite(progress)||progress<0||progress>1)issue(row,'输入完成度','请输入 0–100%（底层值 0–1）');
   if(!['','普通任务','里程碑'].includes(String(v(10))))issue(row,'叶子类型','请选择普通任务或里程碑');
   if(!['保留','删除'].includes(operation))issue(row,'操作','请选择保留或删除');
   for(const i of [0,1,2,3,4,5,6,8,9,10,11,18,19,20]){
     const f=get(i)?.formula;if(!f)continue;
     if(i>=3&&i<=6 && f.replaceAll("'排期计算'","排期计算")===summaryLookup(['M','N','AJ','AK'][i-3])){
       calculatedInputs.set(row,[...(calculatedInputs.get(row)??[]),indexes[i]]);continue;
     }
     issue(row,editHeaders[i],indexes[i]+row+' 输入字段不能使用此公式，请粘贴为值');
   }
   const dates=[3,4,5,6].map(i=>get(i)?.formula?null:date(v(i),row,editHeaders[i]));
   if(dates[0]&&dates[1]&&dates[0]>dates[1])issue(row,'计划结束','结束早于开始');
   if(dates[2]&&dates[3]&&dates[2]>dates[3])issue(row,'实际结束','实际结束早于实际开始');
   const status=String(v(19)),sourceRow=v(18),note=String(v(20)),from=sourceRows.get(String(sourceRow));
   const taskSource=sourceRow!==''||status||note?{row:sourceRow,status,note}:undefined;
   rows.push({row,wbs,title,owner:String(v(2)),start:dates[0],end:dates[1],actualStart:dates[2],actualEnd:dates[3],
     progress:Number((progress*100).toPrecision(15)),kind:v(10)==='里程碑'?'milestone':'task',operation,predecessors:String(v(9)).split(/[,，;；\s]+/).filter(Boolean),
     identity:identities.get(indexes[17]+row),exportWbs:exportWbs.get(indexes[17]+row),source:taskSource,raw:{summaryStart:from&&status==='In Progress'?date(from[6],row,'来源实际开始'):null}});
 }
 for(const r of rows)if(calculatedInputs.has(r.row)&&![...wbsSet].some(w=>w.startsWith(r.wbs+'.')))issue(r.row,'日期','只有汇总行允许引用排期计算');
 if(rows.length>120)issue(rows[120].row,'WBS','超出新版模板 120 项容量；未截断任务');
 return {rows,issues,source,v3:{statusDate,...(Object.keys(settings).length?{view:settings}:{}),...(sourceDate?{sourceDate}:{}),details,outlines,literalColumns} as ParsedV3};
}
