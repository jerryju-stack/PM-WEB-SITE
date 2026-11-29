import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {httpFixture} from '../tests/http-fixture.ts';
import {p10Scenario} from '../tests/fixtures/finance-p10.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';

const evidence=resolve(process.env.FINANCE_COMMITMENT_EVIDENCE??'.deploy/finance-entry-v2-stage3');
await mkdir(evidence,{recursive:true});
const scratch=await mkdtemp(join(evidence,'fixture-'));
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const password=randomUUID(),env={COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'};
const results={};
const errors=[];
let browser,fixture,legacy;
const form=p=>p.locator('#fin-impact-form');
const field=(p,name)=>form(p).locator('[name="'+name+'"]');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const summary=p=>p.locator('#fin-development-commitment');
const previewBox=p=>p.locator('[data-commitment-preview]');
const screenshot=(target,name)=>target.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});
const put=r=>r.request().method()==='PUT'&&r.url().includes('/finance/versions/');
const previewRequest=r=>r.request().method()==='POST'&&r.url().includes('/preview?view=panel');

async function context(fixture,user,password,width=1440){
  const ctx=await browser.newContext({viewport:{width,height:960}});
  assert.equal((await ctx.request.post(fixture.base+'/api/login',{data:{id:user,password}})).status(),200);
  const page=await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  return {ctx,page};
}
async function readPreview(page){
  const wait=page.waitForResponse(previewRequest);
  await button(page,'Preview Change').click();
  const response=await wait;
  assert.equal(response.status(),200,await response.text());
  const value=await response.json();
  assert.equal(value.persisted,false);
  assert.equal(value.saveBlocked,false);
  await previewBox(page).waitFor();
  return {value,request:response.request().postDataJSON(),schedule:value.fields[0].commitment};
}
async function save(page,preview,expected=200){
  const wait=page.waitForResponse(put);
  await button(page,'Save Draft').click();
  const response=await wait;
  assert.equal(response.status(),expected,await response.text());
  const result=await response.json();
  if(expected===200){
    assert.equal(result.calculationSha256,preview.value.calculationSha256);
    await summary(page).waitFor().catch(async error=>{
      const body=await page.locator('main').innerText({timeout:1000}).catch(()=>'');
      throw new Error('Saved plan could not be reopened at '+page.url()+'\n'+body.slice(-2200)+'\n'+errors.join('\n'),{cause:error});
    });
    await page.waitForFunction(()=>!document.querySelector('#fin-impact-form'));
  }
  return result;
}
async function setupTerms(page,title,engineering){
  await field(page,'title').fill(title);
  await field(page,'reference').fill('Isolated source '+title);
  if(engineering){
    await field(page,'role').fill('PM');
    await field(page,'rate').fill('200');
  }
}
async function ratios(page,quantity,amount,rows){
  await field(page,'mode').selectOption('ratio');
  await field(page,'total-quantity').fill(quantity);
  if(amount!==null)await field(page,'total-amount').fill(amount);
  for(const [period,percent,payment=period] of rows){
    await field(page,'percent:'+period).fill(percent);
    await field(page,'payment:'+period).selectOption(payment);
  }
}
async function editPlan(page){
  await page.locator('#fin-development-edit-commitment').click();
  await field(page,'mode').waitFor();
}
async function editPeriod(page,period){
  await summary(page).locator('tbody a').filter({hasText:new RegExp('^'+period+'$')}).click();
  await page.locator('#fin-development-edit').click();
  await field(page,'intent').waitFor();
}
const allocation=schedule=>schedule.byPeriod.map(line=>[line.period,line.quantity,line.amount,line.paymentPeriod]);
const delta=(preview,metric)=>preview.value.comparison.periodic.map(row=>row[metric]?.delta?.displayValue??null);

try{
  const data=join(scratch,'new');
  await mkdir(data);
  fixture=await httpFixture({directory:data,password,env});
  let response=await fixture.call('projects',{title:'No-template development commitment acceptance'},fixture.cookie);
  assert.equal(response.status,200);
  const project=response.data.id,root='projects/'+project+'/finance';
  const seed=p10Scenario();
  seed.name='Working forecast';
  response=await fixture.call(root+'/shared-draft',{requestKey:randomUUID(),reason:'Set test product, periods, and operating assumptions',snapshot:seed},fixture.cookie);
  assert.equal(response.status,201,JSON.stringify(response.data));
  const v=root+'/versions/'+response.data.id,version=response.data.id;
  const api=async (path=v)=>{
    const result=await fixture.call(path,undefined,fixture.cookie);
    assert.equal(result.status,200);
    return result.data;
  };
  const store=openStore(data);
  try{
    const admin=store.get('users','admin'),actor={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:randomUUID()};
    for(const role of ['engineering','validation','reader']){
      const member=accountService(store).create(admin,{id:'test-'+role,role:role==='reader'?'viewer':'editor',password},actor);
      policy(store).setMember(admin,project,member.id,'finance-'+role,actor);
    }
  }finally{store.db.close();}
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--no-proxy-server']});
  const engineering=await context(fixture,'test-engineering',password),p=engineering.page;
  await p.goto(fixture.base+'/');
  await p.locator('a[href="/projects/'+project+'/finance"]').click();
  await p.locator('#module-engineering').click();
  await p.getByRole('link',{name:'New work package',exact:true}).click();
  await setupTerms(p,'Engineering design commitment',true);
  const half=[['year-1','50'],['year-2','50']];
  await ratios(p,'200',null,half);
  const first=await readPreview(p);
  assert.deepEqual(allocation(first.schedule),[['year-1','100','20000.00','year-1'],['year-2','100','20000.00','year-2']]);
  assert.deepEqual(delta(first,'development_gross'),['0.00','20000.00','20000.00']);
  await screenshot(previewBox(p),'01-engineering-preview');

  let committed;
  await p.route('**/api/'+v,async route=>{
    assert.equal(route.request().method(),'PUT');
    const original=await route.fetch();
    assert.equal(original.status(),200);
    committed={payload:route.request().postDataJSON(),response:await original.json()};
    await route.abort('failed');
  },{times:1});
  await button(p,'Save Draft').click();
  await p.waitForFunction(()=>/failed|network/i.test(document.querySelector('#fin-impact-status')?.textContent??'')&&
    !document.querySelector('#fin-save')?.disabled);
  const retry=p.waitForRequest(r=>r.method()==='PUT'&&r.url().endsWith('/api/'+v));
  const saved=await save(p,first);
  assert.deepEqual((await retry).postDataJSON(),committed.payload);
  assert.deepEqual(saved,committed.response);
  assert.equal(saved.revision,1);
  const planUrl=p.url();
  await p.reload();
  await summary(p).getByText(/200 h · 40000.00 CNY/).waitFor();
  results.engineering={fiftyFifty:allocation(first.schedule),retryRevision:saved.revision,receiptReused:true};

  await editPlan(p);
  await ratios(p,'200',null,half);
  const repeated=await readPreview(p);
  assert.deepEqual(allocation(repeated.schedule),allocation(first.schedule));
  await save(p,repeated);
  const refreshed=await api();
  assert.equal(refreshed.snapshot.inputs.filter(row=>row.metricKey==='p10.cost').length,2);
  assert.equal(refreshed.snapshot.inputs.filter(row=>row.metricKey==='p10.commitment').length,1);
  results.engineering.repeated={totalHours:repeated.schedule.quantity,totalAmount:repeated.value.fields[0].afterLabel,periodRecords:2};
  const periodLabel=seed.periods.find(row=>row.key==='year-1').label;
  await editPeriod(p,periodLabel);
  await field(p,'intent').selectOption('redistribute');
  await field(p,'quantity').fill('120');
  const redistribute=await readPreview(p);
  assert.deepEqual(redistribute.schedule.byPeriod.map(row=>row.quantity),['120','80']);
  await save(p,redistribute);
  await editPeriod(p,periodLabel);
  await field(p,'intent').selectOption('revise');
  await field(p,'quantity').fill('125');
  const revise=await readPreview(p);
  assert.equal(revise.schedule.quantity,'205');
  assert.deepEqual(revise.schedule.byPeriod.map(row=>row.quantity),['125','80']);
  await save(p,revise);
  results.engineering.redistributed=allocation(redistribute.schedule);
  results.engineering.revised=allocation(revise.schedule);

  const second=await context(fixture,'admin',password);
  await second.page.goto(planUrl);
  await editPlan(second.page);
  await editPlan(p);
  await field(second.page,'total-quantity').fill('230');
  await field(p,'total-quantity').fill('210');
  const ahead=await readPreview(p),stale=await readPreview(second.page);
  assert.equal(ahead.value.revision,stale.value.revision);
  const winner=await save(p,ahead);
  await save(second.page,stale,409);
  await second.page.locator('#fin-impact-status').getByText(/revision conflict/i).waitFor();
  await second.page.reload();
  await summary(second.page).getByText(/210 h · 42000.00 CNY/).waitFor();
  assert.equal((await api()).revision,winner.revision);
  results.engineering.concurrent={status:409,winningHours:ahead.schedule.quantity,revision:winner.revision};
  await second.ctx.close();

  const quality=await context(fixture,'test-validation',password,390),q=quality.page;
  const overview=fixture.base+'/projects/'+project+'/finance/validation?version='+version;
  await q.goto(overview);
  assert.equal((await quality.ctx.request.post(fixture.base+'/api/'+v+'/preview',{data:{...ahead.request,
    requestKey:randomUUID(),revision:winner.revision}})).status(),403);
  await q.getByRole('link',{name:'New independent PV fixture',exact:true}).click();
  await setupTerms(q,'Independent PV fixture',false);
  await ratios(q,'1','10000',[['year-0','100','year-2']]);
  const full=await readPreview(q);
  assert.deepEqual(allocation(full.schedule),[['year-0','1','10000.00','year-2']]);
  assert.deepEqual(delta(full,'development_gross'),['10000.00','0.00','0.00']);
  assert.deepEqual(delta(full,'development_cash'),['0.00','0.00','-10000.00']);
  assert.equal(await q.evaluate(()=>document.documentElement.scrollWidth),390);
  const paymentBounds=await field(q,'payment:year-0').boundingBox();
  assert(paymentBounds&&paymentBounds.x>=0&&paymentBounds.x+paymentBounds.width<=390);
  await screenshot(previewBox(q),'02-fixture-preview-mobile');
  await save(q,full);
  const pvUrl=q.url();
  await editPeriod(q,'Year 0');
  await field(q,'intent').selectOption('payment');
  await field(q,'payment').selectOption('year-1');
  const moved=await readPreview(q);
  assert.deepEqual(delta(moved,'development_gross'),['0.00','0.00','0.00']);
  assert.deepEqual(delta(moved,'reported_profit'),['0.00','0.00','0.00']);
  assert.deepEqual(delta(moved,'development_cash'),['0.00','-10000.00','10000.00']);
  await save(q,moved);
  const movedSnapshot=(await api()).snapshot;
  assert.equal(movedSnapshot.inputs.filter(row=>row.metricKey==='p10.actual').length,0);
  assert.deepEqual(movedSnapshot.events,seed.events);

  const two=[['year-0','30'],['year-1','70']],three=[['year-0','25'],['year-1','35'],['year-2','40']];
  const allocations=[];
  for(const [index,rows] of [two,three].entries()){
    await editPlan(q);
    await ratios(q,'1','10000',rows);
    const preview=await readPreview(q);
    assert.equal(preview.schedule.quantity,'1');
    assert.deepEqual(preview.schedule.byPeriod.map(row=>row.amount),index?['2500.00','3500.00','4000.00']:['3000.00','7000.00']);
    assert.equal(preview.schedule.byPeriod.map(row=>Number(row.quantity)).reduce((a,b)=>a+b),1);
    allocations.push(allocation(preview.schedule));
    await save(q,preview);
  }
  await editPlan(q);
  await field(q,'mode').selectOption('pending');
  const pending=await readPreview(q);
  assert.equal(pending.schedule.pendingAmount,'10000.00');
  assert.equal(pending.schedule.occurrenceIncomplete,true);
  assert.deepEqual(pending.schedule.byPeriod,[]);
  await save(q,pending);
  await q.reload();
  await summary(q).locator('[data-commitment-incomplete]').waitFor();
  await screenshot(summary(q),'03-fixture-unscheduled-mobile');
  const incomplete=await api(v+'/calculation');
  assert.deepEqual(incomplete.calculation.periodic.map(row=>row.development_gross.status),Array(3).fill('pending_finance'));
  assert.deepEqual(incomplete.calculation.periodic.map(row=>row.development_cash.status),Array(3).fill('pending_finance'));
  const state=await api();
  const attempted=await fixture.call(v+'/freeze',{requestKey:randomUUID(),reason:'Verify complete scheduling required on approval',
    revision:state.revision,stateRevision:state.stateRevision},fixture.cookie);
  assert.equal(attempted.status,400);
  assert.match(JSON.stringify(attempted.data),/Complete the occurrence and payment schedule/);
  await editPlan(q);
  await ratios(q,'1','10000',[['year-0','100','year-2']]);
  await save(q,await readPreview(q));
  assert.equal(new URL(q.url()).pathname,new URL(pvUrl).pathname);
  results.fixture={single:allocation(full.schedule),movingPayment:{expense:delta(moved,'development_gross'),cash:delta(moved,'development_cash')},
    thirtySeventy:allocations[0],threePeriods:allocations[1],pending:{amount:pending.schedule.pendingAmount,
      status:incomplete.calculation.periodic[0].development_gross.status,approval:attempted.status}};

  await q.goto(overview);
  await q.getByRole('link',{name:'Independent PV fixture',exact:true}).waitFor();
  assert.equal(await q.getByRole('link',{name:'Independent PV fixture',exact:true}).count(),1);
  await q.getByRole('link',{name:'New independent PV fixture',exact:true}).click();
  await setupTerms(q,'Fixture with period-only quote',false);
  await field(q,'mode').selectOption('direct');
  await field(q,'total-quantity').fill('');
  await field(q,'amount:year-1').fill('3000');
  await field(q,'amount:year-2').fill('7000');
  await field(q,'payment:year-1').selectOption('year-1');
  await field(q,'payment:year-2').selectOption('year-2');
  const direct=await readPreview(q);
  assert.equal(direct.value.fields[0].afterLabel,'10000.00');
  assert.deepEqual(allocation(direct.schedule),[['year-1','0','3000.00','year-1'],['year-2','1','7000.00','year-2']]);
  await save(q,direct);
  await q.reload();
  await summary(q).getByText(/1 fixture unit · 10000.00 CNY/).waitFor();
  results.fixture.direct=allocation(direct.schedule);

  const ready=await api();
  const frozen=await fixture.call(v+'/freeze',{requestKey:randomUUID(),reason:'Approve completed test forecast',
    revision:ready.revision,stateRevision:ready.stateRevision},fixture.cookie);
  assert.equal(frozen.status,200,JSON.stringify(frozen.data));
  const readonly=await context(fixture,'test-reader',password);
  await readonly.page.goto(pvUrl);
  await summary(readonly.page).waitFor();
  assert.equal(await readonly.page.locator('#fin-development-edit-commitment').count(),0);
  assert.equal((await readonly.ctx.request.post(fixture.base+'/api/'+v+'/preview',{data:{...direct.request,requestKey:randomUUID(),
    revision:frozen.data.revision}})).status(),403);
  results.approval={frozenRevision:frozen.data.revision,readOnly:403,wrongModule:403};
  await readonly.ctx.close();

  const descriptor=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
  const admin=JSON.parse(await readFile(descriptor.credentials,'utf8'));
  const oldData=join(scratch,'reviewed');
  await mkdir(oldData);
  const original=new DatabaseSync(join(descriptor.directory,'project-station.sqlite'),{readOnly:true});
  const oldRows=()=>original.prepare('SELECT stable_key,conversion_json,coefficient,scale FROM finance_inputs WHERE project_id=? AND version_id=? ORDER BY stable_key')
    .all(descriptor.project,descriptor.original);
  try{
    const originalInputs=oldRows();
    original.prepare('VACUUM INTO ?').run(join(oldData,'project-station.sqlite'));
    legacy=await httpFixture({directory:oldData,password:admin.password,env});
    const oldRoot='projects/'+descriptor.project+'/finance',oldVersion=oldRoot+'/versions/'+descriptor.original;
    const before=await legacy.call(oldVersion+'/calculation',undefined,legacy.cookie);
    assert.equal(before.status,200);
    assert.equal(before.data.revision,127);
    const {ctx,page}=await context(legacy,admin.id,admin.password);
    const origin=legacy.base+'/'+oldRoot;
    await page.goto(origin+'/engineering?version='+descriptor.original+'&product=outboard&engineeringPackage=pm-2');
    const pm=page.getByRole('region',{name:'Work package period records'});
    await pm.waitFor();
    const hours=await pm.locator('tbody tr td:nth-child(2)').allTextContents();
    assert.deepEqual(hours,['100','100']);
    const legacyKey='p10:7b2edd2c97c6828effc7183b';
    await page.goto(origin+'/validation/'+legacyKey+'?version='+descriptor.original+'&product=outboard');
    await page.getByRole('link',{name:'View full historical quote',exact:true}).click();
    await summary(page).getByText(/10000.00 CNY/).waitFor();
    const amounts=await summary(page).locator('tbody tr td:nth-child(2)').allTextContents();
    assert.deepEqual(amounts,['5000.00 CNY','5000.00 CNY']);
    assert.equal(await page.locator('#fin-development-edit-commitment').count(),0);
    await screenshot(summary(page),'04-review-case-fixture');
    const after=await legacy.call(oldVersion+'/calculation',undefined,legacy.cookie);
    assert.equal(after.status,200);
    assert.equal(after.data.snapshotSha256,before.data.snapshotSha256);
    assert.equal(after.data.calculationSha256,before.data.calculationSha256);
    assert.deepEqual(oldRows(),originalInputs);
    results.legacy={revision:after.data.revision,hours,fixtureAmounts:amounts,snapshotSha256:after.data.snapshotSha256,
      calculationSha256:after.data.calculationSha256,originalUnchanged:true};
    await ctx.close();
  }finally{original.close();}
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'results.json'),JSON.stringify({browser:browser.version(),node:process.version,...results},null,2)+'\n');
  console.log('Development commitments verified:',evidence);
}finally{
  await browser?.close();
  await legacy?.stop();
  await fixture?.stop();
  await rm(scratch,{recursive:true,force:true,maxRetries:3,retryDelay:250});
}
