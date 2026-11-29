import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {httpFixture} from '../tests/http-fixture.ts';
import {commercialGridScenario,fixedValue} from '../tests/fixtures/finance-p08.ts';
import {cashScenario} from '../tests/fixtures/finance-p06.ts';
import {engineeringCost,packageCost,prototypeCost} from '../tests/fixtures/finance-p10.ts';
import {capitalChange,t5Asset} from '../tests/fixtures/finance-p11.ts';
import {budgetCommand,money,t6Allocation,t6Policy,t6Scope} from '../tests/fixtures/finance-p12.ts';
import {addBusinessRecord} from '../lib/finance-business.ts';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const evidence=process.env.FINANCE_CASE_EVIDENCE??'.deploy/finance-case-stage-d';
const password='Synthetic-Case-D-Only';
const fixture=await httpFixture({password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
const command=reason=>({requestKey:crypto.randomUUID(),reason});
const range={from:'year-0',to:'year-3'};
let browser;

try{
  await mkdir(evidence,{recursive:true});
  const request=async(path,body,method,status=200,cookie=fixture.cookie)=>{
    const response=await fixture.call(path,body,cookie,method);
    assert.equal(response.status,status,path+' '+JSON.stringify(response.data));
    return response.data;
  };
  const project=(await request('projects',{title:'Module comparison acceptance'})).id;
  const path='projects/'+project+'/finance',home='/'+path,base=fixture.base+home;
  const create=(snapshot,name)=>request(path+'/versions',{
    ...command('Create isolated forecast'),snapshot:{...snapshot,name}
  },'POST',201);
  const makeDraft=()=>request(path+'/shared-draft',command('Open isolated draft'),'POST',201);
  const version=id=>path+'/versions/'+id;
  const saved=id=>request(version(id));
  const workspace=(args,cookie)=>request(path+'/workspace?'+new URLSearchParams({shape:'screen',...args}),undefined,undefined,200,cookie);
  const setSnapshot=async(id,update)=>{
    const entry=await saved(id);
    update(entry.snapshot);
    return request(version(id),{...command('Record imported comparison data'),revision:entry.revision,snapshot:entry.snapshot},'PUT');
  };
  const write=async(id,changeSet,effectivePeriod=range)=>{
    const body={...command('Review comparison data'),revision:(await saved(id)).revision,effectivePeriod,changeSet:[changeSet]};
    const preview=await request(version(id)+'/preview',body);
    assert.equal(preview.saveBlocked,false,JSON.stringify({fields:preview.fields,issues:preview.candidate.issues.slice(0,8)}));
    const result=await request(version(id),{...body,...command('Save comparison data'),candidateSha256:preview.candidateSha256,
      previewCalculationVersion:preview.calculationVersion},'PUT');
    assert.equal(result.revision,body.revision+1);
    return preview.fields[0].key;
  };
  const freeze=async(id)=>{
    const {revision,stateRevision}=await saved(id);
    return request(version(id)+'/freeze',{...command('Approve isolated case'),revision,stateRevision});
  };
  const start=commercialGridScenario();
  addBusinessRecord(start,{collection:'business',recordType:'commercial',productKey:'product-a',marketKey:'na',
    reference:'North America forecast',currency:'CNY',values:{vehicles:fixedValue(2000),units_per_vehicle:fixedValue(1),
      configuration:fixedValue(1),sales_price:fixedValue(110)}},['year-1']);
  const addPart=(marketKey,partNumber,reference)=>addBusinessRecord(start,{collection:'business',recordType:'bom',productKey:'product-a',marketKey,
    partNumber,reference,currency:'CNY',values:{part_quantity:fixedValue(1),part_price:fixedValue(2),landed_adjustment:fixedValue(0)}},['year-1']);
  addPart('na','NA-CLIP','North America supplier quote');
  const obsolete=addPart('eu','OLD-CLIP','Obsolete supplier quote');
  const removed=obsolete.find(row=>row.metricKey==='p08.landed_adjustment').key;
  const original=(await create(start,'Approved original')).id;
  const find=(snapshot,metric,period='year-1',market)=>snapshot.inputs.find(row=>row.metricKey===metric&&row.periodKey===period&&(!market||row.marketKey===market));
  const input=async(metric,period,market)=>find((await saved(original)).snapshot,metric,period,market).key;
  const volume=await input('p08.vehicles','year-1','eu'),quote=await input('p08.sales_price','year-1','eu');
  const bom=start.inputs.find(row=>row.metricKey==='p08.part_price'&&row.conversion.partNumber==='T3-CLIP').key;
  const factory=await input('p08.launch'),unchanged=await input('p08.packaging');
  const period={from:'year-1',to:'year-1'};
  const design={type:'design',reviewer:'Isolated route reviewer',reference:'ME route reference',revision:'Initial route',
    lines:[{line:'line-a',shifts:'1',hours:'8',days:'250',allocation:'1',oee:'0.9'}],
    stations:[{station:'station-a',operation:'Assembly',line:'line-a',people:'2',ct:'30',output:'1',repeats:'1',efficiency:'0.9'}]};
  const operations=record=>({collection:'operations',productKey:'product-a',record});
  const rate=amount=>operations({type:'rate',rate:amount,currency:'CNY',reviewer:'Isolated route reviewer',reference:'Agreed labor rate'});
  const sourceDesign=await write(original,operations(design),period);
  const labor=await write(original,rate('60'),period);
  await write(original,operations({type:'selection',sourceKey:sourceDesign,mode:'design',reviewer:'Isolated route reviewer',reference:'Released route'}),period);
  const engineeringSeed={...engineeringCost,record:{...engineeringCost.record,period:'year-1',paymentPeriod:'year-1'}};
  const engineering=await write(original,engineeringSeed);
  const validation=await write(original,packageCost);
  const sample=prototypeCost(validation);
  const prototypes=await write(original,{...sample,record:{...sample.record,coverage:[]}});
  const deposit={...t5Asset.payments[0],share:'0.6'},balance={id:'PO-T5-BALANCE',period:'year-1',share:'0.4',reference:'Balance payment advice'};
  const assetSeed={...t5Asset,payments:[deposit,balance]};
  const asset=await write(original,capitalChange(assetSeed));
  const termsRecord={kind:'terms',productKey:'product-a',period:'year-1',receivableDays:'36',payableDays:'24',inventoryDays:'18',days:360,
    tax:'0.2',release:false,reference:'Original credit terms'};
  const terms=await write(original,capitalChange(termsRecord));
  await write(original,t6Policy);
  const costScope=await write(original,t6Scope);
  const allocation=t6Allocation(costScope);
  const budget=await write(original,allocation);
  const originalRevision=(await freeze(original)).revision;
  const originalSnapshot=(await saved(original)).snapshot;

  const evidenceCase=(await makeDraft()).id;
  const quoteLater=find(originalSnapshot,'p08.annual_reduction','year-2');
  await setSnapshot(evidenceCase,snapshot=>{
    snapshot.name='Approved evidence update';
    snapshot.sources.find(row=>row.key===quoteLater.sourceKey).externalKey='Reissued customer forecast reference';
  });
  const neutral=(await workspace({module:'compare',from:original,to:evidenceCase})).comparisonReport;
  assert.equal(neutral.data.metrics.npv.delta.displayValue,'0.00');
  assert.ok(neutral.changes.some(change=>change.after?.key===quoteLater.key&&change.scope==='evidence'&&
    change.fields.some(field=>field.before==='Customer forecast year-2'&&field.after==='Reissued customer forecast reference')));
  assert.ok(neutral.changes.every(change=>change.scope==='evidence'));
  const evidenceRevision=(await freeze(evidenceCase)).revision;

  const draft=(await makeDraft()).id;
  await setSnapshot(draft,snapshot=>{
    find(snapshot,'p08.packaging').value=fixedValue(7);
  });
  await setSnapshot(draft,snapshot=>{
    find(snapshot,'p08.packaging').value=find(originalSnapshot,'p08.packaging').value;
    find(snapshot,'p08.vehicles','year-1','eu').value=fixedValue(11000);
    find(snapshot,'p08.vehicles','year-1','na').value=fixedValue(2200);
    find(snapshot,'p08.sales_price','year-1','eu').value=fixedValue(104);
    snapshot.inputs.find(row=>row.key===bom).value=fixedValue(5);
    find(snapshot,'p08.launch').value=money(250);
    snapshot.inputs=snapshot.inputs.filter(row=>!obsolete.some(part=>row.key===part.key));
  });
  await write(draft,rate('72'),period);
  const newDesign=await write(draft,operations({...design,revision:'Improved route',stations:[{...design.stations[0],ct:'26'}]}),period);
  await write(draft,operations({type:'selection',sourceKey:newDesign,mode:'design',reviewer:'Isolated route reviewer',reference:'Released route'}),period);
  const setQuantity=(key,quantity)=>({collection:'development',action:'quantity',key,quantity});
  await write(draft,setQuantity(engineering,'6'));
  await write(draft,setQuantity(prototypes,'5'));
  await write(draft,{...packageCost,action:'edit',key:validation,record:{...packageCost.record,
    components:{rate:'5300'},paymentPeriod:'year-2'}});
  await write(draft,capitalChange({...assetSeed,gross:'12000',payments:[balance,{...deposit,period:'year-1'}]},asset));
  await write(draft,capitalChange({...termsRecord,receivableDays:'45'},terms));
  await write(draft,budgetCommand('allocation',{...allocation.record,amount:money(1200)},budget));
  const draftState=await saved(draft);
  const draftRevision=draftState.revision;
  assert.equal(draftState.approvedBaselineId,evidenceCase);
  assert.deepEqual((await saved(original)).snapshot,originalSnapshot);
  assert.ok(draftRevision>10);

  const reader=await request('users',{id:'case-d-reader',name:'Case D reader',password,role:'viewer'});
  await request('projects/'+project+'/members',{userUid:reader.id,groupId:'finance-reader'});
  const readerCookie=(await fixture.call('login',{id:'case-d-reader',password})).cookie;
  assert.ok(readerCookie);
  const foreign=(await request('projects',{title:'Separate project for boundary check'})).id;
  assert.equal((await fixture.call('projects/'+foreign+'/finance/workspace?shape=screen&module=commercial',undefined,readerCookie)).status,404);

  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
  const context=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'light'});
  const signed=await context.request.post(fixture.base+'/api/login',{data:{id:'case-d-reader',password}});
  assert.equal(signed.status(),200);
  const page=await context.newPage(),writes=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',outgoing=>{if(outgoing.url().includes('/finance/')&&outgoing.method()!=='GET')writes.push(outgoing.url());});
  page.setDefaultTimeout(10_000);
  const query={baseline:original,version:draft,product:'product-a',period:'year-1',displayCurrency:'CNY'};
  const url=(module='',extra={})=>base+(module?'/'+module:'')+'?'+new URLSearchParams({...query,...extra});
  const assertPair=(target=page,reference=original,after=draft)=>{
    const q=new URL(target.url()).searchParams;
    assert.equal(q.get('baseline'),reference);assert.equal(q.get('version'),after);
    return q;
  };
  const change=(key,target=page)=>target.locator('[data-case-record='+JSON.stringify(key)+']');
  const open=async(row)=>{
    await row.waitFor({state:'attached'});
    for(const details of [...await row.locator('xpath=ancestor::details').all(),row]){
      if(!await details.evaluate(item=>item.open))await details.locator(':scope > summary').click();
    }
  };
  const snapshot=async(name,target=page)=>target.screenshot({path:join(evidence,name+'.png'),animations:'disabled',fullPage:true});
  const checks=[
    ['commercial',{salesView:'products'},quote,'value','100','104'],
    ['bom',{bomView:'parts',market:'eu'},bom,'value','4','5'],
    ['operations',{},labor,'record.rate','60','72'],
    ['factory-costs',{},factory,'value','0','250'],
    ['engineering',{},engineering,'record.quantity','5','6'],
    ['prototypes',{},prototypes,'record.quantity','4','5'],
    ['validation',{},validation,'record.components.rate','5000','5300'],
    ['investment',{view:'items'},asset,'record.gross','10000','12000'],
    ['returns',{returnDetail:'sources'},terms,'record.receivableDays','36','45'],
    ['budget',{},budget,'amount','1000','1200']
  ];
  for(const [module,args,key,field,before,after] of checks){
    const data=await workspace({...query,...args,module},readerCookie);
    assert.equal(data.moduleComparison.before.revision,originalRevision);
    assert.equal(data.moduleComparison.after.revision,draftRevision);
    assert.ok(data.moduleComparison.changes.every(item=>[item.before,item.after].some(side=>side?.route===module)),module);
    const record=data.moduleComparison.changes.find(item=>item.after?.key===key);
    assert.equal(record.status,'modified',module);
    assert.deepEqual(record.fields.filter(item=>item.key===field).map(item=>[item.before,item.after]),[[before,after]],module);
    if(module==='investment')assert.deepEqual(record.fields.filter(item=>item.key.startsWith('record.payments')).map(item=>[item.key,item.before,item.after]),
      [['record.payments[PO-T5-DEPOSIT].period','year-0','year-1']]);
    await page.goto(url(module,args));
    await page.locator('#fin-case-pair').waitFor();
    const pair=assertPair();
    assert.equal(pair.get('product'),'product-a');assert.equal(pair.get('period'),'year-1');assert.equal(pair.get('displayCurrency'),'CNY');
    const row=change(key);
    await row.waitFor({state:'attached'});
    await open(row);
    assert.match(await row.innerText(),new RegExp(before+'[^→]*→\\s*'+after));
    assert.match(await row.innerText(),/Product A/);
    assert.equal(await row.getByRole('link',{name:/Before source/}).count(),1);
    assert.equal(await row.getByRole('link',{name:/After source/}).count(),1);
    assert.equal(await page.locator('a[href*="/finance/compare?"]').count(),0);
    const home=new URL(await page.locator('#fin-dashboard').getAttribute('href'),fixture.base);
    assert.equal(home.searchParams.get('baseline'),original);assert.equal(home.searchParams.get('version'),draft);
    assert.equal(home.searchParams.get('period'),'year-1');assert.equal(home.searchParams.get('product'),'product-a');
    await snapshot(module);
    console.log('X1 '+module+' '+field+' '+before+' → '+after);
  }

  await page.goto(url('commercial',{salesView:'products'}));
  const total=page.locator('[data-case-sales-value][title="Product A · 2027 · Volume"]');
  await total.filter({hasText:'Modified · 18,000 pcs → 19,800 pcs'}).waitFor();
  await total.click();
  await change(volume).waitFor();
  await page.locator('[data-case-sales-value][title="Product A · Europe · 2027 · Volume"]').filter({hasText:'16,000 pcs → 17,600 pcs'}).waitFor();
  await page.locator('[data-case-sales-value][title="Product A · North America · 2027 · Volume"]').filter({hasText:'2,000 pcs → 2,200 pcs'}).waitFor();
  assert.equal(await change(quoteLater.key).count(),0);
  await page.goto(url('commercial',{period:'year-2',salesView:'quotes'}));
  const sourceOnly=change(quoteLater.key);
  await open(sourceOnly);
  assert.match(await sourceOnly.innerText(),/Evidence only.*|Reissued customer forecast reference/);
  assert.equal(await sourceOnly.locator('.fin-case-fields').getByText(/Reissued customer forecast reference/).count(),1);
  await snapshot('evidence-only');
  await page.goto(url('factory-costs'));
  await page.locator('#fin-case-pair').waitFor();
  assert.equal(await change(unchanged).count(),0);
  assert.ok((await request(version(draft)+'/changes')).changes.length>10);
  await page.goto(url('operations'));
  const added=change(newDesign);
  await open(added);
  assert.equal(await added.getAttribute('data-case-status'),'added');
  assert.equal(await added.getByRole('link',{name:/Before source/}).count(),0);
  await page.goto(url('bom',{bomView:'parts',market:'eu'}));
  const removal=change(removed);
  await open(removal);
  assert.equal(await removal.getAttribute('data-case-status'),'removed');
  assert.match(await removal.innerText(),/0 CNY\/part → —/);
  assert.equal(await removal.getByRole('link',{name:/After source/}).count(),0);
  const filteredPage=page.url(),beforeSource=removal.getByRole('link',{name:/Before source/});
  const beforeLinkId=await beforeSource.getAttribute('id');
  await beforeSource.click();
  const sourcePanel=page.locator('section.fin-panel').filter({has:page.getByRole('heading',{name:'Comparison source',exact:true})});
  await sourcePanel.waitFor();
  assertPair();
  assert.match(await sourcePanel.innerText(),/Approved original/);
  assert.match(await sourcePanel.innerText(),new RegExp('Revision\\s*'+originalRevision));
  assert.match(await sourcePanel.innerText(),/Obsolete supplier quote/);
  await snapshot('removed-before-source');
  await page.locator('[data-finance-back]').click();
  await page.waitForFunction(id=>document.activeElement?.id===id,beforeLinkId);
  assert.equal(page.url(),filteredPage);
  await page.goForward();await sourcePanel.waitFor();
  await page.goBack();await beforeSource.waitFor();

  for(const [module] of checks){
    await page.locator('#module-'+module).click();
    await page.locator('#module-'+module+'[aria-current=page]').waitFor();
    const scope=assertPair();
    assert.equal(scope.get('product'),'product-a');
    assert.equal(scope.get('period'),'year-1');
    assert.equal(scope.get('displayCurrency'),'CNY');
  }

  await page.goto(url());
  await page.locator('#dashboard-product-product-a').waitFor();
  const overview=page.url();
  await page.locator('#dashboard-product-product-a').click();
  await page.locator('#fin-case-pair').waitFor();
  assert.equal(assertPair().get('period'),'year-1');
  await page.locator('[data-finance-back]').click();
  await page.waitForFunction(()=>document.activeElement?.id==='dashboard-product-product-a');
  assert.equal(page.url(),overview);
  await page.locator('#fin-case-revenue').click();
  const metricDialog=page.getByRole('dialog');
  const metricSource=metricDialog.getByRole('link',{name:'View source'}).first();
  await metricSource.click();
  await sourcePanel.waitFor();
  assertPair();
  assert.match(await sourcePanel.innerText(),/Case 3/);
  await page.locator('[data-finance-back]').click();
  await page.waitForFunction(()=>document.activeElement?.id==='fin-case-revenue');
  await page.locator('#dashboard-compare').click();
  await page.getByRole('heading',{name:'Changed version records',exact:true}).waitFor();
  const compare=assertPair();
  assert.equal(compare.get('from'),original);assert.equal(compare.get('to'),draft);
  assert.equal(compare.get('cutoff'),'year-1');assert.equal(compare.get('compareProduct'),'product-a');
  assert.equal(compare.get('displayCurrency'),'CNY');
  const compareUrl=page.url();
  const compareSource=page.locator('[id^="change-after-"]').filter({hasText:'PM Planning Hours'}).first();
  const compareSourceId=await compareSource.getAttribute('id');
  await compareSource.click();await sourcePanel.waitFor();
  assertPair();
  assert.match(await sourcePanel.innerText(),/PM Planning Hours/);
  assert.match(await sourcePanel.innerText(),new RegExp('Revision\\s*'+draftRevision));
  await page.locator('[data-finance-back]').click();
  await page.waitForFunction(id=>document.activeElement?.id===id,compareSourceId);
  assert.equal(page.url(),compareUrl);
  await snapshot('version-comparison');
  await page.locator('[data-finance-back]').click();
  await page.waitForFunction(()=>document.activeElement?.id==='dashboard-compare');
  assert.equal(page.url(),overview);
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  assert.equal((await saved(draft)).stateRevision,draftState.stateRevision);

  const editor=await browser.newContext({viewport:{width:1440,height:1000}});
  assert.equal((await editor.request.post(fixture.base+'/api/login',{data:{id:'admin',password}})).status(),200);
  const editPage=await editor.newPage();
  await editPage.goto(url('commercial',{salesView:'markets'}));
  await editPage.locator('#fin-edit').click();
  const editCell=editPage.locator('#fin-commercial-grid').getByRole('button',{name:/Europe.*2027.*Vehicle demand/});
  await editCell.click();
  const dialog=editPage.locator('.fin-commercial-cell');
  await dialog.locator('[name=vehicles]').fill('11111');
  await dialog.getByRole('button',{name:'Apply to table'}).click();
  await editPage.getByRole('status').filter({hasText:'Preview · Unsaved'}).waitFor();
  const editorUrl=editPage.url();
  const dirtyRow=change(volume,editPage);
  await open(dirtyRow);
  const [reviewTab]=await Promise.all([editor.waitForEvent('page'),dirtyRow.getByRole('link',{name:/Before source/}).click()]);
  try{
    await reviewTab.getByRole('heading',{name:'Comparison source',exact:true}).waitFor({timeout:8000});
  }catch(error){
    throw Error('Comparison tab at '+reviewTab.url()+' showed '+(await reviewTab.locator('body').innerText({timeout:2000})).slice(0,800),{cause:error});
  }
  assertPair(reviewTab);
  assert.equal(editPage.url(),editorUrl);
  assert.match(await editCell.innerText(),/11111/);
  assert.equal((await saved(draft)).revision,draftRevision);
  await reviewTab.locator('[data-finance-back]').click();
  await reviewTab.locator('#fin-case-pair').waitFor();
  assert.equal(reviewTab.url(),editorUrl);
  await reviewTab.goto(url('budget',{budgetView:'versions',baseline:original}));
  await reviewTab.locator('#fin-approve-case').click();
  const approval=reviewTab.getByRole('dialog',{name:'Approve finance Case'});
  await approval.getByLabel('Approval reason').fill('Check against parent');
  const [reviewHome]=await Promise.all([editor.waitForEvent('page'),approval.getByRole('link',{name:'Review in Overview'}).click()]);
  await reviewHome.locator('#dashboard-compare').waitFor();
  assertPair(reviewHome,evidenceCase);
  await reviewHome.locator('#dashboard-compare').click();
  await reviewHome.getByRole('heading',{name:'Changed version records',exact:true}).waitFor();
  await reviewHome.close();
  assert.equal(await approval.getByLabel('Approval reason').inputValue(),'Check against parent');
  assert.equal((await saved(draft)).revision,draftRevision);
  await editor.close();
  console.log('X2 preserved pair, revisions, filters, viewport return, focus and unsaved input');

  const mobile=await browser.newContext({viewport:{width:390,height:844},colorScheme:'dark'});
  assert.equal((await mobile.request.post(fixture.base+'/api/login',{data:{id:'case-d-reader',password}})).status(),200);
  const phone=await mobile.newPage();
  await phone.goto(url('commercial',{salesView:'markets',market:'eu'}));
  const phoneChange=change(quote,phone);
  await open(phoneChange);
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth===window.innerWidth),true);
  assert.equal(await phone.locator('.fin-annual-scroll').evaluate(table=>table.scrollWidth<=table.clientWidth+1),true);
  const phoneUrl=phone.url();
  await snapshot('commercial-mobile-dark',phone);
  await phoneChange.getByRole('link',{name:/After source/}).click();
  await phone.getByRole('heading',{name:'Comparison source',exact:true}).waitFor();
  assertPair(phone);
  await phone.locator('[data-finance-back]').click();
  await phoneChange.getByRole('link',{name:/After source/}).waitFor();
  assert.equal(phone.url(),phoneUrl);
  await mobile.close();

  const approvedRevision=(await freeze(draft)).revision;
  await page.goto(url('budget',{budgetView:'versions',baseline:evidenceCase}));
  await page.locator('#fin-dashboard').click();
  await page.locator('#dashboard-compare').click();
  await page.getByRole('heading',{name:'Changed version records',exact:true}).waitFor();
  const approvedPair=assertPair(page,evidenceCase);
  assert.equal(approvedPair.get('from'),evidenceCase);assert.equal(approvedPair.get('to'),draft);
  assert.match(await page.locator('.fin-compare-versions').innerText(),new RegExp('Revision '+evidenceRevision+'.*Revision '+approvedRevision,'s'));
  await page.goto(url('commercial',{baseline:'none',salesView:'products'}));
  await page.getByRole('heading',{name:'Volume and selling price by year',exact:true}).waitFor();
  assert.equal(await page.locator('[data-finance-case-change]').count(),0);
  assert.equal(new URL(page.url()).searchParams.get('baseline'),'none');
  await page.locator('#module-operations').click();
  await page.getByRole('heading',{name:'Manufacturing & Labor',exact:true}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('baseline'),'none');
  assert.equal(await page.locator('#fin-case-pair').count(),0);

  const incomparable=(await create(cashScenario(),'Cash-only comparison case')).id;
  await page.goto(url('',{version:incomparable,product:''}));
  await page.locator('#dashboard-compare').click();
  await page.getByRole('heading',{name:'Changed version records',exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Comparison scope',exact:true}).count(),1);
  await snapshot('incompatible-records');
  await page.goto(base+'/compare?'+new URLSearchParams({from:original,to:draft,cutoff:'year-1',compareProduct:'product-a',displayCurrency:'CNY'}));
  await page.getByRole('link',{name:'← Back to Overview',exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==='dashboard-compare');
  const mapped=assertPair();assert.equal(mapped.get('period'),'year-1');assert.equal(mapped.get('product'),'product-a');
  assert.equal(mapped.get('displayCurrency'),'CNY');
  await writeFile(join(evidence,'checks.json'),JSON.stringify({X1:checks.map(([module,,key,field,before,after])=>({module,key,field,before,after})),
    X2:{originalRevision,draftRevision,approvedRevision,evidenceRevision,comparisonWrote:0,scopeRetained:true,unsavedInputRetained:true}},null,2)+'\n');
}finally{
  await browser?.close();
  await fixture.stop();
}
