import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';

const run=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
const account=JSON.parse(await readFile(run.credentials,'utf8'));
const design=await readFile('docs/validation/project-finance/CASE-001/设计审核/财务工作台交互审核稿.html','utf8');
const reference=JSON.parse(design.match(/class="fr-data">([^<]+)<\/script>/)[1]);
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance';
const query='?version='+run.original+'&period=year-2019';
const evidence=process.env.FINANCE_MANUFACTURING_EVIDENCE;
const measured=process.argv.includes('--measured');
const workflow=process.argv.includes('--workflow');
const investmentOnly=process.argv.includes('--actual-investment');
assert(!(measured&&workflow),'Run measured and design workflows on separate clean copies');
assert(!(measured||workflow)||(process.env.FINANCE_REVIEW_CASE&&run.isolated===true&&run.port!==18755),
  'Manufacturing write verification requires an isolated CASE-001 copy on its own port');
if(investmentOnly)assert(run.isolated&&process.env.FINANCE_REVIEW_CASE&&![11187,18755].includes(run.port));
const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']
});
const screenshot=(page,name)=>evidence?page.screenshot({path:join(evidence,'04-'+name+'.png'),animations:'disabled'}):undefined;

async function signIn(context,login=account){
  const response=await context.request.post(base+'/api/login',{data:{id:login.id,password:login.password}});
  assert.equal(response.status(),200);
}

const apiPath=base+'/api/projects/'+run.project+'/finance';
const versionUrl=apiPath+'/versions/'+run.original;
const responseBody=async response=>{
  const result=await response.json();
  assert.ok(response.ok(),JSON.stringify(result));
  return result;
};
const current=async context=>responseBody(await context.request.get(versionUrl));
async function openCaseDraft(context){
  const shared=await responseBody(await context.request.get(apiPath+'/shared-draft'));
  if(shared.version?.id===run.original)return;
  assert.equal((await current(context)).revision,127);
  const page=await context.newPage();
  try{
    await page.goto(finance+'/operations'+query);
    await page.getByRole('button',{name:'Edit project finance'}).click();
    const dialog=page.getByRole('dialog',{name:'Select the shared draft'});
    const select=dialog.getByLabel('Version',{exact:true});
    assert.equal(await select.inputValue(),'');
    await select.selectOption(run.original);
    await dialog.getByRole('button',{name:'Confirm selection and edit'}).click();
    await page.getByRole('button',{name:'Exit editing'}).waitFor();
    const state=await responseBody(await context.request.get(apiPath));
    assert.equal(state.sharedDraft.version.id,run.original);
    assert.equal(state.sharedDraft.version.revision,127);
    for(const candidate of shared.candidates.filter(row=>row.id!==run.original)){
      assert.equal(state.versions.find(row=>row.id===candidate.id)?.draftAccess,'history');
    }
  }finally{await page.close();}
}
const summaryValues=page=>page.locator('[data-operations-metric] .fin-value').allTextContents();
async function checkEditWorkflow(){
  const context=await browser.newContext({viewport:{width:1440,height:1050},colorScheme:'light'});
  const other=await browser.newContext({viewport:{width:390,height:960},colorScheme:'dark'});
  await signIn(context);await openCaseDraft(context);
  const secondEditor={id:'m03-review-engineer',password:crypto.randomUUID()};
  const accountRecord=await responseBody(await context.request.post(base+'/api/users',{
    data:{...secondEditor,name:'Manufacturing review engineer',role:'editor'}
  }));
  await responseBody(await context.request.post(base+'/api/projects/'+run.project+'/members',{
    data:{userUid:accountRecord.id,groupId:'finance-operations'}
  }));
  await signIn(other,secondEditor);
  const page=await context.newPage(),second=await other.newPage(),home=finance+'/operations'+query;
  const open=async (target,product,intent,station)=>{
    const trigger=target.locator('[data-op-product="'+product+'"][data-op-edit="'+intent+'"]'+(station?'[data-op-station="'+station+'"]':''));
    await trigger.click();
    const dialog=target.getByRole('dialog');
    await dialog.waitFor();
    return {trigger,dialog,form:dialog.locator('form')};
  };
  const field=(form,name)=>form.locator('[name="'+name+'"]');
  const review=async (target,dialog)=>{
    const result=target.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/preview?view=panel'));
    await dialog.getByRole('button',{name:'Preview Change',exact:true}).click();
    const evaluated=await responseBody(await result);
    assert.equal(evaluated.persisted,false);
    assert.equal(evaluated.saveBlocked,false);
    await dialog.getByRole('button',{name:'Apply',exact:true}).click();
    return evaluated;
  };
  const save=async (target,dialog)=>{
    const result=target.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===versionUrl);
    await dialog.getByRole('button',{name:'Save and continue',exact:true}).click();
    const saved=await responseBody(await result);
    await dialog.waitFor({state:'hidden'});
    await target.getByLabel('Manufacturing summary').waitFor();
    return saved;
  };
  const proposed=async (target,product,intent,value,station)=>{
    const {dialog,form,trigger}=await open(target,product,intent,station);
    await field(form,intent==='rate'?'hourly-rate':'station-value').fill(value);
    await field(form,'reviewer').fill('CASE-001 acceptance');
    await field(form,'reference').fill('Isolated source edit');
    return {dialog,form,trigger};
  };
  await page.goto(finance+query);
  await page.locator('#module-operations').click();
  await page.getByLabel('Manufacturing summary').waitFor();
  assert.deepEqual(await summaryValues(page),['0.192%','10,864.50','2.7161','453.00']);
  const first=await proposed(page,'outboard','ct','12','op-31');
  assert.equal(await first.dialog.getByRole('combobox',{name:'Design action'}).count(),0);
  const preview=await review(page,first.dialog);
  assert.equal(preview.fields.length,2);
  assert.deepEqual([preview.operations.productBefore.weighted,preview.operations.productAfter.weighted],['2.7105','2.8799']);
  assert.deepEqual([preview.operations.productBefore.direct,preview.operations.productAfter.direct],['4336.77','4607.81']);
  assert.equal(preview.operations.after.direct,'11135.55');
  assert.equal((await current(context)).revision,127);
  await first.dialog.getByRole('row',{name:/Weighted labor per good piece/}).scrollIntoViewIfNeeded();
  await screenshot(page,'manufacturing-design-preview');
  assert.equal((await save(page,first.dialog)).revision,128);
  assert.deepEqual(await summaryValues(page),['0.197%','11,135.55','2.7839','453.00']);
  await page.reload();await page.getByLabel('Manufacturing summary').waitFor();
  assert.match(await page.locator('[data-op-product="outboard"][data-op-edit="ct"][data-op-station="op-31"]').innerText(),/^12$/);
  await page.goto(home+'&product=center');
  await page.getByLabel('Manufacturing summary').waitFor();
  assert.equal((await summaryValues(page))[2],'2.3999');
  await page.goto(home.replace('2019','2020')+'&product=outboard');
  await page.getByLabel('Manufacturing summary').waitFor();
  assert.equal((await summaryValues(page))[2],'2.8460');
  await page.goto(home);
  const twice=await proposed(page,'outboard','ct','13','op-31');
  const twicePreview=await review(page,twice.dialog);
  assert.deepEqual([twicePreview.operations.productAfter.weighted,twicePreview.operations.productAfter.direct],['3.0493','4878.86']);
  assert.equal((await save(page,twice.dialog)).revision,129);
  const calibration=await proposed(page,'outboard','rate','44');
  await review(page,calibration.dialog);assert.equal((await save(page,calibration.dialog)).revision,130);
  await page.reload();
  assert.equal(await page.locator('[data-op-product="outboard"][data-op-edit="rate"]').innerText(),'44.0000');
  const canceled=await proposed(page,'outboard','ct','14','op-31');
  await page.keyboard.press('Escape');
  await canceled.dialog.waitFor({state:'hidden'});
  assert.equal(await canceled.trigger.evaluate(el=>el===document.activeElement),true);
  assert.equal((await current(context)).revision,130);
  const noop=await proposed(page,'outboard','ct','13','op-31');
  await noop.dialog.getByRole('button',{name:'Preview Change'}).click();
  assert.equal(await noop.dialog.locator('#fin-save').isDisabled(),true);
  await noop.dialog.getByRole('button',{name:'Close',exact:true}).click();
  assert.equal((await current(context)).revision,130);

  const beforeQuotes=await summaryValues(page);
  const beforeCalculation=await responseBody(await context.request.get(versionUrl+'/calculation'));
  const quote=async (product,kind,station,price,model,coverage)=>{
    const {dialog,form}=await open(page,product,kind,station);
    for(const [key,value] of Object.entries({model,'quote-amount':price,reviewer:'CASE-001 acceptance',reference:'Isolated quote '+model}))
      await field(form,key).fill(value);
    await field(form,'coverage').selectOption(coverage);
    await review(page,dialog);await save(page,dialog);
  };
  await quote('double_buckle','fixture','op-36','0','Sample fixture','tooling');
  await quote('outboard','station','op-32','500.25','Outboard station','line');
  await quote('center','station','op-33','610.15','Centre station','standalone');
  await page.reload();await page.getByLabel('Manufacturing summary').waitFor();
  assert.deepEqual(await summaryValues(page),beforeQuotes);
  assert.equal(await page.locator('[data-op-product="single_buckle"][data-op-edit="fixture"][data-op-station="op-36"]').innerText(),'0.00 CNY');
  assert.equal(await page.locator('[data-op-product="outboard"][data-op-edit="station"][data-op-station="op-32"]').innerText(),'500.25 CNY');
  assert.equal(await page.locator('[data-op-product="center"][data-op-edit="station"][data-op-station="op-33"]').innerText(),'610.15 CNY');
  const afterCalculation=await responseBody(await context.request.get(versionUrl+'/calculation'));
  assert.equal(afterCalculation.calculationSha256,beforeCalculation.calculationSha256);
  await page.getByRole('region',{name:/^Equipment quotes/}).filter({hasText:'Outboard station'}).scrollIntoViewIfNeeded();
  await screenshot(page,'manufacturing-equipment-quotes');

  await second.goto(home);
  assert.equal(await second.locator('[data-op-edit="rate"]').count(),0);
  const stale=await proposed(second,'outboard','repeats','2','op-31');
  await review(second,stale.dialog);
  const savedByFirst=await proposed(page,'outboard','ct','14','op-31');
  await review(page,savedByFirst.dialog);await save(page,savedByFirst.dialog);
  await stale.dialog.getByRole('button',{name:'Save and continue'}).click();
  await stale.dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await save(second,stale.dialog);
  assert.equal(await second.locator('[data-op-product="outboard"][data-op-edit="ct"][data-op-station="op-31"]').innerText(),'14');
  assert.equal(await second.locator('[data-op-product="outboard"][data-op-edit="repeats"][data-op-station="op-31"]').innerText(),'2');

  await page.reload();
  const overlap=await proposed(second,'outboard','ct','16','op-31');
  await review(second,overlap.dialog);
  const competitor=await proposed(page,'outboard','ct','15','op-31');
  await review(page,competitor.dialog);await save(page,competitor.dialog);
  await overlap.dialog.getByRole('button',{name:'Save and continue'}).click();
  await overlap.dialog.getByText(/Original 14 · Current 15 · Your candidate 16/).waitFor();
  await overlap.dialog.getByRole('button',{name:'Preview my value against the current draft'}).click();
  await overlap.dialog.getByRole('button',{name:'Apply',exact:true}).click();
  const revision=(await current(other)).revision;
  await second.route(versionUrl,async route=>{
    if(route.request().method()!=='PUT')return route.continue();
    const committed=await route.fetch();
    assert.ok(committed.ok());
    await route.abort('connectionreset');
  },{times:1});
  await overlap.dialog.getByRole('button',{name:'Save and continue'}).click();
  await overlap.dialog.locator('#fin-impact-status').getByText(/fetch|network/i).waitFor();
  assert.equal((await current(other)).revision,revision+1);
  assert.equal((await save(second,overlap.dialog)).revision,revision+1);
  assert.equal(await second.locator('[data-op-product="outboard"][data-op-edit="ct"][data-op-station="op-31"]').innerText(),'16');
  const roleChange=await proposed(second,'outboard','ct','17','op-31');
  await review(second,roleChange.dialog);
  await responseBody(await context.request.patch(base+'/api/projects/'+run.project+'/members',{
    data:{userUid:accountRecord.id,groupId:'finance-reader'}
  }));
  const denied=second.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===versionUrl);
  await roleChange.dialog.getByRole('button',{name:'Save and continue'}).click();
  assert.equal((await denied).status(),403);
  assert.equal((await current(context)).revision,revision+1);
  console.log('B, C, E, G browser: twice-saved design, calibration, cancellation, independent equipment prices, stale-field rebase, overlap confirmation and lost-receipt retry passed');
  await context.close();await other.close();
}

async function checkMeasuredBatch(){
  const context=await browser.newContext({viewport:{width:1440,height:1050},colorScheme:'light'});
  await signIn(context);
  await openCaseDraft(context);
  const page=await context.newPage();
  await page.goto(finance+'/operations'+query+'&product=outboard');
  const design=new URL(await page.locator('a[id^="operation-outboard-"]').first().getAttribute('href'),base);
  design.pathname=design.pathname.replace(/\/([^/]+)$/,'/batch-$1');
  await page.goto(design.href);
  const form=page.locator('#fin-impact-form');
  const values={reviewer:'Local acceptance',reference:'Isolated test batch for navigation',batch:'CASE-001-LOCAL-TEST',date:'2019-07-01','person-hours':'2','good-pieces':'100'};
  for(const [key,value] of Object.entries(values))await form.locator('[name="'+key+'"]').fill(value);
  const times=form.locator('input[name^=ct-]');
  assert.equal(await times.count(),2);
  await times.nth(0).fill('11.5');await times.nth(1).fill('20.5');
  const factors=form.locator('input[name^=factor-]');
  for(const input of await factors.all())await input.fill('0.90');
  const preview=page.waitForResponse(response=>response.url().includes('/preview?view=panel'));
  await page.getByRole('button',{name:'Preview Change',exact:true}).click();
  const candidate=await preview;
  assert.equal(candidate.status(),200);
  assert.equal((await candidate.json()).saveBlocked,false);
  const save=page.waitForResponse(response=>response.request().method()==='PUT'&&response.url().includes('/finance/versions/'));
  await page.getByRole('button',{name:'Save Draft',exact:true}).click();
  assert.equal((await save).status(),200);
  const batch=page.getByRole('heading',{name:/Pilot · CASE-001-LOCAL-TEST/});
  await batch.waitFor();
  await page.reload();await batch.waitFor();
  await page.locator('.fin-impact > summary').click();
  const detail=page.locator('.fin-op-product');
  assert.match(await detail.innerText(),/2 person-hours · 100 good pieces/);
  assert.match(await detail.innerText(),/Reference record/);
  const observed=await detail.locator('.fin-op-line tbody tr td:nth-child(3)').allTextContents();
  assert.deepEqual(observed,['11.5','20.5']);
  const costs=await context.newPage();
  await costs.goto(finance+'/operations'+query);
  await costs.getByLabel('Manufacturing summary').waitFor();
  assert.deepEqual(await summaryValues(costs),['0.192%','10,864.50','2.7161','453.00']);
  await costs.close();
  await detail.getByRole('link',{name:'Design AME-001',exact:true}).last().waitFor();
  assert.equal(await detail.locator('.fin-op-line a[href*="/investment/"]').count(),1);
  await batch.scrollIntoViewIfNeeded();await screenshot(page,'isolated-measured');
  const batchUrl=page.url();
  await page.locator('#fin-operation-records').click();
  await page.getByRole('heading',{name:'Operations and direct labor'}).waitFor();
  await page.goto(batchUrl);await page.locator('#fin-impact-form').waitFor();
  const selection=page.locator('#fin-impact-form');
  await selection.locator('[name=reviewer]').fill('Local acceptance');
  await selection.locator('[name=reference]').fill('Isolated review of measured labor basis');
  const evaluated=page.waitForResponse(response=>response.url().includes('/preview?view=panel'));
  await page.getByRole('button',{name:'Preview Change',exact:true}).click();
  const updated=await evaluated;
  assert.equal(updated.status(),200);
  const previewBody=await updated.json(),index=previewBody.candidate.periods.indexOf('year-2019');
  assert.equal(previewBody.persisted,false);
  assert.equal(previewBody.comparison.products.outboard.periodic[index].unit_labor.after.displayValue,'0.8640');
  const saved=page.waitForResponse(response=>response.request().method()==='PUT'&&response.url().includes('/finance/versions/'));
  await page.getByRole('button',{name:'Save Draft',exact:true}).click();
  assert.equal((await saved).status(),200);
  await page.goto(finance+'/operations'+query+'&product=outboard');
  const summary=page.getByLabel('Manufacturing summary'),stationRows=page.getByRole('region',{name:'Product operations and cycle times'});
  await summary.waitFor();
  assert.deepEqual((await summary.locator('.fin-value').allTextContents()).slice(1),['1,382.34','0.8640','266.67']);
  assert.match(await stationRows.innerText(),/Measured · 2019-07-01/);
  assert.match(await stationRows.innerText(),/90% A × Q/);
  assert.deepEqual(await stationRows.locator('tr td:nth-child(3)').allTextContents(),['11.5','20.5']);
  await screenshot(page,'isolated-measured-overview');
  await page.goto(finance+'/operations'+query);
  await page.getByLabel('Manufacturing summary').waitFor();
  assert.deepEqual(await summaryValues(page),['0.140%','7,910.08','1.9775','453.00']);
  console.log('Isolated batch: preview and save 11.5/20.5 s, explicit measured basis, 0.8640 CNY/piece; source design and shared asset links verified');
  await context.close();

  if(run.reader){
    const reader=await browser.newContext({viewport:{width:390,height:960}});
    await signIn(reader,run.reader);
    const readPage=await reader.newPage();
    await readPage.goto(finance+'/operations'+query+'&product=outboard');
    await readPage.locator('a[id^=operation-]').first().click();
    await readPage.getByText(/Read-only access/).waitFor();
    assert.equal(await readPage.locator('#fin-impact-form,#fin-record-batch').count(),0);
    await reader.close();
  }
}

async function checkManufacturingInvestment(){
  const admin=await browser.newContext();await signIn(admin);
  if(!(await responseBody(await admin.request.get(apiPath))).sharedDraft.version)await openCaseDraft(admin);
  const draft=(await responseBody(await admin.request.get(apiPath))).sharedDraft.version;
  const login={id:'me-investment-check',password:crypto.randomUUID()};
  const user=await responseBody(await admin.request.post(base+'/api/users',{data:{...login,name:'Manufacturing asset check',role:'editor'}}));
  await responseBody(await admin.request.post(base+'/api/projects/'+run.project+'/members',{data:{userUid:user.id,groupId:'finance-operations'}}));
  const me=await browser.newContext({viewport:{width:1582,height:1253}});
  await signIn(me,login);const page=await me.newPage();page.setDefaultTimeout(12000);
  const url=finance+'/operations?version='+draft.id+'&financeMode='+draft.id+'&period=year-2019&product=';
  const item=(kind,line,station)=>page.locator('[data-op-investment="'+kind+'"][data-op-line="'+line+'"][data-op-station="'+station+'"]');
  const screen=async module=>responseBody(await admin.request.get(apiPath+'/workspace?module='+module+'&version='+draft.id));
  const before=(await screen('investment')).capital.assets;
  const shared=before.find(a=>a.record.lineId==='ame-32'&&a.record.category==='line');
  assert(shared);let revision=draft.revision;
  async function saveInvestment(trigger,amount,freshId){
    await trigger.click();const dialog=page.getByRole('dialog'),field=name=>dialog.locator('[name="'+name+'"]');
    assert.equal(new URL(page.url()).pathname.endsWith('/operations'),true);
    if(freshId){
      for(const [key,value] of Object.entries({'asset-id':freshId,title:freshId,me:'ME acceptance',purchase:'Invoice acceptance',basis:'Dedicated to centre',
        'schedule-id':'paid','schedule-share':'1','schedule-reference':'Payment evidence'}))await field(key).fill(value);
      await field('schedule-period').selectOption('year-2019');
    }
    await field('gross').fill(amount);
    const preview=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/preview?view=panel'));
    await dialog.getByRole('button',{name:'Preview Change',exact:true}).click();
    assert.equal((await responseBody(await preview)).saveBlocked,false);
    const receipt=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/versions/'+draft.id));
    await dialog.locator('#fin-save').click();assert.equal((await responseBody(await receipt)).revision,++revision);
    await dialog.waitFor({state:'hidden'});await page.reload();await trigger.waitFor();
    assert.equal(Number((await trigger.innerText()).split(' ')[0].replaceAll(',','')),Number(amount));
  }
  await page.goto(url+'center');
  await saveInvestment(item('line','ame-32','op-33'),String(Number(shared.originalAmount)+1000));
  await page.goto(url+'outboard');assert.match(await item('line','ame-32','op-32').innerText(),/3,251,000/);
  await page.goto(url+'center');
  for(const [kind,amount] of [['station','12500'],['fixture','845'],['in_house_tooling','3900']])
    await saveInvestment(item(kind,'ame-34','op-34'),amount,'ME-'+kind);
  await item('line','ame-32','op-33').scrollIntoViewIfNeeded();await screenshot(page,'manufacturing-actual-investment');
  const after=(await screen('investment')).capital.assets;
  assert.equal(after.length,before.length+3);
  assert.equal(after.find(a=>a.key===shared.key).originalAmount,'3251000.00');
  assert.deepEqual(after.find(a=>a.key===shared.key).record.allocations,shared.record.allocations);
  const adminPage=await admin.newPage();
  await adminPage.goto(finance+'/investment/'+shared.key+'?view=items&version='+draft.id+'&financeMode='+draft.id);
  await adminPage.locator('#fin-capital-source').waitFor();
  assert.match(await adminPage.locator('#fin-capital-source').innerText(),/3251000\.00 CNY/);
  assert.equal(await adminPage.locator('#fin-edit-asset').count(),0);
  await admin.close();await me.close();
  console.log('Manufacturing-only editor saved four physical asset classes in place; both products share one line and M08 reads the saved amount.');
}

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  if(investmentOnly)await checkManufacturingInvestment();
  for(const theme of investmentOnly?[]:['light','dark'])for(const width of workflow||measured?[1440,390]:[1440,390,320]){
    const context=await browser.newContext({viewport:{width,height:width===390?1010:960},colorScheme:theme==='light'?'dark':'light'});
    await signIn(context);
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const filter=key=>page.locator('#fin-filter-'+key),back=page.locator('.fin-back');
    const noOverflow=async()=>{
      const actual=await page.evaluate(()=>document.documentElement.scrollWidth);
      if(actual!==width)console.log('Elements extending past viewport',await page.evaluate(()=>
        [...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+1&&
          !el.closest('.fin-table-scroll,.fin-nav,.fin-annual-scroll')).slice(0,20).map(el=>[el.tagName,el.id,el.className])));
      assert.equal(actual,width);
    };
    const scope=async(product,period)=>{
      assert.equal(await filter('product').inputValue(),product);
      assert.equal(await filter('period').inputValue(),period);
      assert.equal(await filter('version').inputValue(),run.original);
      await noOverflow();
    };
    const title=name=>page.getByRole('heading',{name,exact:true});
    await page.goto(finance+query);
    await page.locator('#metric-npv').waitFor();
    await page.locator('[data-theme-control]').first().selectOption(theme);
    await page.goto(finance+'?version='+run.original);await page.locator('#metric-npv').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    assert.match(await page.locator('.fin-overview-metrics').innerText(),/151,178\.46K/);
    assert.equal(await page.locator('#fin-more-settings').evaluate(el=>el.open),false);

    await page.locator('#module-operations').click();await title('Operations and direct labor').waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/All products · 2019/);
    const manufacturing=page.getByLabel('Manufacturing summary');
    const stationTables=page.getByRole('region',{name:/^Product operations and cycle times/});
    const stationTable=stationTables.first();
    const annualLabor=page.getByRole('region',{name:'Annual unit labor forecast',exact:true});
    assert.deepEqual(await page.getByRole('navigation',{name:'Manufacturing views'}).getByRole('link').allTextContents(),
      ['Operations & cycle times','Unit labor by year']);
    assert.deepEqual(await manufacturing.locator('.fin-value').allTextContents(),['0.192%','10,864.50','2.7161','453.00']);
    const columns=await manufacturing.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert.equal(columns,width>800?4:2);
    await page.getByRole('link',{name:'View basis',exact:true}).click();
    await page.locator('#fin-op-cost-basis').getByText('5,663,264.92 CNY',{exact:true}).waitFor();
    await page.getByRole('link',{name:'View breakdown',exact:true}).click();
    assert.match(await page.locator('#fin-op-investment-basis').innerText(),/New line 3,250,000.00 · In-house tooling 1,280,000.00/);
    await page.locator('#fin-op-cost-basis summary').click();
    await page.locator('#fin-op-investment-basis summary').click();
    assert.equal(await title('Routes & Batch Measurements').count(),0);
    await noOverflow();
    await manufacturing.scrollIntoViewIfNeeded();
    await screenshot(page,'manufacturing-overview-'+theme+'-'+width);
    if(evidence&&width===320)await manufacturing.screenshot({path:join(evidence,'04-four-metrics-'+theme+'-320.png')});
    if(width===320){await context.close();continue;}
    for(let i=0;i<8;i++){
      const year=reference.periods[i+1];
      if(i){
        await filter('period').selectOption('year-'+year);
        await page.waitForFunction(y=>document.querySelector('.fin-op-overview')?.textContent.includes(y),year);
      }
      const rows=await stationTables.locator('tbody tr').evaluateAll(nodes=>nodes.map(row=>({
        key:row.querySelector('a[id^=operation-]').id,
        values:[...row.querySelectorAll('td')].map(cell=>cell.innerText),shared:row.cells[0].textContent.includes('Shared line')
      })));
      assert.equal(rows.length,8);
      for(const line of reference.lines){
        const row=rows.find(row=>row.key==='operation-'+line.p+'-op-'+line.row),actual=row.values;
        const productYear=reference.products.find(product=>product.id===line.p).a[i+1];
        assert.deepEqual(actual.slice(0,5),[line.people,line.ct,line.repeat,line.oee*100+'%',line.eff*100+'%'].map(String),year+' '+line.name);
        assert(Math.abs(Number(actual[5])-productYear.rate)<0.000051,year+' hourly rate');
        assert(Math.abs(Number(actual[6])-productYear.unitlabor)<0.000051,year+' unit labor');
        assert.equal(row.shared,line.shared,year+' '+line.name+' shared line');
      }
    }
    await filter('period').selectOption('');
    await page.waitForFunction(()=>document.querySelector('.fin-scope')?.textContent.includes('2019'));
    await page.locator('#fin-ops-annual').click();await annualLabor.waitFor();
    assert.equal(await annualLabor.locator('thead th').count(),9);
    for(const expected of reference.products)for(let i=0;i<8;i++){
      const link=annualLabor.locator('#labor-year-'+expected.id+'-year-'+reference.periods[i+1]);
      assert(Math.abs(Number(await link.innerText())-expected.a[i+1].unitlabor)<0.000051,expected.id+' unit labor '+reference.periods[i+1]);
    }
    await annualLabor.locator('#labor-year-outboard-year-2020').click();await stationTable.waitFor();
    assert.equal(await filter('product').inputValue(),'outboard');
    assert.equal(await filter('period').inputValue(),'year-2020');
    await back.click();await annualLabor.waitFor();
    await page.goto(finance+'/operations?version='+run.original);await stationTable.waitFor();
    await page.locator('#operations-product-outboard').click();await title('Operations and direct labor').waitFor();
    await scope('outboard','year-2019');
    const product=page.locator('.fin-op-product');
    assert.equal(await stationTables.count(),1);
    assert.match(await stationTable.innerText(),/43\.1982/);
    await page.getByText('Design assumptions',{exact:true}).click();
    await page.getByRole('link',{name:'Design AME-001',exact:true}).click();await page.locator('.fin-impact > summary').waitFor();
    await title('Design AME-001').waitFor();await scope('outboard','year-2019');
    if(width===1440&&theme==='light'){
      await page.locator('.fin-impact > summary').click();
      await product.locator('h3').first().scrollIntoViewIfNeeded();await screenshot(page,'design-light');
    }
    const designUrl=page.url(),assetLink=product.locator('.fin-op-line a[href*="/investment/"]');
    const assetPath=new URL(await assetLink.getAttribute('href'),base).pathname;
    await assetLink.click();await page.locator('#fin-capital-source').waitFor();
    assert.match(await page.locator('#fin-capital-source').innerText(),/3250000\.00 CNY/);
    await back.click();await title('Design AME-001').waitFor();
    assert.equal(page.url(),designUrl);await scope('outboard','year-2019');
    await back.click();await scope('outboard','year-2019');
    await page.goBack();await scope('','');
    await page.locator('#operations-product-center').click();await scope('center','year-2019');
    await stationTable.locator('a[id^=operation-center-]').first().click();
    await title('Design AME-001').waitFor();
    const centerAsset=page.locator('.fin-op-product .fin-op-line a[href*="/investment/"]');
    assert.equal(new URL(await centerAsset.getAttribute('href'),base).pathname,assetPath);
    await back.click();await scope('center','year-2019');
    await back.click();await scope('','');
    await stationTables.locator('#operation-double_buckle-op-36').click();
    await scope('double_buckle','year-2019');
    const repeats=await page.locator('.fin-op-line tbody tr td:nth-child(5)').allTextContents();
    assert.deepEqual(repeats,['2','2']);
    assert.match(await product.innerText(),/No linked asset in this version/);
    await filter('period').selectOption('year-2020');await scope('double_buckle','year-2020');
    await title('Operations and direct labor').waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/2020/);
    await page.goBack();await scope('double_buckle','year-2019');
    await page.goto(finance+'/operations?version='+run.original+'&opsView=routes&product=double_buckle&period=year-2020');
    await stationTable.waitFor();await scope('double_buckle','year-2020');
    assert.equal(new URL(page.url()).searchParams.get('opsView'),'stations');
    await page.goto(finance+'/operations?version='+run.original+'&period=year-2027');
    await manufacturing.waitFor();
    assert.deepEqual((await manufacturing.locator('.fin-value').allTextContents()).slice(1,4),['0.00','—','453.00']);
    assert.match(await manufacturing.innerText(),/0 pieces/);
    await page.goto(finance+'/operations?version='+run.cash);
    await title('Manufacturing forecast unavailable').waitFor();
    assert.equal(await manufacturing.count(),0);

    await page.goto(finance+query);await page.locator('#module-factory-costs').click();
    await title('Factory cost and launch by period').waitFor();
    const table=page.getByRole('region',{name:'Factory cost breakdown',exact:true});
    assert.equal(await table.locator('#factory-cost-total-launch').innerText(),'350,000.00');
    await filter('product').selectOption('outboard');
    await scope('outboard','year-2019');
    assert.equal(await table.locator('tbody tr').count(),7);
    await page.locator('#factory-cost-outboard-fixed').click();
    const annual=page.getByRole('region',{name:'Annual factory cost comparison',exact:true});
    await annual.waitFor();assert.equal(await annual.locator('tbody tr').count(),11);
    assert.match(await annual.getByRole('row',{name:/^2019/}).innerText(),/6,790\.76 CNY.*4\.2442 CNY/s);
    assert.match(await annual.getByRole('row',{name:/^2020/}).innerText(),/405,595\.95 CNY.*3\.4760 CNY/s);
    const assumption=page.locator('.fin-business-overview').filter({has:title('Cost assumption')});
    assert.match(await assumption.innerText(),/Financials RO Ret_SPR4!E189:E209/);
    if(width===1440&&theme==='dark')await screenshot(page,'factory-dark');
    if(width===390&&theme==='light'){
      await annual.evaluate(el=>el.scrollIntoView({block:'center'}));await screenshot(page,'factory-mobile-light');
    }
    await assumption.getByRole('button',{name:'Sources',exact:true}).click();
    const sources=page.getByRole('dialog',{name:'Calculation sources'});
    await sources.locator('ul li').first().waitFor();
    await sources.getByRole('button',{name:'Close',exact:true}).click();
    await page.locator('#factory-assumption').click();
    await page.locator('.fin-impact > summary').waitFor();await scope('outboard','year-2019');
    assert.match(await page.locator('.fin-impact').innerText(),/Financials RO Ret_SPR4!E189:E209/);
    await back.click();await annual.waitFor();await scope('outboard','year-2019');
    await page.locator('#factory-period-year-2020').click();
    await annual.waitFor();await scope('outboard','year-2020');
    assert.match(await assumption.innerText(),/Financials RO Ret_SPR4!F189:F209/);
    await page.reload();await annual.waitFor();await scope('outboard','year-2020');
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    await page.goBack();await annual.waitFor();await scope('outboard','year-2019');

    const expense=field=>finance+'/factory-costs'+query+'&product=outboard&factoryCost='+field;
    await page.goto(expense('variable'));
    await title('Variable manufacturing overhead by year').waitFor();
    assert.match(await assumption.innerText(),/1\.89909759/);
    await page.goto(expense('scrap'));
    await title('Scrap by year').waitFor();
    assert.match(await assumption.innerText(),/0\.5%/);
    await page.goto(expense('launch'));
    await title('Launch by year').waitFor();
    assert.match(await annual.getByRole('row',{name:/^2019/}).innerText(),/200,000\.00 CNY/);
    assert.match(await annual.getByRole('row',{name:/^2020/}).innerText(),/0\.00 CNY/);
    await page.locator('#factory-period-year-2027').click();
    await annual.waitFor();await scope('outboard','year-2027');
    const cells=await annual.getByRole('row',{name:/^2027/}).locator('td').allTextContents();
    assert.equal(cells[0],'0.00 CNY');
    assert.match(cells[1],/No forecast volume/);
    assert.equal(cells[2],'0');
    await back.click();await annual.waitFor();await scope('outboard','year-2019');
    assert.deepEqual(errors,[]);
    console.log(theme,width,'passed: operations, shared equipment, two repeats, factory source, multi-year amounts, zero volume, history and K');
    if(width===1440&&theme==='light'){
      await page.goto(finance+query);
      await page.locator('#module-bom').click();
      await title('Project cost overview').waitFor();
      await page.locator('#module-investment').click();
      await page.getByRole('heading',{name:/Equipment & Investment/}).first().waitFor();
      await page.locator('#investment-class-outboard-line').click();
      await page.getByRole('link',{name:/3PGA/}).waitFor();
      console.log('Adjacent BOM overview and Equipment & Investment opened through the project finance navigation');
    }
    await context.close();
  }
  if(measured)await checkMeasuredBatch();
  if(workflow)await checkEditWorkflow();
}finally{await browser.close();}
