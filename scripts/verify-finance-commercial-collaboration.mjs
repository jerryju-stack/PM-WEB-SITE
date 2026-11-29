import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {httpFixture} from '../tests/http-fixture.ts';
import {commercialGridScenario} from '../tests/fixtures/finance-p08.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {Decimal} from '../lib/finance-decimal.ts';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const evidence=process.env.FINANCE_COMMERCIAL_ENTRY_EVIDENCE??'.deploy/finance-case-stage-c';
const password='Synthetic-Commercial-Collaboration';
const test=await httpFixture({password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
let browser;
const command=reason=>({requestKey:crypto.randomUUID(),reason});

try{
  await mkdir(evidence,{recursive:true});
  const project=(await test.call('projects',{title:'Commercial collaboration acceptance'},test.cookie)).data.id;
  const path='projects/'+project+'/finance';
  const state=openStore(test.directory);
  const editors=['commercial-east','commercial-west'];
  try{
    const admin=state.get('users','admin');
    const actor={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'commercial-collaboration-browser'};
    for(const id of editors){
      const user=accountService(state).create(admin,{id,role:'editor',password},actor);
      policy(state).setMember(admin,project,user.id,'finance-commercial',actor);
    }
  }finally{state.db.close();}
  const official=await test.call(path+'/versions',{...command('Commercial baseline fixture'),snapshot:commercialGridScenario()},test.cookie);
  assert.equal(official.status,201);
  const original=path+'/versions/'+official.data.id;
  assert.equal((await test.call(original+'/freeze',{...command('Approve starting forecast'),revision:0,stateRevision:0},test.cookie)).status,200);
  const approvedSnapshot=(await test.call(original,undefined,test.cookie)).data.snapshot;
  const opened=await test.call(path+'/shared-draft',command('Open collaboration draft'),test.cookie);
  assert.equal(opened.status,201);
  const draft=opened.data.id,versionPath=path+'/versions/'+draft;
  const url=test.base+'/'+path+'/commercial?'+new URLSearchParams({version:official.data.id,product:'product-a',salesView:'markets'});
  const errors=[];
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
  const editorsInBrowser=await Promise.all(editors.map(async id=>{
    const context=await browser.newContext({viewport:{width:1440,height:1000}});
    assert.equal((await context.request.post(test.base+'/api/login',{data:{id,password}})).status(),200);
    const page=await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(url);
    const edit=page.locator('#fin-edit');
    assert.equal(await edit.innerText(),'Edit project finance');
    await edit.click();
    const grid=page.locator('#fin-commercial-grid'),table=grid.getByRole('region',{name:'Annual volume and selling prices'});
    await table.waitFor();
    await edit.filter({hasText:'Exit edit'}).waitFor();
    const view=new URL(page.url());
    assert.equal(view.pathname,new URL(url).pathname);
    assert.equal(view.searchParams.get('version'),draft);
    assert.equal(view.searchParams.get('product'),'product-a');
    assert.equal(view.searchParams.get('salesView'),'markets');
    const modal=page.locator('.fin-commercial-cell');
    return {context,page,grid,table,view,modal,
      save:grid.getByRole('button',{name:'Save draft',exact:true}),
      status:grid.locator('[data-grid-messages] > [role=status]'),review:grid.getByRole('button',{name:'Review latest revision'}),
      async enter(trigger,value,field){
        await table.getByRole('button',{name:trigger}).click();
        const focused=field?modal.locator('[name="'+field+'"]'):modal.locator('input:focus');
        await focused.fill(value);await modal.getByRole('button',{name:'Apply to table'}).click();
      },
      async reopen(revision){
        await page.reload();await edit.filter({hasText:'Exit editing'}).waitFor();
        await grid.locator('[data-grid-messages] > [role=status]').filter({hasText:'Revision '+revision+' · Saved'}).waitFor();
      }
    };
  }));
  const [east,west]=editorsInBrowser;
  const browse=await east.context.newPage();
  for(const section of ['commercial','bom','operations','factory-costs','engineering','prototypes','validation','investment','returns','budget']){
    await browse.goto(test.base+'/'+path+'/'+section+'?version='+official.data.id);
    const edit=browse.locator('#fin-edit');
    await edit.waitFor();
    assert.equal(await edit.count(),1);
    assert.equal(await browse.locator('#fin-copy-draft').count(),0);
  }
  const read=async()=>(await test.call(versionPath,undefined,test.cookie)).data;
  const waitPreview=async view=>view.status.filter({hasText:'Preview · Unsaved'}).waitFor();
  const saved=async(view,revision)=>{
    await view.save.click();
    await view.status.filter({hasText:'Saved · Revision '+revision+' ·'}).waitFor();
    assert.equal(view.page.url(),view.view.href);
    assert.equal((await read()).revision,revision);
  };
  const find=(snapshot,field,period='year-1')=>snapshot.inputs.find(row=>row.metricKey==='p08.'+field&&row.periodKey===period&&row.marketKey==='eu');
  const volume=/Europe.*2027.*Vehicle demand/;
  const quote=/Europe.*2027.*Original quote/;

  await east.enter(volume,'11000');await waitPreview(east);
  const discard=await Promise.all([
    east.page.waitForEvent('dialog').then(async dialog=>{const text=dialog.message();await dialog.dismiss();return text;}),
    east.page.locator('#module-bom').click()
  ]);
  assert.match(discard[0],/Discard the unsaved finance change/);
  assert.equal(east.page.url(),east.view.href);
  assert.match(await east.table.getByRole('button',{name:volume}).innerText(),/11000/);
  await east.page.locator('.fin-sales-options > summary').click();
  const versionSelector=east.page.locator('#fin-filter-version');
  const switchVersion=await Promise.all([
    east.page.waitForEvent('dialog').then(async dialog=>{const text=dialog.message();await dialog.dismiss();return text;}),
    versionSelector.selectOption(official.data.id)
  ]);
  assert.match(switchVersion[0],/Discard the unsaved finance change/);
  assert.equal(await versionSelector.inputValue(),draft);
  assert.equal(east.page.url(),east.view.href);
  await east.page.locator('.fin-sales-options > summary').click();
  await west.enter(volume,'Reference from second editor','reference');await waitPreview(west);await saved(west,1);
  await east.save.click();await east.review.click();await waitPreview(east);
  assert.equal(await east.grid.locator('.fin-grid-conflict').count(),0);
  await east.table.getByRole('button',{name:volume}).click();
  assert.equal(await east.modal.locator('[name=reference]').inputValue(),'Reference from second editor');
  await east.modal.getByRole('button',{name:'Cancel',exact:true}).click();
  await saved(east,2);
  await west.reopen(2);

  await east.enter(volume,'12000');await waitPreview(east);
  await west.enter(volume,'13000');await waitPreview(west);
  await saved(east,3);
  await west.save.click();await west.review.click();
  const overlap=west.grid.locator('.fin-grid-conflict');
  await overlap.waitFor();
  assert.match(await overlap.innerText(),/Vehicle demand \(12000 → 13000\)/);
  assert.doesNotMatch(await overlap.innerText(),/Source reference/);
  await west.page.screenshot({path:join(evidence,'commercial-real-editors-conflict.png'),fullPage:true});
  await overlap.getByRole('button',{name:'Keep my edits'}).click();await waitPreview(west);await saved(west,4);

  await east.reopen(4);
  await east.enter(quote,'130');await waitPreview(east);
  const put='**/versions/'+draft;
  await east.page.route(put,async route=>{
    if(route.request().method()!=='PUT')return route.continue();
    return route.fulfill({status:400,json:{error:'Forecast validation rejected by the test fixture'}});
  });
  await east.save.click();
  await east.status.filter({hasText:'Save rejected'}).waitFor();
  assert.equal(await east.save.isEnabled(),true);
  assert.match(await east.table.getByRole('button',{name:quote}).innerText(),/130/);
  assert.equal((await read()).revision,4);
  await east.page.unroute(put);

  let lostKey;
  const writes=[];
  east.page.on('request',request=>{
    if(request.method()==='PUT'&&request.url().endsWith('/versions/'+draft))writes.push(request.postDataJSON().requestKey);
  });
  await east.page.route(put,async route=>{
    if(route.request().method()!=='PUT')return route.continue();
    lostKey=route.request().postDataJSON().requestKey;
    const result=await route.fetch();
    assert.equal(result.status(),200);
    await route.abort('failed');
  });
  await east.save.click();
  await east.status.filter({hasText:'Save response lost'}).waitFor();
  assert.equal(await east.save.isEnabled(),true);
  assert.equal((await read()).revision,5);
  await east.page.unroute(put);
  await west.reopen(5);
  const privateReceipt=await west.context.request.get(test.base+'/api/'+path+'/workspace?'+new URLSearchParams({
    shape:'screen',module:'commercial',version:draft,saveRequestKey:lostKey
  }));
  assert.equal(privateReceipt.status(),200);
  assert.equal((await privateReceipt.json()).commercialSaveReceipt,undefined);
  const ownReceipt=await east.context.request.get(privateReceipt.url());
  assert.equal((await ownReceipt.json()).commercialSaveReceipt.revision,5);
  await west.enter(/Europe.*2027.*Configuration rate/,'85%');await waitPreview(west);await saved(west,6);
  await east.save.click();
  await east.status.filter({hasText:'Saved · Revision 5 · Showing latest revision 6'}).waitFor();
  assert.deepEqual(writes,[lostKey]);
  assert.match(await east.table.getByRole('button',{name:/Europe.*2027.*Configuration rate/}).innerText(),/85%/);
  assert.match(await east.table.getByRole('button',{name:quote}).innerText(),/130/);
  const jointlySaved=(await read()).snapshot;
  assert.equal(Decimal.from(find(jointlySaved,'vehicles').value).text(0),'13000');
  const savedQuote=find(jointlySaved,'sales_price');
  assert.equal(jointlySaved.sources.find(row=>row.key===savedQuote.sourceKey).externalKey,'Reference from second editor');
  console.log('E2 passed: two isolated editor accounts, independent merge, explicit overlap, validation failure and lost receipt');

  const add=east.grid.getByRole('button',{name:'Add market forecast',exact:true}).first();
  await add.click();
  assert.equal(await east.grid.locator('[data-grid-year]').inputValue(),'year-3');
  await east.grid.getByRole('button',{name:'Enter from blank',exact:true}).click();
  await east.modal.locator('[name=vehicles]').fill('15000');
  await east.modal.locator('[name=configuration]').fill('80%');
  await east.modal.locator('[name=units_per_vehicle]').fill('2');
  await east.modal.locator('[name=reference]').fill('Forecast for new year');
  await east.modal.getByRole('button',{name:'Apply to table'}).click();
  await east.enter(/Europe.*2029.*Original quote/,'96');
  await waitPreview(east);await saved(east,7);
  await west.reopen(7);
  await west.table.getByRole('button',{name:/Europe.*2029.*Vehicle demand/}).click();
  assert.equal(await west.modal.locator('[name=reference]').inputValue(),'Forecast for new year');
  await west.modal.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.deepEqual((await test.call(original,undefined,test.cookie)).data.snapshot,approvedSnapshot);
  await east.page.screenshot({path:join(evidence,'commercial-shared-year.png'),fullPage:true});
  console.log('Configured year forecast was saved in place and visible to both editors');

  await east.enter(quote,'Detailed quote reference','reference');await waitPreview(east);
  await west.enter(volume,'13100');await waitPreview(west);await saved(west,8);
  await east.save.click();await east.review.click();await waitPreview(east);await saved(east,9);
  await west.reopen(9);
  await west.table.getByRole('button',{name:quote}).click();
  assert.equal(await west.modal.locator('[name=reference]').inputValue(),'Detailed quote reference');
  await west.modal.getByRole('button',{name:'Cancel',exact:true}).click();

  await west.enter(volume,'14000');await waitPreview(west);
  const frozen=await test.call(versionPath+'/freeze',{...command('Approve the shared commercial draft'),revision:9,stateRevision:1},test.cookie);
  assert.equal(frozen.status,200);
  await west.save.click();
  await west.status.filter({hasText:'This draft has been approved and is read-only'}).waitFor();
  assert.equal(await west.save.isEnabled(),false);
  assert.match(await west.page.locator('#fin-draft-context').innerText(),/Approved Case.*Read-only/);
  assert.equal(await west.page.locator('#fin-open-batch-forecast').isEnabled(),false);
  await west.table.getByText('22,270',{exact:true}).waitFor();
  await west.grid.locator('details').getByText(/Vehicle demand · 14000/).waitFor();
  assert.doesNotMatch(await west.table.innerText(),/14000|14,000/);
  assert.equal((await read()).revision,10);
  await west.page.screenshot({path:join(evidence,'commercial-approved-retained-inputs.png'),fullPage:true});
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'collaboration-checks.json'),JSON.stringify({
    E2:['two distinct commercial editor accounts','independent edits merged against latest revision','same-field conflict reviewed',
      'validation rejection retained inputs','confirmed write recovered without repeating PUT','latest projection included later editor save',
      'another account could not query the save receipt','quote dialog rebased against a later independent edit',
      'approval preserved unsaved values in the previous tab','navigation and version switching protected unsaved inputs'],
    E3:['configured year added in place','other editor saw the new year','approved snapshot unchanged before approval','existing-year entry preserved the project horizon']
  },null,2)+'\n');
  console.log('Approved draft tab stayed read-only and retained its unsaved values');
}finally{
  await browser?.close();
  await test.stop();
}
