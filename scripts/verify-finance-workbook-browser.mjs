import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,rmSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {strFromU8,strToU8,unzipSync,zipSync} from 'fflate';
import {DatabaseSync} from 'node:sqlite';
import {httpFixture} from '../tests/http-fixture.ts';
import {financeDigest,readFinanceSnapshot} from '../lib/finance.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {businessInputs} from '../lib/finance-business.ts';
import {Decimal} from '../lib/finance-decimal.ts';

const [xlsx,legacyPath]=process.argv.slice(2);
if(!xlsx||!legacyPath)throw Error('Usage: verify-finance-workbook-browser.mjs CASE001_XLSX OLD_DATABASE');
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const loginPath=process.env.FINANCE_WORKBOOK_REVIEW_LOGIN;
const credentials=loginPath?JSON.parse(readFileSync(loginPath,'utf8')):{id:'admin',password:randomUUID()};
const fixture=loginPath?null:await httpFixture({password:credentials.password});
const base=fixture?.base??credentials.base;
assert.equal(new URL(base).hostname,'127.0.0.1');
const oldDb=new DatabaseSync(legacyPath,{readOnly:true});
const ref=oldDb.prepare(`SELECT v.id,v.project_id,v.revision FROM finance_versions v JOIN finance_changes c ON c.version_id=v.id
  WHERE c.operation='save' GROUP BY v.id HAVING count(*)=127 AND v.revision=127`).get();
assert.ok(ref);const legacy=readFinanceSnapshot(oldDb,ref.project_id,ref.id);oldDb.close();
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const api=async(path,data)=>{
    const response=await context.request[data===undefined?'get':'post'](base+'/api/'+path,data===undefined?{}:{data});
    if(!response.ok())throw Error('HTTP '+response.status()+' '+path+' '+(await response.text()).slice(0,200));
    return response.json();
  };
  await api('login',{id:credentials.id,password:credentials.password});
  const p=(await api('projects',{title:'CASE-001 · Excel 导入验收'})).id,scope='projects/'+p+'/finance';
  const page=await context.newPage(),browserErrors=[];
  page.on('pageerror',e=>browserErrors.push(e.message));
  page.setDefaultTimeout(30000);
  const url=base+'/'+scope;
  await page.goto(url);
  await page.locator('#fin-edit').click();
  await page.getByRole('button',{name:'Create draft and edit'}).click();
  await page.locator('#fin-import-workbook').waitFor();
  const state=()=>api(scope),first=(await state()).sharedDraft.version;
  // Approve and reopen through the budget version screen; the imported Case
  // then provides an editable successor beside the independently frozen base.
  await page.goto(url+'/budget?budgetView=versions&version='+first.id);
  if(!await page.locator('#fin-approve-case').count()){
    const edit=page.getByRole('button',{name:'Edit project finance',exact:true});
    if(await edit.isVisible())await edit.click();
  }
  await page.locator('#fin-approve-case').click();
  const approval=page.getByRole('dialog',{name:'Approve finance Case'});
  await approval.getByLabel('Approval reason').fill('Freeze the isolated opening Case');
  await approval.getByRole('button',{name:'Confirm approval'}).click();
  await approval.waitFor({state:'detached'});
  assert.equal((await state()).approvedBaselineId,first.id);
  await page.goto(url);await page.locator('#fin-edit').click();
  await page.locator('#fin-import-workbook').waitFor();
  const draft=(await state()).sharedDraft.version;
  assert.equal(draft.parentId,first.id);
  const version=scope+'/versions/'+draft.id;
  const initial=(await api(version)).snapshot;
  const open=async()=>{
    await page.locator('#fin-import-workbook').click();
    return page.getByRole('dialog',{name:'Import CASE-001 workbook'});
  };
  let dialog=await open();
  const damaged=unzipSync(readFileSync(xlsx));
  const sheet=Object.keys(damaged).find(k=>k.startsWith('xl/worksheets/sheet')&&/r="C162"[^>]*>[\s\S]{0,100}?<v>0.16250000000000001<\/v>/.test(strFromU8(damaged[k])));
  assert.ok(sheet);
  damaged[sheet]=strToU8(strFromU8(damaged[sheet]).replace(/<c\b[^>]*\br="C162"[^>]*>[\s\S]*?<\/c>/,'<c r="C162" t="e"><v>#REF!</v></c>'));
  await dialog.locator('[type=file]').setInputFiles({name:'cell-error.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(zipSync(damaged))});
  await dialog.getByText(/Exec Sum !C162/).waitFor();
  await dialog.getByRole('button',{name:'Cancel import'}).click();
  await dialog.getByText(/Import cancelled/).waitFor();
  assert.equal((await state()).sharedDraft.version.revision,0);
  // Interrupt the second server-side parsing batch while preserving the first.
  let interrupted;
  const arrived=new Promise(r=>{interrupted=r;});
  const hold=async route=>{
    if(route.request().postDataJSON().step===1){interrupted();await route.abort();return;}
    await route.continue();
  };
  await page.route('**/workbook-imports/*/advance',hold);
  await dialog.locator('[type=file]').setInputFiles(resolve(xlsx));await arrived;
  assert.equal(financeDigest((await api(version)).snapshot),financeDigest(initial));
  await page.reload();await page.unroute('**/workbook-imports/*/advance',hold);
  dialog=await open();await dialog.getByRole('button',{name:'Resume preview'}).click();
  const confirm=dialog.getByRole('button',{name:'Confirm import'});
  await confirm.waitFor();assert.match(await dialog.innerText(),/151178461.60/);
  await dialog.getByText(/Sources and changes \(/).click();
  assert.ok(await dialog.getByRole('button',{name:'Next',exact:true}).isEnabled());
  await dialog.getByRole('button',{name:'Next',exact:true}).click();
  assert.equal((await state()).sharedDraft.version.revision,0);
  // Lose the response after the server commits. Retrying from the same
  // dialog must return the existing receipt and keep this one revision.
  let receipt;
  await page.route('**/workbook-imports/*/confirm',async route=>{
    const reply=await route.fetch();
    assert.equal(reply.status(),200);receipt=await reply.json();
    await route.abort('connectionreset');
  });
  await confirm.click();
  await dialog.locator('[role=status]').filter({hasText:/fetch|network|请求|连接/i}).waitFor();
  assert.ok(receipt.changeSetId);assert.equal((await state()).sharedDraft.version.revision,1);
  await page.unroute('**/workbook-imports/*/confirm');
  await confirm.click();await dialog.waitFor({state:'detached'});
  await page.reload();await page.locator('#fin-import-workbook').waitFor();
  const final=await state();assert.equal(final.sharedDraft.version.id,draft.id);assert.equal(final.sharedDraft.version.revision,1);
  assert.equal(final.approvedBaselineId,first.id);assert.equal(final.versions.length,2);
  const got=(await api(version)).snapshot;
  assert.deepEqual(got.products,legacy.products);assert.deepEqual(got.markets,legacy.markets);assert.deepEqual(got.periods,legacy.periods);
  function inputs(s){
    const rows=new Map([...s.inputs,...businessInputs(s)].map(r=>[r.key,r]));
    return [...rows.values()].map(r=>[r.key,r.metricKey,r.productKey,r.marketKey,r.lineKey,r.periodKey,r.sourceKey,r.currency,
      Decimal.from(r.value).exact()]).sort((a,b)=>a[0].localeCompare(b[0]));
  }
  const numeric=inputs(got);assert.deepEqual(numeric,inputs(legacy));
  const sourceRows=s=>s.sources.map(r=>[r.key,r.system,r.externalKey,r.fingerprint,r.sheet,r.cell,r.originalUnit,r.originalCurrency,r.originalPeriod]);
  assert.deepEqual(sourceRows(got),sourceRows(legacy));
  const events=s=>s.events.map(r=>[r.key,r.kind,r.productKey,r.periodKey,r.sourceKey,r.currency,Decimal.from(r.amount).exact()]);
  assert.deepEqual(events(got),events(legacy));
  const results=s=>Object.fromEntries(Object.entries(calculateFinance(s).outputs).map(([id,o])=>[id,[o.value,o.displayValue,o.status,o.unit]]));
  const outputs=results(got);assert.deepEqual(outputs,results(legacy));
  dialog=await open();await dialog.locator('[type=file]').setInputFiles(resolve(xlsx));
  await dialog.getByText(/Workbook already confirmed/).waitFor();assert.equal((await state()).sharedDraft.version.revision,1);
  assert.deepEqual(browserErrors,[]);
  const evidence={url:url+'?version='+draft.id,project:p,draft:draft.id,base:first.id,revisionBefore:0,revisionAfter:1,
    products:got.products.length,markets:got.markets.length,periods:got.periods.length,numericInputs:numeric.length,sources:got.sources.length,
    events:got.events.length,calculationOutputs:Object.keys(outputs).length,outputsSha256:financeDigest(outputs),
    materials:got.materialBom.materials.length,lockedQuotes:got.materialBom.quotes.length,finalReceiptChangeId:receipt.changeSetId};
  if(process.env.FINANCE_WORKBOOK_BROWSER_REPORT)writeFileSync(process.env.FINANCE_WORKBOOK_BROWSER_REPORT,JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence));
}finally{
  await browser?.close();await fixture?.stop();
  if(fixture){
    const folder=resolve(fixture.directory);
    assert.equal(dirname(folder),resolve(tmpdir()));assert.ok(basename(folder).startsWith('station-http-test-'));
    rmSync(folder,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
