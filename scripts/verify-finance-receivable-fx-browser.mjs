import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {httpFixture} from '../tests/http-fixture.ts';
import {p10Scenario} from '../tests/fixtures/finance-p10.ts';
import {mixedFxScenario} from '../tests/fixtures/finance-fx.ts';

const evidence=resolve(process.env.FINANCE_STAGE4_EVIDENCE??'.deploy/finance-entry-v2-stage4');
await mkdir(evidence,{recursive:true});
const data=await mkdtemp(join(evidence,'receivable-fx-'));
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const password=randomUUID();
const range={from:'year-0',to:'year-2'};
const errors=[];
let fixture,browser;
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const editor=(page,name)=>page.locator('#fin-impact-form [name="'+name+'"]');
const copy=(locator,name)=>locator.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});
const reason=reason=>({requestKey:randomUUID(),reason});

async function api(path,body,method=body===undefined?'GET':'POST',status=200){
  const result=await fixture.call(path,body,fixture.cookie,method);
  assert.equal(result.status,status,JSON.stringify(result.data).slice(0,700));
  return result.data;
}
async function pageFor(width){
  const context=await browser.newContext({viewport:{width,height:950}});
  const login=await context.request.post(fixture.base+'/api/login',{data:{id:'admin',password}});
  assert.equal(login.status(),200);
  const page=await context.newPage();page.setDefaultTimeout(11000);
  page.on('pageerror',error=>errors.push(error.stack??error.message));
  return page;
}
async function newProject(title,snapshot){
  const {id}=await api('projects',{title}),path='projects/'+id+'/finance';
  const result=await api(path+'/shared-draft',{...reason('Initialize browser acceptance'),snapshot},'POST',201);
  return {path,version:result.id,url:fixture.base+'/'+path,v:path+'/versions/'+result.id};
}
async function applyTermsSeed(v,changeSet){
  const {revision}=await api(v),body={...reason('Record earlier product working capital evidence'),effectivePeriod:range,revision,changeSet};
  const preview=await api(v+'/preview',body);
  return api(v,{...body,...reason('Save prior product terms'),candidateSha256:preview.candidateSha256,
    previewCalculationVersion:preview.calculationVersion},'PUT');
}
async function preview(page,matcher='/preview?view=panel',label='Preview Change'){
  const pending=page.waitForResponse(response=>response.url().endsWith(matcher)&&response.request().method()==='POST');
  await button(page,label).click();
  const response=await pending;
  assert.equal(response.status(),200,await response.text());
  return response.json();
}
async function save(page,path,label='Save Draft'){
  const pending=page.waitForResponse(response=>response.url().endsWith('/api/'+path)&&response.request().method()==='PUT');
  await button(page,label).click();
  const response=await pending;
  assert.equal(response.status(),200,await response.text());
  return response.json();
}

async function runTerms(){
  const seed=p10Scenario(),inputs=[...seed.inputs];
  seed.name='Signed customer working capital';
  for(const letter of ['b','c']){
    seed.products.push({key:'product-'+letter,label:'Product '+letter.toUpperCase(),metadata:{active:true}});
    seed.lines.push({key:'line-'+letter,label:'Line '+letter,metadata:{productKey:'product-'+letter}});
    seed.inputs.push(...inputs.map(row=>({...row,key:row.key+':'+letter,productKey:'product-'+letter,lineKey:row.lineKey?'line-'+letter:null})));
  }
  const {path,v,url,version}=await newProject('Customer term acceptance',seed);
  await applyTermsSeed(v,['a','b','c'].map(letter=>({collection:'capital',record:{kind:'terms',productKey:'product-'+letter,period:'year-1',
    receivableDays:letter==='c'?'60':'75',payableDays:'30',inventoryDays:'15',days:360,tax:'0.2',release:false,
    reference:'Existing dated quote '+letter.toUpperCase()}})));
  const page=await pageFor(1440),sources=url+'/returns?returnDetail=sources';
  await page.goto(url);
  await page.locator('#module-returns').click();
  await page.goto(sources);
  await page.locator('#fin-new-receivable-default').click();
  await editor(page,'customer').fill('OEM-01');
  await editor(page,'effective').selectOption('year-1');
  await editor(page,'days').fill('75');
  await editor(page,'reference').fill('Signed OEM terms · 75 days');
  await preview(page);await save(page,v);
  await page.locator('#fin-receivable-source').waitFor();
  for(const letter of ['a','b','c']){
    await page.goto(sources);
    await page.locator('#fin-new-receivable-assignment').click();
    await editor(page,'product').selectOption('product-'+letter);
    await editor(page,'effective').selectOption('year-1');
    await editor(page,'customer').fill('OEM-01');
    if(letter==='c'){
      await editor(page,'mode').selectOption('exception');
      await editor(page,'days').fill('60');
    }else{
      const choices=editor(page,'legacySource').locator('option');
      assert.match(await choices.last().textContent(),new RegExp('75 days .*Existing dated quote '+letter.toUpperCase()));
      await editor(page,'legacySource').selectOption({index:1});
    }
    await editor(page,'reference').fill('Signed assignment '+letter.toUpperCase());
    await preview(page);await save(page,v);
    await page.locator('#fin-receivable-source').waitFor();
  }
  const current=await api(v);
  const frozen=await api(v+'/freeze',{...reason('Approve prior 75-day terms'),revision:current.revision,stateRevision:current.stateRevision});
  const approved=await api(v+'/calculation');
  const fork=await api(path+'/shared-draft',reason('Create next draft from approved terms'),'POST',201);
  const draft=path+'/versions/'+fork.id;
  await page.goto(sources+'&version='+fork.id);
  await page.getByRole('link',{name:'Signed OEM terms · 75 days',exact:true}).click();
  await page.locator('#fin-edit-receivable').click();
  await editor(page,'effective').selectOption('year-2');
  await editor(page,'days').fill('80');
  await editor(page,'reference').fill('Signed OEM renewal · 80 days');
  const review=await preview(page);
  assert.deepEqual(review.receivableImpact.map(row=>[row.product,row.period,row.before,row.after,row.mode]),[
    ['product-a','year-2','75','80','inherited'],['product-b','year-2','75','80','inherited'],['product-c','year-2','60','60','exception']]);
  const impact=page.locator('[data-receivable-impact]');
  await impact.getByText('Product exception retained',{exact:true}).waitFor();
  await copy(impact,'01-receivable-impact-desktop');
  await save(page,draft);await page.locator('#fin-receivable-source').waitFor();

  const mobile=await pageFor(390),working=mobile.getByRole('region',{name:'Working capital by product',exact:true});
  await mobile.goto(url+'/returns?returnDetail=working-capital&period=year-2&version='+fork.id);
  await working.waitFor();
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth),390);
  for(const [label,days] of [['Product A','80'],['Product B','80'],['Product C','60']]){
    const row=working.getByRole('row').filter({hasText:label});
    assert.equal((await row.locator('td').first().innerText()).split('\n')[0],days);
    assert.match(await row.locator('td').first().innerText(),days==='80'?/Inherited · From 2028/:/Product exception · From 2027/);
  }
  await mobile.reload();await working.getByText('Product exception · From 2027',{exact:true}).waitFor();
  await copy(working,'02-working-capital-mobile');
  const report=await api(draft+'/calculation'),old=await api(v+'/calculation');
  assert.equal(old.revision,frozen.revision);
  assert.equal(old.snapshotSha256,approved.snapshotSha256);
  assert.equal(old.calculationSha256,approved.calculationSha256);
  const values=(source,metric)=>['product-a','product-b','product-c'].map(key=>source.calculation.products[key].periodic
    .slice(1).map(row=>row[metric].displayValue));
  assert.deepEqual(values(old,'receivables'),[['41666.67','41666.67'],['41666.67','41666.67'],['33333.33','33333.33']]);
  assert.deepEqual(values(report,'receivables'),[['41666.67','44444.44'],['41666.67','44444.44'],['33333.33','33333.33']]);
  assert.deepEqual(values(report,'nwc_change').map(items=>items[1]),['-2777.78','-2777.78','0.00']);
  await page.context().close();await mobile.context().close();
  return {impact:review.receivableImpact,approvedRevision:frozen.revision,approvedSnapshotStable:true,
    receivables:values(report,'receivables'),cashMovement:values(report,'nwc_change')};
}

async function runFx(){
  const {v,url}=await newProject('Original currency pairs acceptance',mixedFxScenario());
  const page=await pageFor(390);
  const form=page.locator('#fin-fx-form'),fx=(name)=>form.locator('[name="'+name+'"]');
  const eq=page.locator('[data-fx-equivalences]');
  async function open(){
    await page.goto(url);
    const settings=page.locator('#fin-more-settings');
    if(!await settings.evaluate(el=>el.open))await settings.locator(':scope > summary').click();
    await page.locator('#fin-fx-settings > summary').click();await form.waitFor();
  }
  async function pair(index,from,to,rate){
    if(index>=await form.locator('[data-fx-pair]').count())await button(form,'Add currency pair').click();
    const row=form.locator('[data-fx-pair]').nth(index);
    await row.locator('[name=fx-from]').selectOption(from);
    await row.locator('[name=fx-to]').selectOption(to);
    await row.locator('[name=fx-rate]').fill(rate);
  }
  await open();
  await fx('quoteMode').selectOption('pairs');
  await fx('base').selectOption('CNY');
  await pair(0,'USD','CNY','6.82');
  await pair(1,'EUR','USD','1.15');
  await fx('reason').fill('Explicit original quotes for the forecast');
  const blocked=await preview(page,'/fx-preview','Preview rate changes');
  assert(blocked.missingFx.some(message=>message.includes('JPY')));
  await eq.getByText('1 EUR = 7.843 CNY',{exact:true}).waitFor();
  await page.getByText(/FX to collect/).waitFor();
  assert(await button(form,'Save version rates').isDisabled());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await copy(eq,'03-fx-cross-rate-mobile');
  await pair(2,'USD','JPY','150');
  assert.deepEqual((await preview(page,'/fx-preview','Preview rate changes')).missingFx,[]);
  await save(page,v,'Save version rates');
  await eq.waitFor({state:'hidden'});
  const cny=await api(v+'/calculation');

  await open();
  await fx('base').selectOption('USD');
  assert.equal(await form.locator('[name="fx-rate"]').first().inputValue(),'6.82');
  await fx('reason').fill('Rebase the same economic quotes');
  const previewed=await preview(page,'/fx-preview','Preview rate changes');
  await eq.getByText('1 EUR = 7.843 CNY',{exact:true}).waitFor();
  assert.deepEqual(previewed.missingFx,[]);
  await save(page,v,'Save version rates');
  const usd=await api(v+'/calculation');
  for(const metric of ['revenue','total_cost','operating_profit','npv']){
    assert.deepEqual(usd.calculation.metrics[metric].exact,cny.calculation.metrics[metric].exact,metric);
  }
  const rates=(await api(v)).snapshot.policy.fx;
  assert.deepEqual(rates.quotes,[{from:'USD',to:'CNY',rate:'6.82'},{from:'EUR',to:'USD',rate:'1.15'},{from:'USD',to:'JPY',rate:'150'}]);
  await page.context().close();
  return {pairs:rates.quotes,derived:previewed.equivalences.find(row=>row.from==='EUR'&&row.to==='CNY'),bases:['CNY','USD'],
    equivalentAtInternalPrecision:true,totalCost:usd.calculation.metrics.total_cost.displayValue,missingFx:blocked.missingFx};
}

try{
  fixture=await httpFixture({directory:data,password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--no-proxy-server']});
  const terms=await runTerms(),fx=await runFx();
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'receivable-fx.json'),JSON.stringify({browser:browser.version(),node:process.version,terms,fx,errors},null,2)+'\n');
  console.log('Receivable terms and FX browser checks passed:',evidence);
}finally{
  await browser?.close();await fixture?.stop();await rm(data,{recursive:true,force:true,maxRetries:3,retryDelay:250});
}
