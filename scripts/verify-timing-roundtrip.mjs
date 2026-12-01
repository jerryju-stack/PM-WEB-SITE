import {httpFixture} from '../tests/http-fixture.ts';
import {orderedTasks,readWorkbook} from '../lib/timing-workbook.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {existsSync,mkdtempSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const playwright=process.env.TIMING_PLAYWRIGHT_PACKAGE??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/package.json');
const {chromium}=createRequire(playwright)('playwright');
const source=resolve(process.argv[2]??'');
if(!process.argv[2]||!existsSync(source))throw Error('Pass the original Audi XLSX as the first argument.');
const out=mkdtempSync(join(process.env.TIMING_ACCEPTANCE_DIR??tmpdir(),'timing-browser-'));
const fixture=await httpFixture();
const browser=await chromium.launch({headless:true,executablePath:process.env.TIMING_CHROME??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
const ctx=await browser.newContext({viewport:{width:1440,height:950}}),page=await ctx.newPage();
const failures=[];page.on('pageerror',e=>failures.push(e.message));page.on('dialog',d=>d.accept());
try{
 const {base,call,cookie}=fixture,[name,value]=cookie.split('=');await ctx.addCookies([{name,value,url:base}]);
 const id=(await call('projects',{title:'隔离排期验收'},cookie)).data.id,api='projects/'+id+'/timing';
 const live=async()=>(await call(api,undefined,cookie)).data;
 await page.goto(base+'/projects/'+id+'/timing');
 const click=async selector=>page.locator(selector).click({timeout:10000});
 const response=async(path,action)=>{
   const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+path)&&r.request().method()!=='GET',{timeout:15000}),action()]);const data=await res.json();assert.equal(res.status(),200,JSON.stringify(data));return data;
 };
 const files=async()=>{if(!await page.locator('#timing-transfer').isVisible())await click('#preview-files');};
 async function preview(file,mode){
   await files();await page.locator('#import-mode').selectOption(mode);
   await page.locator('#timing-import-file').setInputFiles(file);
   await page.waitForFunction(()=>!document.querySelector('#preview-import')?.disabled);
   const r=await response('import/preview',()=>click('#preview-import'));assert.deepEqual(r.issues,[]);return r;
 }
 async function confirm(){await response('import/confirm',()=>click('#confirm-import'));await page.waitForFunction(()=>!document.querySelector('#confirm-import')?.disabled);}
 async function adopt(){return response('draft/adopt',()=>click('#adopt-draft'));}
 async function download(file){
   await files();const waiting=page.waitForEvent('download');await click('[data-export-format=xlsx]');await(await waiting).saveAs(file);
 }
 await click('#enter-editing');await page.locator('#exit-editing').waitFor();
 const first=await preview(source,'new');assert.equal(first.comparison.summary.added,112);
 await confirm();assert.equal((await live()).tasks.length,8);
 const firstVersion=(await adopt()).versionId;
 const original=await live(),ordered=orderedTasks(original.tasks),task=w=>ordered.find(r=>r.wbs===w).task;
 assert.deepEqual([task('1.2').start,task('1.2').end,task('1.2').actualEnd],['2025-12-28','2025-12-28',null]);assert.equal(task('1.4').end,'2026-05-30');
 assert.deepEqual([task('8.4').start,task('8.4').end,task('8.4').actualStart,task('8.4').actualEnd,task('8.4').duration],['2026-04-06','2026-04-06','2026-04-20','2026-04-20',0]);
 assert.deepEqual(task('9.6').predecessors,[task('8.4').id,task('9.5').id]);assert.equal(task('9.5').kind,'summary');
 assert.deepEqual([task('9.6').start,task('9.6').end,task('9.6').actualStart,task('9.6').actualEnd],['2026-05-18','2026-06-01','2026-06-02','2026-06-08']);
 assert.equal(task('10').actualStart,'2026-06-30');
 assert.deepEqual(['10','10.1','10.6','10.7'].map(w=>[task(w).progress,task(w).status,task(w).actualEnd]),[[99,'进行中',null],[100,'日期待核',null],[100,'已取消',null],[10,'逾期',null]]);
 const attachment=await fetch(base+'/api/projects/'+id+'/tasks/'+task('8.4').id+'/attachments',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/octet-stream','X-File-Name':'timing-proof.txt'},body:Buffer.from('Timing attachment verification')});assert.equal(attachment.status,201);
 const baseFile=join(out,'baseline.xlsx');await download(baseFile);
 const unmodified=await preview(baseFile,'update');assert.deepEqual(unmodified.comparison.summary,{added:0,removed:0,changed:0,unchanged:112});assert.deepEqual(unmodified.comparison.projectChanges,[]);
 console.log('PASS original import, adopt and zero-difference 112-row round trip');
 await click('#preview-files');await click('#exit-editing');await page.locator('#enter-editing').waitFor();
 const fr=page.locator('[data-row="'+task('1.2').id+'"]');assert.equal(await fr.locator('td.actual-end').innerText(),'待补录');
 await click('[data-select="'+task('8.4').id+'"].task-name');assert.match(await page.locator('.task-drawer').innerText(),/晚 14 个自然日/);await click('.drawer-close');
 for(const theme of ['light','dark']){
   await page.locator('[data-theme-control]').first().selectOption(theme);
   assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
   const colors=await fr.evaluate(tr=>['.plan-date','.actual-date','.actual-end'].map(sel=>{const c=getComputedStyle(tr.querySelector(sel));return [c.backgroundColor,c.fontWeight]}));
   assert.notEqual(colors[0][0],colors[1][0]);assert.ok(Number(colors[2][1])>=700);
 }
 await page.locator('#timing-stage').selectOption(task('8').id);await click('#collapse-all');assert.equal(await page.locator('.task-table tbody tr').count(),1);
 await click('#expand-all');for(const mode of ['details','gantt','split'])await click('[data-layout-mode="'+mode+'"]');
 for(const zoom of ['day','week','month','project'])await click('[data-zoom="'+zoom+'"]');
 const sel=page.locator('.schedule-separator'),box=await sel.boundingBox();if(box){await page.mouse.move(box.x+box.width/2,box.y+20);await page.mouse.down();await page.mouse.move(box.x+55,box.y+20);await page.mouse.up();}
 assert.equal(await page.locator('.task-table tbody tr').count(),await page.locator('.timeline-row').count());
 const alignment=await page.locator('.task-table tbody tr').evaluateAll(rows=>rows.map(tr=>{
   const line=document.querySelector('[data-timeline-row="'+tr.dataset.row+'"]');return Math.abs(line.getBoundingClientRect().top-tr.getBoundingClientRect().top);
 }));assert.ok(alignment.every(px=>px<=1),JSON.stringify(alignment));
 await page.screenshot({path:join(out,'desktop.png')});await page.setViewportSize({width:390,height:844});await click('[data-layout-mode=details]');
 await click('[data-select="'+task('8.4').id+'"].task-name');assert.equal(await page.locator('.task-drawer .drawer-date').count(),4);await page.screenshot({path:join(out,'mobile.png')});await click('.drawer-close');
 await page.setViewportSize({width:1440,height:950});await page.locator('#timing-stage').selectOption('');await click('#enter-editing');await page.locator('#exit-editing').waitFor();
 await click('[data-select="'+task('1.2').id+'"].task-name');
 const saved=await response('tasks/'+task('1.2').id,async()=>{await page.locator('#task-form [name=actualEnd]').fill('2025-12-30');await click('[form=task-form][type=submit]');});assert.equal(saved.tasks.find(t=>t.id===task('1.2').id).end,'2025-12-28');
 await click('.drawer-close');await click('#exit-editing');await page.locator('#enter-editing').waitFor();
 assert.equal((await live()).tasks.find(t=>t.id===task('1.2').id).actualEnd,null);
 await click('#enter-editing');await page.locator('#exit-editing').waitFor();await click('[data-select="'+task('1.2').id+'"].task-name');
 assert.equal(await page.locator('#task-form [name=actualEnd]').inputValue(),'2025-12-30');await click('.drawer-close');await adopt();
 const updated=await live();assert.equal(updated.tasks.find(t=>t.id===task('1.2').id).actualEnd,'2025-12-30');assert.deepEqual(updated.tasks.map(t=>[t.id,t.start,t.end]),original.tasks.map(t=>[t.id,t.start,t.end]));
 const old=(await call(api+'/versions/'+firstVersion,undefined,cookie)).data.plan;assert.equal(old.tasks.find(t=>t.id===task('1.2').id).actualEnd,null);
 const exported=join(out,'backfill.xlsx');await download(exported);
 const parsed=readWorkbook(readFileSync(exported),'');assert.equal(parsed.rows.find(r=>r.wbs==='1.2').actualEnd,'2025-12-30');
 console.log('PASS live FOT write, history, theme/layout/zoom/mobile, export');
 const desktop=await promisify(execFile)('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/verify-timing-excel.ps1'),'-Workbook',exported,'-OutputDirectory',out],{windowsHide:true,timeout:90000});console.log(desktop.stdout.trim());
 const recalculated=await preview(join(out,'excel-recalculated.xlsx'),'update');
 assert.deepEqual(recalculated.comparison.summary,{added:0,removed:0,changed:0,unchanged:112});assert.deepEqual(recalculated.comparison.projectChanges,[]);
 const insertion=await preview(join(out,'excel-inserted.xlsx'),'update');assert.equal(insertion.comparison.summary.added,1);
 assert.equal(insertion.matches.find(m=>m.wbs==='8.4').id,task('8.4').id);
 const second=await preview(join(out,'excel-edited.xlsx'),'update');assert.deepEqual(second.comparison.differences.map(d=>d.id),[task('8').id,task('8.4').id]);assert.ok(second.comparison.differences.every(d=>d.changes.length===1&&d.changes[0].field==='actualEnd'));assert.deepEqual(second.comparison.projectChanges,[]);await confirm();await adopt();
 const changed=await live();assert.equal(changed.tasks.find(t=>t.id===task('8.4').id).actualEnd,'2026-04-21');
 const restore=await preview(exported,'update');assert.equal(restore.comparison.summary.changed,2);await confirm();await adopt();assert.deepEqual((await live()).tasks,updated.tasks);
 await click('#preview-files');await click('#exit-editing');await page.locator('#enter-editing').waitFor();
 await click('#preview-versions');await click('[data-history-open="'+firstVersion+'"]');await page.locator('#preview-current').waitFor();
 assert.equal(await page.locator('[data-row="'+task('1.2').id+'"] td.actual-end').innerText(),'待补录');
 await click('#preview-current');await click('#enter-editing');await page.locator('#exit-editing').waitFor();
 const clear=await preview(baseFile,'update');assert.ok(clear.comparison.differences.some(d=>d.id===task('1.2').id&&d.changes.some(c=>c.field==='actualEnd'&&c.after==='空')));
 await confirm();await click('#preview-files');assert.equal(await page.locator('[data-row="'+task('1.2').id+'"] td.actual-end input').inputValue(),'');
 assert.equal((await live()).tasks.find(t=>t.id===task('1.2').id).actualEnd,'2025-12-30');
 const other=(await call('projects',{title:'独立项目'},cookie)).data.id;
 const freshBytes=await fetch(base+'/api/projects/'+other+'/timing/export?format=xlsx',{headers:{Cookie:cookie}});
 assert.equal(freshBytes.status,200);const separate=readWorkbook(Buffer.from(await freshBytes.arrayBuffer()),'');assert.equal(separate.v3.details.length,0);assert.ok(separate.rows.every(r=>!r.source));
 const restored=await live();const evidence=restored.attachments.find(a=>a.task_id===task('8.4').id);assert.ok(evidence);assert.equal(await (await fetch(base+'/api/attachments/'+evidence.id,{headers:{Cookie:cookie}})).text(),'Timing attachment verification');
 await page.close();await fixture.stop();const {unlockDeadProcess}=await import('../lib/data-lock.ts');unlockDeadProcess(fixture.directory,{pid:fixture.child.pid,purpose:'server'});const {backupSnapshot,restoreSnapshot}=await import('../lib/snapshots.ts');const {openStore}=await import('../lib/database.ts');const {timingVersions}=await import('../lib/timing-versions.ts');
 backupSnapshot(fixture.directory,join(out,'backup'),'Timing-v3-local');restoreSnapshot(join(out,'backup'),join(out,'restore'));const store=openStore(join(out,'restore'));try{const restoredPlan=timingVersions(store).current(id);assert.deepEqual(restoredPlan.tasks,updated.tasks);assert.equal(restoredPlan.timing.details.length,272);assert.equal(store.db.prepare('SELECT task_id FROM attachments WHERE id=?').get(evidence.id).task_id,task('8.4').id);assert.deepEqual(timingVersions(store).get(id,firstVersion).plan,old);}finally{store.db.close();}
 assert.deepEqual(failures,[]);console.log('PASS desktop Excel edit, browser reimport and restore',out,'DB',fixture.directory);
}catch(e){console.error('Acceptance artifacts:',out,'Page errors:',failures);throw e;}finally{await browser.close();await fixture.stop();}
