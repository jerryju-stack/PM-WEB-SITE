import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {schedule} from '../lib/schedule.ts';
import type {Task,TimingData} from '../lib/schedule.ts';
import {computePreview} from '../lib/timing-file-compute.ts';
import {policyFor,schedulePolicy} from '../lib/timing-versions.ts';
import type {PlanSnapshot} from '../lib/timing-versions.ts';
import {exportWorkbook,readWorkbook,excelDate,sign} from '../lib/timing-workbook.ts';
import {exportProjectXml} from '../lib/timing-project.ts';
import {cells,col,pack,patchCells,putPart,textPart,unpack} from '../lib/timing-xml.ts';

const key='local-test',timing:TimingData={policy:'input-dates-v3',statusDate:'2026-12-01',details:[]};
function leaf(id:string,extra:Partial<Task>={}):Task {
 return {id,projectId:'test',parentId:null,order:0,title:id,owner:'',kind:'task',start:'2026-04-06',end:'2026-04-06',
   actualStart:'2026-04-06',actualEnd:'2026-04-20',duration:1,progress:100,status:'已完成',notes:'',predecessors:[],...extra};
}
function plan(tasks:Task[],context:TimingData|undefined=timing):PlanSnapshot {
 return {format:1,project:{id:'test',title:'Local QA',taskRevision:0,version:0} as PlanSnapshot['project'],
   schedulePolicy:policyFor(context),timing:context,tasks:schedule(tasks,context)};
}
const preview=(buffer:Buffer,before:PlanSnapshot,format:'xml'|'xlsx'='xlsx')=>computePreview({kind:'preview',before,projectId:before.project.id,signingKey:key,
 body:{file:buffer.toString('base64'),format,revision:0,draftId:'test',leaseToken:'test'}});
function edit(bytes:Buffer,values:Record<string,string|number>,change?:(xml:string)=>string){
 const parts=unpack(bytes),path='xl/worksheets/sheet2.xml',source=textPart(parts,path),map=cells(source);
 for(const [ref,value] of Object.entries(values)){const old=map.get(ref);assert.ok(old,ref);map.set(ref,{...old,value,formula:undefined});}
 const xml=patchCells(source,map);putPart(parts,path,change?change(xml):xml);return pack(parts);
}
test('v3 clear, invalid date order, one-day ordinary tasks and source status precedence',()=>{
 const before=plan([leaf('phase',{kind:'summary'}),leaf('one',{parentId:'phase',source:{row:4,note:'',status:'Complete'}})]);
 const bytes=exportWorkbook(before,null,key).buffer;
 const clear=preview(edit(bytes,{G11:''}),before);
 assert.deepEqual(clear.result.issues,[]);
 const task=clear.tasks[1];assert.equal(task.kind,'task');assert.equal(task.status,'日期待核');assert.equal(task.actualEnd,null);
 assert.deepEqual(clear.result.comparison.differences[1].changes.find(c=>c.field==='actualEnd'),{field:'actualEnd',label:'实际结束',before:'2026-04-20',after:'空',delta:null});
 const invalid=preview(edit(bytes,{G11:'2026-04-02'}),before);
 assert.ok(invalid.result.issues.some(i=>i.row===11&&i.field==='实际结束'));
 assert.ok(preview(edit(bytes,{F11:'2026-02-30'}),before).result.issues.some(i=>i.row===11&&i.field==='实际开始'));
 assert.ok(preview(edit(bytes,{G9:'完成度'}),before).result.issues.some(i=>i.row===9&&i.message.includes('实际结束')));
});
test('v3 follows sheet relationships, inserted rows, signed identities and numeric WBS segments',()=>{
 const before=plan([leaf('root',{kind:'summary'}),...Array.from({length:10},(_,i)=>leaf('child'+i,{parentId:'root',order:i}))]);
 const parts=unpack(exportWorkbook(before,null,key).buffer),path='xl/worksheets/sheet2.xml';
 const editXml=textPart(parts,path).replace(/\b(r|ref)="([A-Z]*)(\d+)"/g,(match,attribute,column,n)=>+n>=11?attribute+'="'+column+(+n+1)+'"':match);
 putPart(parts,'xl/worksheets/input.xml',editXml);delete parts[path];
 putPart(parts,'xl/_rels/workbook.xml.rels',textPart(parts,'xl/_rels/workbook.xml.rels').replace('worksheets/sheet2.xml','worksheets/input.xml'));
 putPart(parts,'xl/workbook.xml',textPart(parts,'xl/workbook.xml').replace(/(<sheet\b[^>]*\/>)(<sheet\b[^>]*\/>)/,(_,a,b)=>b+a));
 const result=preview(pack(parts),before);assert.deepEqual(result.result.issues,[]);assert.equal(result.result.comparison.summary.unchanged,11);
 assert.equal(result.result.matches.find(m=>m.wbs==='1.10')?.id,'child9');assert.equal(result.result.matches.find(m=>m.wbs==='1.1')?.id,'child0');
 const copy=edit(exportWorkbook(before,null,key).buffer,{},xml=>{
   const token=/<hyperlink ref="R11"[^>]*tooltip="([^"]+)"/.exec(xml)![1];
   return xml.replace(/(<hyperlink ref="R12"[^>]*tooltip=")[^"]+/,(_,prefix)=>prefix+token);
 });
 assert.ok(preview(copy,before).result.issues.some(i=>i.row===12&&i.field==='身份匹配'));
});
test('workbook zoom, manual start, offset and visible levels round trip independently of task rows',()=>{
 const settings={scale:'月',origin:'手动',offset:2,manualStart:'2025-01-13',level:'仅里程碑'};
 const before=plan([leaf('g',{kind:'summary'}),leaf('t',{parentId:'g'}),leaf('m',{kind:'milestone',parentId:'g',order:1})],{...timing,view:settings});
 const file=exportWorkbook(before,null,key).buffer,sheets=unpack(file),display=cells(textPart(sheets,'xl/worksheets/sheet1.xml'));
 assert.equal(display.get('A10')!.value,'1.2');assert.equal(display.get('A11')!.value,'');
 assert.equal(display.get('B5')!.value,excelDate('2025-01-13'));
 const result=preview(file,before);assert.deepEqual(result.result.issues,[]);assert.equal(result.tasks.length,3);
 assert.deepEqual(result.timing?.view,settings);assert.deepEqual(result.result.comparison.projectChanges,[]);
});
test('renumbering preserves signed source references until explicitly redirected or deleted',()=>{
 const detail={values:[7,'Source','Complete',1,'','','','','','','','','','','','',''],taskIds:['a'],literalColumns:[6,7,10]};
 const before=plan([leaf('a'),leaf('b',{order:1})],{...timing,details:[detail]});
 const file=exportWorkbook(before,null,key).buffer,swapped=edit(file,{A10:'2',A11:'1'});
 const result=preview(swapped,before);assert.deepEqual(result.result.issues,[]);
 assert.deepEqual(result.timing!.details[0].taskIds,['a']);
 assert.deepEqual(result.result.renumbered?.find(row=>row.id==='a')?.sourceRows,[7]);
 const next={...before,tasks:result.tasks,timing:result.timing};
 const exported=readWorkbook(exportWorkbook(next,null,key).buffer,key);
 assert.ok('v3' in exported);assert.equal(exported.v3.details[0][16],'2');
 const redirected=unpack(file),path='xl/worksheets/sheet4.xml',xml=textPart(redirected,path),m=cells(xml);
 m.get('Q8')!.value='2';putPart(redirected,path,patchCells(xml,m));
 assert.deepEqual(preview(pack(redirected),before).timing!.details[0].taskIds,['b']);
 const removed=preview(edit(file,{L10:'删除'}),before);assert.deepEqual(removed.result.issues,[]);
 assert.equal(removed.timing!.details.length,1);assert.deepEqual(removed.timing!.details[0].taskIds,[]);
});
test('old signed three-sheet XLSX and Project XML omit actuals and preserve existing dates',()=>{
 const path=new URL('../assets/Timing_Sample_v3_Print.xlsx',import.meta.url),bytes=readFileSync(path);
 const empty:PlanSnapshot={...plan([]),timing:undefined,schedulePolicy};
 const imported=preview(bytes,empty);assert.deepEqual(imported.result.issues,[]);
 const before={...empty,tasks:imported.tasks.map(t=>t.kind==='summary'?t:{...t,actualStart:'2026-01-01',actualEnd:'2026-01-02'})};
 const target=before.tasks.find(t=>t.kind!=='summary')!;
 const parts=unpack(bytes),source={format:1,projectId:'test',revision:0,projectVersion:0,versionId:'current',statusDate:'2026-12-01',token:''};
 source.token=sign(key,JSON.stringify(source));
 putPart(parts,'docProps/custom.xml','<Properties><property name="ProjectStationTiming"><vt:lpwstr>'+JSON.stringify(source)+'</vt:lpwstr></property></Properties>');
 const row=imported.result.matches.find(m=>m.title===target.title)!.row;
 const payload=Buffer.from(JSON.stringify({projectId:'test',source:source.token,id:target.id})).toString('base64url');
 const link='<hyperlinks><hyperlink ref="P'+row+'" tooltip="PS1.'+payload+'.'+sign(key,payload)+'"/></hyperlinks>';
 const path2='xl/worksheets/sheet2.xml';putPart(parts,path2,textPart(parts,path2).replace(/<hyperlinks>[\s\S]*?<\/hyperlinks>/,'').replace('<pageMargins',link+'<pageMargins'));
 const legacy=preview(pack(parts),before);assert.ok(legacy.result.matches.find(m=>m.id===target.id)?.trusted);
 for(const result of [legacy,preview(exportProjectXml(before),before,'xml')]){
   assert.deepEqual(result.result.issues,[]);assert.equal(result.tasks.find(t=>t.id===target.id)?.actualEnd,'2026-01-02');
 }
});
test('v3 import rejects the 121st valid row and a fourth level without truncating',()=>{
 const before=plan(Array.from({length:120},(_,i)=>leaf('t'+i,{order:i})));
 const file=exportWorkbook(before,null,key).buffer;
 assert.equal(readWorkbook(file,key).rows.length,120);
 const source=unpack(file),path='xl/worksheets/sheet2.xml',sheet=textPart(source,path);
 const newRow=cells(sheet),last=130;
 for(const [i,value] of ['121','Added','',excelDate('2026-01-01'),excelDate('2026-01-01')].entries()){
   const ref=col(i+1)+last;newRow.set(ref,{ref,attrs:' r="'+ref+'"',raw:'',value});
 }
 putPart(source,path,patchCells(sheet,newRow));const tooMany=readWorkbook(pack(source),key);
 assert.equal(tooMany.rows.length,121);assert.ok(tooMany.issues.some(i=>i.row===130&&i.message.includes('120')));
 assert.ok(readWorkbook(edit(file,{A10:'1.1.1.1'}),key).issues.some(i=>i.row===10&&i.field==='WBS'));
});
