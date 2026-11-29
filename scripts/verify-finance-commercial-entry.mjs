import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { httpFixture } from '../tests/http-fixture.ts';
import { commercialGridScenario, fixedValue } from '../tests/fixtures/finance-p08.ts';
import { cashScenario } from '../tests/fixtures/finance-p06.ts';
import { addBusinessRecord } from '../lib/finance-business.ts';
import { openStore } from '../lib/database.ts';
import { accountService } from '../lib/accounts.ts';
import { policy } from '../lib/policy.ts';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const password='Synthetic-Commercial-Browser';
const fixture=await httpFixture({password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
const baselineRoot=process.env.FINANCE_COMMERCIAL_BASELINE_ROOT;
const evidence=process.env.FINANCE_COMMERCIAL_ENTRY_EVIDENCE;
let browser,baseline,baselineExit;

async function compareHomepages(browser,base,path,contextOptions,theme,width){
  const results=[];
  for(const url of [base,fixture.base]){
    const context=await browser.newContext(contextOptions);
    const page=await context.newPage();
    try {
      const login=await context.request.post(url+'/api/login',{data:{id:'admin',password}});
      assert.equal(login.status(),200);
      const views=[];
      for(const [name,route] of [['home','/'],['finance',path]]){
        await page.goto(url+route);
        const control=page.locator('[data-theme-control]').first();
        await control.selectOption(theme);
        await page.waitForLoadState('networkidle');
        await page.locator(name==='finance'?'.fin-overview-metrics':'.project-card').first().waitFor();
        const content=page.locator(name==='finance'?'#finance-workspace':'main').first();
        const picture=await page.screenshot({animations:'disabled'});
        views.push({text:await content.innerText(),picture,links:await content.locator('a').evaluateAll(links=>links.map(link=>link.getAttribute('href')))});
        assert.equal(await page.locator('[data-commercial-entry]').count(),0);
        if(evidence)await page.screenshot({path:join(evidence,[name,url===base?'before':'after',theme,width].join('-')+'.png'),animations:'disabled'});
      }
      results.push(views);
    } finally {await context.close();}
  }
  for(let i=0;i<results[0].length;i++){
    assert.equal(results[0][i].text,results[1][i].text,'Homepage text and values');
    assert.deepEqual(results[0][i].links,results[1][i].links,'Homepage links');
    assert(results[0][i].picture.equals(results[1][i].picture),'Homepage pixels');
  }
}

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  const project=(await fixture.call('projects',{title:'Commercial forecast acceptance'},fixture.cookie)).data.id;
  const api='projects/'+project+'/finance',path='/'+api;
  const accounts=openStore(fixture.directory);
  try{
    const admin=accounts.get('users','admin');
    const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'commercial-grid-reader'};
    const viewer=accountService(accounts).create(admin,{id:'salesreader',role:'viewer',password},context);
    policy(accounts).setMember(admin,project,viewer.id,'finance-reader',context);
  }finally{accounts.db.close();}
  const create=async(key,snapshot=commercialGridScenario())=>{
    const result=await fixture.call(api+'/versions',{requestKey:key,reason:'Isolated browser fixture',snapshot},fixture.cookie);
    assert.equal(result.status,201,JSON.stringify(result.data.error));return result.data.id;
  };
  const approve=async(id)=>{
    const path=api+'/versions/'+id;
    const {data}=await fixture.call(path,undefined,fixture.cookie);
    const result=await fixture.call(path+'/freeze',{requestKey:crypto.randomUUID(),reason:'Approve isolated fixture',
      revision:data.revision,stateRevision:data.stateRevision},fixture.cookie);
    assert.equal(result.status,200,JSON.stringify(result.data));
  };
  const readVersion=await create('homepage-forecast',{...commercialGridScenario(),name:'Initial commercial Case'});
  await approve(readVersion);
  const cash=await create('cash-forecast',cashScenario());
  await approve(cash);
  let oldBase;
  if(baselineRoot){
    const directory=await mkdtemp(join(tmpdir(),'finance-commercial-before-'));
    const source=new DatabaseSync(join(fixture.directory,'project-station.sqlite'),{readOnly:true});
    try {source.prepare('VACUUM INTO ?').run(join(directory,'project-station.sqlite'));}finally{source.close();}
    baseline=spawn(process.execPath,['--experimental-strip-types','server.ts'],{cwd:resolve(baselineRoot),
      env:{...process.env,DATA_DIR:directory,PORT:'0',ADMIN_PASSWORD:password,COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'},stdio:['ignore','pipe','inherit']});
    baselineExit=once(baseline,'exit');
    oldBase=await new Promise((ok,no)=>{
      const timer=setTimeout(()=>no(Error('Baseline server startup timed out')),10000);
      baseline.on('error',no);
      baseline.stdout.on('data',chunk=>{
        const match=/Local: (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk));
        if(match){clearTimeout(timer);ok(match[1]);}
      });
    });
  }
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
  if(oldBase)for(const theme of ['light','dark'])for(const width of [1440,390]){
    await compareHomepages(browser,oldBase,path+'?version='+readVersion,{viewport:{width,height:width===390?800:960},colorScheme:theme},theme,width);
    console.log(theme,width,'passed: identical website and finance homepages');
  }
  function linkedForecast(){
    const snapshot=commercialGridScenario();
    const fixtureYear1=snapshot.periods.find(p=>p.key==='year-1');
    fixtureYear1.metadata.calendarYear=2027;
    snapshot.periods=snapshot.periods.filter(p=>p.key!=='year-3');
    snapshot.inputs=snapshot.inputs.filter(row=>row.periodKey!=='year-3');
    const business=snapshot.inputs.filter(row=>row.metricKey.startsWith('p08.')&&row.module==='commercial');
    const commercialSources=new Set(business.map(row=>row.sourceKey));
    snapshot.inputs=snapshot.inputs.filter(row=>!business.includes(row));
    snapshot.sources=snapshot.sources.filter(row=>!commercialSources.has(row.key));
    snapshot.products.push({key:'product-b',label:'Product B',metadata:{active:true}});
    snapshot.markets.find(m=>m.key==='eu').metadata={};
    const decimal=fixedValue;
    function market(product,market,period,values,reference){
      addBusinessRecord(snapshot,{collection:'business',recordType:'commercial',productKey:product,marketKey:market,
        currency:'CNY',reference,values},[period],[],true);
    }
    const assumptions=(vehicles,configuration,units)=>({vehicles:decimal(vehicles),configuration:decimal(configuration,2),units_per_vehicle:decimal(units)});
    market('product-a','eu','year-1',{...assumptions(500,80,2),sales_price:decimal(40),future_annual_reduction:decimal(2,2)},'Shared vehicle forecast A');
    market('product-a','eu','year-2',assumptions(12000,70,2),'European 2028 plan');
    market('product-a','na','year-2',{planned_volume:decimal(4000),sales_price:decimal(110)},'North America RFQ');
    market('product-b','eu','year-1',{...assumptions(500,30,1),sales_price:decimal(25)},'Shared vehicle forecast B');
    return snapshot;
  }
  for(const [width,theme] of [[1440,'light'],[390,'dark'],[320,'light']]){
    const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,hasTouch:width<500});
    try{
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.setDefaultTimeout(10_000);
      assert.equal((await context.request.post(fixture.base+'/api/login',{data:{id:'admin',password}})).status(),200);
      const version=await create('linked-'+width,linkedForecast());
      const route=fixture.base+path+'/commercial?version='+version+'&baseline=none';
      const apiPath=api+'/versions/'+version;
      const grid=page.locator('#fin-commercial-grid'),summary=page.getByLabel('Commercial forecast summary');
      const status=grid.locator('[data-grid-messages] > [role=status]');
      const edit=page.locator('#fin-edit'),modal=grid.locator('.fin-commercial-cell');
      const apply=()=>modal.getByRole('button',{name:'Apply to table'}).click();
      const save=grid.getByRole('button',{name:'Save draft',exact:true});
      const cell=(product,market,period,field)=>grid.locator('[data-grid-output='+JSON.stringify(JSON.stringify([{product,market,period},field]))+']');
      const volume=(product,market,period)=>cell(product,market,period,'volume');
      const price=(market,period)=>cell('product-a',market,period,'unitPrice');
      const write=async revision=>{
        await save.click();
        await status.filter({hasText:'Saved · Revision '+revision+' ·'}).waitFor();
        assert.equal((await fixture.call(apiPath,undefined,fixture.cookie)).data.revision,revision);
      };
      const ready=()=>status.filter({hasText:'Preview · Unsaved'}).waitFor();
      await page.goto(route);await grid.waitFor();
      await page.locator('[data-theme-control]').first().selectOption(theme);
      assert.equal(await summary.locator('.fin-metric').count(),4);
      assert.equal(await grid.locator('tbody').count(),2);
      assert.equal(await volume('product-a','','year-1').getAttribute('data-grid-value'),'800');
      assert.equal(await volume('product-a','','year-2').getAttribute('data-grid-value'),'20800');
      assert.equal(await volume('product-b','','year-1').getAttribute('data-grid-value'),'150');
      assert.equal(await grid.locator('[data-grid-cell],input').count(),0);
      assert.equal(await page.locator('#fin-commercial-ledger').evaluate(node=>node.open),false);
      const overview=grid.locator('table.fin-grid-overview');
      const a=overview.locator('tbody').filter({has:page.getByRole('button',{name:'Show markets'})}).first();
      assert.deepEqual(await overview.getByRole('columnheader').allTextContents(),['Product / metric','2027','2028','Total sales (CNY)']);
      assert.equal(await a.getByRole('row').count(),2);
      assert.match(await a.getByRole('row').first().innerText(),/Product A[\s\S]*800[\s\S]*20,800/);
      assert.match(await a.getByRole('row').last().innerText(),/Weighted price[\s\S]*40\.00[\s\S]*52\.82/);
      assert.deepEqual(await overview.locator('tbody td[rowspan]').allTextContents(),['1,130.56K','3.75KPartial forecast']);
      assert.equal(await a.locator('td[rowspan] span').getAttribute('title'),'1,130,560.00 CNY');
      const totals=overview.locator('tfoot td');
      const projectSales=['35.75K','1,098.56KPartial forecast','1,134.31KPartial forecast'];
      assert.deepEqual(await totals.allTextContents(),projectSales);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      if(evidence)await page.screenshot({path:join(evidence,'commercial-product-overview-'+width+'.png'),animations:'disabled'});
      await a.getByRole('button',{name:'Show markets'}).click();
      assert.equal(await cell('product-a','eu','year-2','revenue').innerText(),'658,560.00');
      assert.deepEqual(await totals.allTextContents(),projectSales);
      await grid.getByRole('button',{name:'Hide markets'}).click();
      await page.goto(route+'&market=eu&period=year-1');
      await overview.getByRole('rowheader',{name:'Selected sales'}).waitFor();
      assert.deepEqual(await totals.allTextContents(),['35.75K','35.75K']);
      await page.goto(route+'&product=product-b&period=year-2');
      await overview.getByRole('rowheader',{name:'Selected sales'}).waitFor();
      assert.deepEqual(await totals.allTextContents(),['—','—']);
      await page.goto(route);await overview.waitFor();
      const market=page.locator('#fin-filter-market'),period=page.locator('#fin-filter-period');
      const options=page.locator('.fin-toolbar details');
      assert.equal(await options.evaluate(el=>el.open),false);
      assert(await period.isVisible());
      assert.equal((await period.boundingBox()).y,(await market.boundingBox()).y);
      assert.equal(await options.locator('a').count(),0);
      const expandedProducts=()=>grid.locator('[data-grid-toggle][aria-expanded=true]').evaluateAll(items=>items.map(item=>item.dataset.gridToggle));
      await edit.click();await edit.filter({hasText:'Exit editing'}).waitFor();
      assert.deepEqual(await expandedProducts(),['product-a']);
      await edit.click();await overview.waitFor();
      assert.deepEqual(await expandedProducts(),[]);
      await grid.locator('[data-grid-toggle="product-b"]').click();
      await edit.click();await edit.filter({hasText:'Exit editing'}).waitFor();
      await grid.locator('[data-grid-toggle="product-b"]').click();
      await edit.click();await overview.waitFor();
      assert.deepEqual(await expandedProducts(),['product-b']);
      await grid.locator('[data-grid-toggle="product-b"]').click();
      await edit.click();await edit.filter({hasText:'Exit edit'}).waitFor();
      const take=volume('product-a','eu','year-1').getByRole('button',{name:/Configuration rate/});
      await take.focus();await take.press('Enter');
      const configuration=modal.locator('[name=configuration]');
      assert.equal(await configuration.evaluate(node=>document.activeElement===node),true);
      await configuration.fill('101');
      await modal.getByRole('alert').filter({hasText:'100%'}).waitFor();
      await configuration.fill('85');
      await modal.getByText(/850 pieces/).waitFor();
      assert(await modal.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
      if(evidence)await page.screenshot({path:join(evidence,'commercial-volume-modal-'+width+'.png'),animations:'disabled'});
      await page.keyboard.press('Escape');
      assert.equal(await volume('product-a','','year-1').getAttribute('data-grid-value'),'800');
      assert.equal(await take.evaluate(node=>document.activeElement===node),true);
      await take.click();await configuration.fill('85');await apply();await ready();
      assert.equal(await volume('product-a','','year-1').getAttribute('data-grid-value'),'850');
      assert.equal(await volume('product-b','','year-1').getAttribute('data-grid-value'),'150');
      await write(1);
      if(width===1440){
        await volume('product-a','na','year-2').getByRole('button',{name:/Entered volume.*4,000/}).click();
        await modal.locator('[name=planned_volume]').fill('4,150');await apply();await ready();
        assert.equal(await volume('product-a','','year-2').getAttribute('data-grid-value'),'20950');
        await grid.getByRole('button',{name:'Undo',exact:true}).click();
        assert.equal(await volume('product-a','','year-2').getAttribute('data-grid-value'),'20800');
      }
      const quote=price('eu','year-1').getByRole('button',{name:/Original quote/});
      await quote.click();await modal.locator('[name=sales_price]').fill('42');await apply();await ready();
      assert.equal(Number(await price('eu','year-2').getAttribute('data-grid-value')),41.16);
      assert.equal(await price('eu','year-2').getByRole('button',{name:/41\.16/}).count(),0);
      assert.equal(Number(await price('na','year-2').getAttribute('data-grid-value')),110);
      const still=page.url();await write(2);assert.equal(page.url(),still);
      await save.click();await status.filter({hasText:'Draft is up to date · Revision 2'}).waitFor();

      await grid.getByRole('button',{name:'+ Add 2029',exact:true}).click();
      const yearForm=grid.getByRole('dialog',{name:'Add sales forecast for 2029?'});
      assert.equal(await yearForm.locator('input').count(),0);
      await yearForm.getByRole('button',{name:'Add to draft'}).click();await ready();
      await grid.getByRole('columnheader',{name:/2029/}).waitFor();
      assert.equal(Number(await price('eu','operating-2029').getAttribute('data-grid-value')),40.34);
      await write(3);
      const operating=await fixture.call(api+'/workspace?shape=screen&module=operations&version='+version,undefined,fixture.cookie);
      assert.ok(operating.data.current.periods.some(p=>p.key==='operating-2029'));
      await grid.getByRole('button',{name:'Delete 2029',exact:true}).click();
      let deletion=grid.getByRole('dialog',{name:'Delete sales forecast for 2029?'});
      await deletion.getByRole('button',{name:'Cancel',exact:true}).click();
      await grid.getByRole('columnheader',{name:/2029/}).waitFor();
      await grid.getByRole('button',{name:'Delete 2029',exact:true}).click();
      await deletion.getByRole('button',{name:'Confirm delete 2029'}).click();await ready();
      assert.equal(await grid.getByRole('columnheader',{name:/2029/}).count(),0);
      await grid.getByRole('button',{name:'Undo',exact:true}).click();
      await grid.getByRole('columnheader',{name:/2029/}).waitFor();
      await grid.getByRole('button',{name:'Delete 2029',exact:true}).click();
      await deletion.getByRole('button',{name:'Confirm delete 2029'}).click();await ready();await write(4);

      await page.locator('#fin-filter-product').selectOption('product-a');
      await page.locator('#fin-filter-market').selectOption('eu');
      await quote.click();await modal.locator('[name=rule]').uncheck();await apply();await ready();
      assert.equal(await price('eu','year-2').getByRole('button',{name:/Enter quote/}).count(),1);
      await write(5);
      await price('eu','year-2').getByRole('button',{name:/Original quote/}).click();
      await modal.locator('[name=sales_price]').fill('45');await apply();await ready();await write(6);
      const batch=page.getByRole('button',{name:'Paste from Excel',exact:true});
      await batch.click();
      const excel=page.getByRole('dialog',{name:'Paste annual forecasts from Excel'});
      const paste=excel.locator('textarea');
      await paste.fill('2027\t500\t105%\t2\tQuote\t42\tCNY\tInvalid source');
      await excel.getByRole('button',{name:'Apply to table'}).click();
      await excel.getByText(/Row 1.*100%/).waitFor();
      await paste.fill('2027\t500\t85%\t2\tQuote\t42\tCNY\tExcel source');
      await excel.getByRole('button',{name:'Apply to table'}).click();await ready();await write(7);
      await page.locator('#fin-commercial-ledger summary').first().click();
      await page.locator('#fin-commercial-ledger').getByText('Excel source',{exact:true}).first().waitFor();
      if(width===1440){
        const endpoint='**/versions/'+version;
        await quote.click();await modal.locator('[name=sales_price]').fill('43');await apply();await ready();
        let unblock,confirmWrite;
        const held=new Promise(resolve=>{unblock=resolve;});
        const committed=new Promise(resolve=>{confirmWrite=resolve;});
        const writes=[];
        await page.route(endpoint,async intercepted=>{
          if(intercepted.request().method()!=='PUT')return intercepted.continue();
          writes.push(intercepted.request().postDataJSON());
          const response=await intercepted.fetch();
          confirmWrite(response.status());await held;
          await intercepted.fulfill({response}).catch(()=>{});
        });
        try{
          await save.click();
          assert.equal(await committed,200);
          await grid.getByRole('button',{name:'Stop waiting',exact:true}).click();
          await status.filter({hasText:'Stopped waiting for save'}).waitFor();
          const requests=[];
          page.on('request',request=>{if(request.method()==='GET')requests.push(new URL(request.url()).searchParams.get('saveRequestKey'));});
          await write(8);
          assert.equal(writes.length,1);
          assert.ok(requests.includes(writes[0].requestKey));
        }finally{unblock();await page.unroute(endpoint);}

        await quote.click();await modal.locator('[name=sales_price]').fill('44');await apply();await ready();
        const retry=[];
        let release;
        const unanswered=new Promise(resolve=>{release=resolve;});
        await page.route(endpoint,async intercepted=>{
          if(intercepted.request().method()!=='PUT')return intercepted.continue();
          retry.push(intercepted.request().postDataJSON());
          if(retry.length===1){await unanswered;await intercepted.abort().catch(()=>{});}
          else await intercepted.continue();
        });
        try{
          await save.click();
          await status.filter({hasText:'Save response timed out'}).waitFor({timeout:20_000});
          assert.equal((await fixture.call(apiPath,undefined,fixture.cookie)).data.revision,8);
          await write(9);
          assert.equal(retry.length,2);assert.deepEqual(retry[1],retry[0]);
        }finally{release();await page.unroute(endpoint);}
      }
      const layout=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
      assert.equal(layout.document,layout.viewport,'Commercial workspace fits the viewport with source inputs open');
      assert.deepEqual(errors,[]);
      await approve(version);
      await page.goto(route);await grid.waitFor();assert.equal(await grid.locator('[data-grid-cell]').count(),0);
      assert.equal(await volume('product-a','','year-1').getAttribute('data-grid-value'),'850');
      await page.goto(fixture.base+path+'/commercial?version='+cash);
      await page.getByRole('heading',{name:'Commercial forecast unavailable'}).waitFor();
      console.log(theme,width,'passed: shared draft, editable drivers, independent products, future pricing, years, Excel and sources');
    }finally{await context.close();}
  }
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  try{
    const page=await context.newPage();
    assert.equal((await context.request.post(fixture.base+'/api/login',{data:{id:'admin',password}})).status(),200);
    const latest=(await fixture.call(api+'/shared-draft',undefined,fixture.cookie)).data;
    assert.equal(latest.version,null);
    assert.notEqual(latest.parent.id,readVersion);
    await page.goto(fixture.base+path+'?version='+readVersion);
    const open=page.locator('#fin-edit');
    const status=page.locator('#fin-edit-status');
    assert.equal(await status.innerText(),'Open a shared draft based on '+latest.parent.name+'.');
    if(evidence)await page.screenshot({path:join(evidence,'shared-draft-from-history.png'),animations:'disabled'});
    const create=page.waitForResponse(response=>response.url().endsWith('/shared-draft')&&response.request().method()==='POST');
    await open.click();
    const created=await create;
    assert.equal(created.status(),201);
    const selected=await created.json();
    assert.equal(selected.parentId,latest.parent.id);
    await page.locator('#fin-filter-version option:checked').filter({hasText:'Shared draft'}).waitFor({state:'attached'});
    await page.goto(fixture.base+path+'/commercial?version='+readVersion+'&salesView=inputs');
    const commercialEdit=page.locator('#fin-edit');
    await commercialEdit.waitFor();
    const draft=(await fixture.call(api+'/shared-draft',undefined,fixture.cookie)).data;
    assert.equal(await commercialEdit.innerText(),'Edit project finance');
    const joinDraft=page.waitForResponse(response=>response.url().endsWith('/shared-draft')&&response.request().method()==='POST');
    await commercialEdit.click();
    const reopened=await joinDraft;
    assert.equal(reopened.status(),200);
    assert.equal((await reopened.json()).id,selected.id);
    await page.locator('p.fin-muted').filter({hasText:'Shared draft · '+draft.version.name}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('version'),selected.id);
    if(evidence)await page.screenshot({path:join(evidence,'shared-draft-commercial.png'),animations:'disabled'});
    console.log('The same Edit entry opens the shared draft from finance overview and Commercial');

    await page.goto(fixture.base+path+'/budget?budgetView=versions&version='+selected.id);
    const approveButton=page.getByRole('button',{name:'Review and approve Case'});
    await approveButton.click();
    const approveDialog=page.getByRole('dialog',{name:'Approve finance Case'});
    assert.match(await approveDialog.innerText(),/Revision 0/);
    const versionPath=api+'/versions/'+selected.id;
    const candidate=(await fixture.call(versionPath,undefined,fixture.cookie)).data.snapshot;
    const changed=candidate.inputs.find(row=>row.metricKey==='p08.vehicles');
    changed.value=fixedValue(12345);
    const save=await fixture.call(versionPath,{requestKey:crypto.randomUUID(),reason:'Department changed volume during review',
      snapshot:candidate,revision:0},fixture.cookie,'PUT');
    assert.equal(save.status,200,JSON.stringify(save.data));
    await approveDialog.getByLabel('Approval reason').fill('Review the original forecast');
    await approveDialog.getByRole('button',{name:'Confirm approval'}).click();
    await approveDialog.getByText('Review the latest version before approving. Revision 0 → 1',{exact:false}).waitFor();
    assert.match(await approveDialog.innerText(),/Vehicle demand[\s\S]*12345 vehicles/);
    assert.equal(await approveDialog.getByRole('button',{name:'Confirm approval'}).isVisible(),false);
    if(evidence)await page.screenshot({path:join(evidence,'stale-approval-review.png'),animations:'disabled'});
    await approveDialog.getByRole('button',{name:'Reload version for review'}).click();
    await approveButton.click();
    assert.match(await approveDialog.innerText(),/Revision 1/);
    await approveDialog.getByLabel('Approval reason').fill('Approve reviewed revision');
    const freeze=page.waitForResponse(response=>response.url().endsWith('/freeze')&&response.request().method()==='POST');
    await approveDialog.getByRole('button',{name:'Confirm approval'}).click();
    assert.equal((await freeze).status(),200);
    await page.locator('[data-budget-version="'+selected.id+'"]').getByText('Approved Case · Read-only').waitFor();
    assert.equal(await approveButton.count(),0);
    console.log('Stage B: the Versions page reviews stale approval differences and approves the reviewed revision');
  }finally{await context.close();}
}finally{
  await browser?.close();
  if(baseline){baseline.kill();await baselineExit;}
  await fixture.stop();
}
