export {exportWorkbook,V3_TEMPLATE,V3_TEMPLATE as TEMPLATE} from './timing-v3-export.ts';
import {readV3} from './timing-v3-input.ts';
import type {TimingData} from './schedule.ts';
import {taskIndex} from './task-index.ts';
import { createHmac } from 'node:crypto';
import type { Task } from './schedule.ts';
import { cells,unpack,textPart,strings,attr,parser,list,col } from './timing-xml.ts';
const LEGACY_CAPACITY=100;
const LEGACY_HEADERS=['WBS','任务名称','负责人','输入开始','输入结束','工期(叶子)','输入完成度','前置任务 WBS','叶子类型','操作','实际类型','层级','生效开始','生效结束','生效完成度','填写检查'];
export const excelDate=(date:string)=>Date.parse(date+'T00:00:00Z')/86400000+25569;
export const calendarDate=(serial:number)=>new Date((serial-25569)*86400000).toISOString().slice(0,10);
export const shanghaiDate=(instant=new Date())=>instant.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
export function orderedTasks(tasks:Task[]){
 const result=taskIndex(tasks).rows(undefined,1);if(result.length!==tasks.length)throw Error('计划存在无法表示的层级');return result;
}
export const sign=(key:string,value:string)=>createHmac('sha256',key).update(value).digest('base64url');
export type WorkbookSource={format:1;policy?:TimingData['policy'];projectId:string;revision:number;projectVersion:number;versionId:string;statusDate:string;token:string};
export type InputRow={actualStart?:string|null;actualEnd?:string|null;source?:Task['source'];row:number;wbs:string;title:string;owner:string;start:string|null;end:string|null;progress:number;predecessors:string[];kind:'task'|'milestone';operation:string;identity?:string;exportWbs?:string;raw:Record<string,any>};
export type InputIssue={sheet:string;row:number;field:string;message:string};
export function readWorkbook(data:Buffer,key:string){
 const issues:InputIssue[]=[],rows:InputRow[]=[];let parts:ReturnType<typeof unpack>;
 try{parts=unpack(data);}catch{throw Object.assign(Error('无法读取 Excel：仅接受未加密的原框架 .xlsx，最大 8 MB。'),{status:400});}
 const book=parser.parse(textPart(parts,'xl/workbook.xml'))?.workbook,rels=list(parser.parse(textPart(parts,'xl/_rels/workbook.xml.rels'))?.Relationships?.Relationship);
 const sheets=list(book?.sheets?.sheet),entry=sheets.find(s=>s['@name']==='任务编辑');if(!entry)throw Object.assign(Error('缺少“任务编辑”工作表'),{status:400});
 const target=rels.find(r=>r['@Id']===entry['@r:id'])?.['@Target'];if(typeof target!=='string')throw Error('工作表关系无效');
 const path=target.startsWith('/')?target.slice(1):'xl/'+target.replace(/^\.\//,''),sourceXml=textPart(parts,path),map=cells(sourceXml,strings(parts));
 for(let i=0;i<LEGACY_HEADERS.length;i++)if(map.get(col(i+1)+'9')?.value!==LEGACY_HEADERS[i])issues.push({sheet:'任务编辑',row:9,field:col(i+1),message:`表头须为「${LEGACY_HEADERS[i]}」`});
 let source:WorkbookSource|undefined;
 try{const properties=list(parser.parse(textPart(parts,'docProps/custom.xml'))?.Properties?.property),p=properties.find(p=>p['@name']==='ProjectStationTiming');const value=JSON.parse(p?.['vt:lpwstr']);if(value.format===1&&sign(key,JSON.stringify({...value,token:''}))===value.token)source=value;}catch{}
 const identities=new Map<string,string>(),exportWbs=new Map<string,string>();
 for(const link of sourceXml.matchAll(/<hyperlink\b([^>]*?)\/>/g)){
  const m=/^PS([12])\.([\w-]+)\.([\w-]+)$/.exec(attr(link[1],'tooltip'));
  if(!m||!source)continue;
  const [,version,payload,signature]=m;
  if(sign(key,version==='2'?source.token+'.'+payload:payload)!==signature)continue;
  try{
    const value=JSON.parse(Buffer.from(payload,'base64url').toString()),ref=attr(link[1],'ref');
    if(version==='2' && Array.isArray(value) && typeof value[0]==='string' && typeof value[1]==='string'){
      identities.set(ref,value[0]);exportWbs.set(ref,value[1]);
    }else if(version==='1' && value?.projectId===source.projectId && value.source===source.token && typeof value.id==='string'){
      identities.set(ref,value.id);
    }
  }catch{}
 }
 const headerRow=Number([...map.values()].find(c=>c.value==='WBS')?.ref.replace(/\D/g,''))||9;
 const v3=sheets.some(s=>s['@name']==='5252执行明细')||[...map.values()].some(c=>c.value==='实际结束'||c.value==='计划开始');
 if(v3) {
   const parsed=readV3(parts,map,headerRow,source,identities,exportWbs);
   if(['1','true'].includes(book?.workbookPr?.['@date1904']))parsed.issues.push({sheet:'任务编辑',row:headerRow,field:'日期系统',message:'请使用 1900 日期系统'});
   return parsed;
 }
 const rowNumbers=[...new Set([...map.keys()].map(r=>+r.replace(/\D/g,'')).filter(r=>r>=10))].sort((a,b)=>a-b);
 const issue=(row:number,field:string,message:string)=>issues.push({sheet:'任务编辑',row,field,message});
 for(const row of rowNumbers){
  const v=(c:string)=>map.get(c+row)?.value??'';if(!['A','B','C','D','E','G','H','I','J'].some(c=>v(c)!==''))continue;
  // Empty preformatted rows may contain default dropdown/zero values.
  if(v('A')===''&&v('B')===''&&['C','D','E','H'].every(c=>v(c)==='')&&Number(v('G'))===0)continue;
  const wbs=String(v('A')).trim(),title=String(v('B')).trim();
  for(const c of ['A','B','C','D','E','G','H','I','J'])if(map.get(c+row)?.formula)issue(row,LEGACY_HEADERS['ABCDEFGHIJKLMNOP'.indexOf(c)],'输入字段不能使用公式；请粘贴为值。计算区会由网站重新计算。');
  if(!/^[1-9]\d{0,2}(?:\.[1-9]\d{0,2}){0,2}$/.test(wbs))issue(row,'WBS','须为 1–3 级正整数文本（每段 1–999）');
  if(!title||title.length>200)issue(row,'任务名称','须为 1–200 字');if(String(v('C')).length>100)issue(row,'负责人','最多 100 字');
  function date(c:string){const value=v(c);if(value==='')return null;let d:string;try{d=typeof value==='number'?calendarDate(value):String(value);if(typeof value==='number'&&!Number.isInteger(value))throw Error();if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<'2000-01-01'||d>'2100-12-31'||new Date(d+'T00:00:00Z').toISOString().slice(0,10)!==d)throw Error();return d;}catch{issue(row,c==='D'?'输入开始':'输入结束','须为有效 Excel 日期或 YYYY-MM-DD，2000–2100 年');return null;}}
  const start=date('D'),end=date('E'),progress=v('G')===''?0:Number(v('G')),kind=v('I')==='里程碑'?'milestone':'task',operation=String(v('J')||'保留');
  if(!Number.isFinite(progress)||progress<0||progress>1)issue(row,'输入完成度','请输入 0–100%（底层值须为 0–1）');
  if(!['','普通任务','里程碑'].includes(String(v('I'))))issue(row,'叶子类型','请选择普通任务或里程碑');if(!['保留','删除'].includes(operation))issue(row,'操作','请选择保留或删除');
  if(start&&end&&end<start)issue(row,'输入结束','结束早于开始');
  rows.push({row,wbs,title,owner:String(v('C')),start,end,progress:progress*100,predecessors:String(v('H')).split(/[,，;；\s]+/).filter(Boolean),kind,operation,identity:identities.get('P'+row),raw:Object.fromEntries(['A','B','C','D','E','G','H','I','J'].map(c=>[c,v(c)]))});
 }
 if(rows.length>LEGACY_CAPACITY)issue(10,'WBS',`超出原模板 ${LEGACY_CAPACITY} 项计算容量；未截断任务`);
 if(book?.workbookPr?.['@date1904']==='1')issue(9,'日期系统','不接受 1904 日期系统，请保留原模板的 1900 日期系统');
 return {rows,issues,source};
}
