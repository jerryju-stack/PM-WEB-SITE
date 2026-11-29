import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {accountService} from '../lib/accounts.ts';
import {openStore} from '../lib/database.ts';
import {policy} from '../lib/policy.ts';
import {httpFixture} from '../tests/http-fixture.ts';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const password=randomUUID();
const test=await httpFixture({password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
const evidence='.deploy/finance-entry-evidence';
let browser;
try{
  await mkdir(evidence,{recursive:true});
  const project=(await test.call('projects',{title:'Finance entry acceptance'},test.cookie)).data.id;
  const path='projects/'+project+'/finance',url=test.base+'/'+path+'/returns?returnDetail=irr';
  const store=openStore(test.directory);
  try{
    const admin=store.get('users','admin'),actor={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:randomUUID()};
    for(const [id,role,group] of [['module-editor','editor','finance-operations'],['reader','viewer','finance-reader']]){
      const user=accountService(store).create(admin,{id,role,password},actor);
      policy(store).setMember(admin,project,user.id,group,actor);
    }
  }finally{store.db.close();}
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  async function visit(id,width=1440){
    const context=await browser.newContext({viewport:{width,height:900}});
    assert.equal((await context.request.post(test.base+'/api/login',{data:{id,password}})).status(),200);
    const page=await context.newPage();page.setDefaultTimeout(10000);
    await page.goto(url);await page.getByRole('heading',{name:'Working Capital & Returns'}).waitFor();
    return page;
  }
  const member=await visit('module-editor',390),reader=await visit('reader');
  await member.locator('#fin-edit').click();
  assert.match(await member.getByRole('dialog').innerText(),/Ask a finance version editor/);
  await member.getByRole('button',{name:'Close',exact:true}).click();
  assert.equal(await reader.locator('#fin-edit').count(),0);
  const page=await visit('admin');
  const projectState=async()=>(await test.call(path,undefined,test.cookie)).data;
  const entry=page.locator('#fin-edit');
  const links=await page.locator('.fin-sections a').evaluateAll(items=>items.map(item=>item.id));
  assert.equal(links.length,11);
  for(const id of links){
    await page.locator('#'+id).click();
    await entry.waitFor();
    assert.equal(await entry.innerText(),'Edit project finance');
    assert.equal(await page.locator('#'+id).getAttribute('aria-current'),'page');
  }
  await page.goto(url);await entry.waitFor();await page.screenshot({path:join(evidence,'empty.png')});
  await entry.click();await page.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal((await projectState()).versions.length,0);
  await entry.click();await page.screenshot({path:join(evidence,'initialize.png')});
  await page.getByRole('button',{name:'Create draft and edit'}).click();
  await page.getByRole('button',{name:'Exit editing'}).waitFor();
  const draft=(await projectState()).sharedDraft.version;
  assert.equal(draft.revision,0);
  assert.equal(new URL(page.url()).searchParams.get('version'),draft.id);
  assert.equal(new URL(page.url()).searchParams.get('returnDetail'),'irr');
  for(const id of links){
    await page.locator('#'+id).click();await page.getByRole('button',{name:'Exit editing'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('version'),draft.id);
  }
  await page.locator('#fin-budget-view-policy').click();
  await page.locator('#fin-budget-policy').click();
  const policyForm=page.locator('#fin-impact-form');
  await policyForm.locator('[name=tax]').selectOption('inclusive');
  await policyForm.locator('[name=recognition]').selectOption('invoice_review');
  await policyForm.locator('[name=reference]').fill('First draft acceptance');
  await policyForm.getByRole('button',{name:'Preview Change'}).click();
  await page.locator('#fin-save').click();
  await page.locator('#fin-budget-policy-summary').waitFor();
  await page.reload();assert.match(await page.locator('#fin-budget-policy-summary').innerText(),/CNY.*Tax-inclusive.*Invoice review/);
  assert.equal((await projectState()).sharedDraft.version.revision,1);
  await page.reload();await page.getByRole('button',{name:'Exit editing'}).click();
  await page.getByRole('button',{name:'Edit project finance'}).waitFor();
  assert.equal(await page.locator('#fin-impact-form').count(),0);
  await member.locator('#fin-edit').click();await member.getByRole('button',{name:'Exit editing'}).waitFor();
  assert.equal(new URL(member.url()).searchParams.get('version'),draft.id);
  assert(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await member.screenshot({path:join(evidence,'joined-mobile.png')});
  await reader.reload();await reader.locator('#fin-draft-context').waitFor();
  assert((await reader.locator('#fin-draft-context').innerText()).includes('Case 1'));
  assert.equal(await reader.locator('#fin-edit').count(),0);
  assert.equal((await projectState()).versions.length,1);
  console.log('11 empty entries and 11 editable entries, cancel, CNY initialization, shared ID, first budget save and refresh, role gates and mobile passed.');
  const replace=page.getByRole('button',{name:'Delete draft and reselect baseline'});
  const dialog=page.getByRole('dialog',{name:'Delete draft and reselect baseline'});
  const select=dialog.getByLabel('New starting baseline');
  const confirm=dialog.getByRole('button',{name:'Delete and create draft'});
  for(const rolePage of [reader,member])assert.equal(await rolePage.locator('#fin-replace-draft').count(),0);
  await replace.click();assert(await confirm.isDisabled());
  await select.selectOption({label:'Blank CNY project template'});
  await dialog.getByRole('button',{name:'Cancel'}).click();
  assert.equal((await projectState()).sharedDraft.version.id,draft.id);
  const post=async(route,data)=>{
    const result=await test.call(path+route,{...data,requestKey:randomUUID(),reason:'Isolated replacement acceptance'},test.cookie);
    assert.ok(result.status<300,JSON.stringify(result.data));return result.data;
  };
  await post('/versions/'+draft.id+'/freeze',{revision:1,stateRevision:0});
  const second=await post('/shared-draft',{});
  await post('/versions/'+second.id+'/freeze',{revision:0,stateRevision:1});
  const third=await post('/shared-draft',{});
  const mobile=await visit('admin',390);
  await mobile.locator('#fin-replace-draft').click();
  const mobileDialog=mobile.getByRole('dialog',{name:'Delete draft and reselect baseline'});
  await mobileDialog.getByLabel('New starting baseline').selectOption(draft.id);
  const bounds=await mobileDialog.boundingBox();
  assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=390);
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await mobileDialog.getByRole('button',{name:'Cancel'}).click();
  await page.goto(url+'&version='+third.id);await replace.click();await dialog.waitFor();
  assert.equal(await select.locator('option').count(),3);
  await select.selectOption(draft.id);
  await post('/versions/'+third.id+'/activate',{revision:0,stateRevision:2});
  await confirm.click();await dialog.getByRole('button',{name:'Reload versions'}).click();
  assert.equal((await projectState()).sharedDraft.version.id,third.id);
  await replace.click();await select.selectOption(draft.id);
  await page.screenshot({path:join(evidence,'replace-confirmation.png')});
  await confirm.click();await page.getByRole('button',{name:'Exit editing'}).waitFor();
  const after=await projectState();
  assert.equal(after.sharedDraft.version.parentId,draft.id);assert.equal(after.sharedDraft.version.revision,0);
  assert.equal(after.approvedBaselineId,second.id);assert(!after.versions.some(row=>row.id===third.id));
  assert.equal(new URL(page.url()).searchParams.get('baseline'),draft.id);
  await page.reload();await page.getByRole('button',{name:'Exit editing'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('version'),after.sharedDraft.version.id);
  assert.equal((await projectState()).versions.filter(row=>row.draftAccess==='shared').length,1);
  console.log('Replacement: role gates, blank fallback, cancel, stale selection, earlier approved baseline, one draft and refresh passed.');
}finally{await browser?.close();await test.stop();}
