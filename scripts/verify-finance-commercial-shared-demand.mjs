import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {httpFixture} from '../tests/http-fixture.ts';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';

const password=randomUUID();
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const evidence=resolve(process.env.FINANCE_SHARED_DEMAND_EVIDENCE??'.deploy/finance-entry-v2-stage2');
await mkdir(evidence,{recursive:true});
const data=await mkdtemp(join(evidence,'data-'));
const fixture=await httpFixture({directory:data,password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
let browser;
try {
  const create=async title=>{
    const res=await fixture.call('projects',{title},fixture.cookie);
    assert.equal(res.status,200);
    return res.data.id;
  };
  const id=await create('Commercial first entry V2'),other=await create('Other commercial project V2');
  const base='projects/'+id+'/finance';
  const store=openStore(fixture.directory);
  try{
    const admin=store.get('users','admin'),actor={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:randomUUID()};
    const member=accountService(store).create(admin,{id:'commercial-user',role:'editor',password},actor);
    policy(store).setMember(admin,id,member.id,'finance-commercial',actor);
  }finally{store.db.close();}
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
  const failures=[];
  const ready=async page=>{await page.locator('#module-commercial').waitFor();};
  const open=async(user,project)=>{
    const context=await browser.newContext({viewport:{width:1440,height:900}});
    assert.equal((await context.request.post(fixture.base+'/api/login',{data:{id:user,password}})).status(),200);
    const page=await context.newPage();page.setDefaultTimeout(9000);
    page.on('pageerror',error=>failures.push(error.message));
    await page.goto(fixture.base+'/');
    await page.locator('a[href="/projects/'+project+'/finance"]').click();await ready(page);
    await page.locator('#module-commercial').click();await page.locator('#module-commercial[aria-current=page]').waitFor();
    return page;
  };
  const page=await open('admin',id),buyer=await open('commercial-user',id);
  const btn=(p,name)=>p.getByRole('button',{name,exact:true});
  const dlg=p=>p.getByRole('dialog');
  const api=async(tail='')=>{
    const res=await fixture.call(base+tail,undefined,fixture.cookie);assert.equal(res.status,200);return res.data;
  };
  await btn(buyer,'Edit project finance').click();
  assert.match(await dlg(buyer).innerText(),/Ask a finance version editor/);
  await btn(dlg(buyer),'Close').click();
  await btn(page,'Edit project finance').click();await btn(dlg(page),'Create draft and edit').click();
  await btn(page,'Exit editing').waitFor();
  const initial=await api(),version=initial.sharedDraft.version.id,root='/versions/'+version;
  const state=()=>api(root);
  const shot=(p,key)=>p.screenshot({path:join(evidence,key+'.png'),animations:'disabled'});
  const saveGrid=async(p,expected)=>{
    await btn(p,'Save draft').click();
    await p.getByText(new RegExp('Saved · Revision '+expected+'(?: ·|$)')).waitFor();
    await p.reload();await btn(p,'Exit editing').waitFor();
    assert.equal((await state()).revision,expected);
  };
  const addYear=async(p,year,first=false)=>{
    await btn(p,first?'+ Add starting year':'+ Add '+year).click();
    if(first)await dlg(p).locator('[name=year]').fill(String(year));
    await btn(dlg(p),'Add to draft').click();
    await dlg(p).waitFor({state:'hidden'});
  };
  await addYear(page,2026,true);
  await saveGrid(page,1);

  const year='operating-2026',nextYear='operating-2027';
  const openSetup=async p=>{
    const add=btn(p,'Add market forecast');
    if(await add.getAttribute('aria-expanded')!=='true')await add.click();
    await p.locator('[data-grid-year]').waitFor();
  };
  const catalog=async(p,product,market='')=>{
    await openSetup(p);await btn(p,'Add product or market').click();
    await dlg(p).getByLabel('New product name').fill(product);
    if(market)await dlg(p).getByLabel('New market name').fill(market);
    await btn(dlg(p),'Add to draft').click();await dlg(p).waitFor({state:'hidden'});
    assert.equal(await p.locator('[data-grid-year]').inputValue(),year);
  };
  const start=async p=>{await btn(p,'Enter from blank').click();await dlg(p).waitFor();};
  const apply=async p=>{await btn(dlg(p),'Apply to table').click();await dlg(p).waitFor({state:'hidden'});};
  const sharedForm=async(p,units,createNew)=>{
    const dialog=dlg(p);
    await dialog.locator('[name=basis]').selectOption('shared');
    if(createNew){
      await dialog.locator('[name=vehicle]').fill('Program 01');
      await dialog.locator('[name=sharedVehicles]').fill('585');
      await dialog.locator('[name=demandReference]').fill('Customer forecast release 01');
    }else await dialog.locator('[name=demand]').selectOption({label:'Program 01 · Customer forecast release 01'});
    await dialog.locator('[name=configuration]').fill('100');
    await dialog.locator('[name=units_per_vehicle]').fill(String(units));
    await dialog.locator('[name=reference]').fill('Approved sales quotation');
    await apply(p);
  };
  const gridCell=(p,product,market,period,field)=>p.locator('[data-grid-output='+JSON.stringify(JSON.stringify([{product,market,period},field]))+']');
  const expand=async(p,product)=>{
    const toggle=p.locator('[data-grid-toggle="'+product+'"]');
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  };
  const setPrice=async(p,product,market,amount)=>{
    await gridCell(p,product,market,year,'unitPrice').getByRole('button').first().click();
    await dlg(p).locator('[name=sales_price]').fill(String(amount));
    await apply(p);
  };

  await catalog(page,'Product A','Domestic');
  const a=await page.locator('[data-grid-product]').inputValue(),market=await page.locator('[data-grid-market]').inputValue();
  await shot(page,'01-catalog-at-original-year');
  await start(page);await sharedForm(page,2,true);await setPrice(page,a,market,10);
  const firstWrite=page.waitForRequest(request=>request.method()==='PUT'&&request.url().endsWith('/api/'+base+root));
  await saveGrid(page,2);
  const firstRequest=await firstWrite;
  const replay=await page.request.put(firstRequest.url(),{data:firstRequest.postDataJSON()});
  assert.equal(replay.status(),200);
  assert.equal((await replay.json()).revision,2);
  const initialSnapshot=(await state()).snapshot;
  assert.deepEqual(initialSnapshot.products.map(item=>item.key),[a]);
  assert.deepEqual(initialSnapshot.markets.map(item=>item.key),[market]);
  assert.equal(initialSnapshot.inputs.filter(item=>item.metricKey==='commercial.vehicle_demand').length,1);
  assert.equal(initialSnapshot.inputs.filter(item=>item.metricKey==='p08.vehicles').length,0);
  assert.equal(await gridCell(page,a,market,year,'volume').getAttribute('data-grid-value'),'1170');
  await shot(page,'02-first-forecast-after-refresh');

  await page.locator('#module-bom').click();
  await btn(page,'Add BOM line').click();
  const bom=page.locator('#fin-bom-new-form');
  for(const [name,value] of Object.entries({partNumber:'TEST-PART',partName:'Test component',reference:'Supplier quote 01',
    quantity:'2',price:'3',adjustment:'0'}))await bom.locator('[name='+name+']').fill(value);
  await btn(bom,'Stage BOM line').click();
  await btn(page,'Preview Change').click();
  await page.getByRole('heading',{name:'Review BOM changes'}).waitFor();
  await btn(page,'Save Draft').click();
  await page.getByText(/Saved · Revision 3/).waitFor();
  await page.reload();await page.locator('[data-bom-line]').first().waitFor();
  assert.equal((await state()).snapshot.inputs.filter(item=>item.metricKey==='p08.part_quantity').length,1);
  await page.locator('[data-bom-line]').first().scrollIntoViewIfNeeded();
  await shot(page,'03-first-bom-after-refresh');
  await page.locator('#module-commercial').click();await page.locator('#module-commercial[aria-current=page]').waitFor();

  await openSetup(page);await btn(page,'Add product or market').click();
  await dlg(page).getByLabel('New product name').fill('  PRODUCT  A  ');
  await btn(dlg(page),'Add to draft').click();
  await dlg(page).getByRole('alert').getByText(/already exists/).waitFor();
  await btn(dlg(page),'Cancel').click();
  await catalog(page,'Product B');
  const b=await page.locator('[data-grid-product]').inputValue();
  await start(page);await sharedForm(page,1,false);await setPrice(page,b,market,20);
  await saveGrid(page,4);

  await catalog(page,'Product C');
  const c=await page.locator('[data-grid-product]').inputValue();
  await start(page);
  await dlg(page).locator('[name=basis]').selectOption('entered');
  await dlg(page).locator('[name=planned_volume]').fill('400');
  await dlg(page).locator('[name=reference]').fill('Independent order 400');
  await apply(page);await setPrice(page,c,market,30);await saveGrid(page,5);

  const change=async (changes,from=year,to=from)=>{
    const revision=(await state()).revision;
    const body={revision,requestKey:randomUUID(),reason:'Independent setup for verified downstream finance baseline',
      effectivePeriod:{from,to},changeSet:changes};
    const preview=await fixture.call(base+root+'/preview?view=panel',body,fixture.cookie);
    assert.equal(preview.status,200,JSON.stringify(preview.data));
    assert.equal(preview.data.saveBlocked,false,JSON.stringify(preview.data.errors.filter(item=>item.phase==='candidate').slice(-5)));
    const request={...body,requestKey:randomUUID(),candidateSha256:preview.data.candidateSha256,
      previewCalculationVersion:preview.data.calculationVersion};
    const saved=await fixture.call(base+root,request,fixture.cookie,'PUT');
    assert.equal(saved.status,200,JSON.stringify(saved.data));
    const replay=await fixture.call(base+root,request,fixture.cookie,'PUT');
    assert.equal(replay.data.changeSetId,saved.data.changeSetId);
    return saved.data.revision;
  };
  const evidenceRef={reviewer:'ME review',reference:'Station timing study'};
  const operation=record=>({collection:'operations',productKey:a,record:{...evidenceRef,...record}});
  await change([operation({type:'rate',rate:'120'})]);
  await change([operation({type:'design',revision:'Baseline',lines:[{line:'line-a',shifts:'1',hours:'8',days:'250',allocation:'1',oee:'0.8'}],
    stations:[{line:'line-a',station:'S10',operation:'Assembly',people:'1',ct:'30',output:'1',repeats:'1',efficiency:'1'}]}),
    operation({type:'selection',sourceKey:'new-design',mode:'design'})]);
  const operationalRevision=await change([{collection:'business',recordType:'factory',productKey:a,marketKey:null,
    currency:'CNY',reference:'Plant variable overhead rate',values:{variable:{coefficient:'2',scale:0}}}]);
  const read=async()=>{
    const {calculation}=await api(root+'/calculation');
    const bom=await api('/workspace?version='+version+'&module=bom');
    const ops=await api('/workspace?version='+version+'&module=operations&period='+year);
    const rows=calculation.products,ix=calculation.periods.indexOf(year);
    const products=Object.fromEntries([[a,'A'],[b,'B'],[c,'C']].map(([key,letter])=>[letter,Object.fromEntries(
      ['volume','material','labor','revenue','factory_variable'].map(metric=>{
        const x=rows[key].periodic[ix][metric];return [metric,x?{value:x.displayValue,status:x.status}:null];
      }))]));
    const line=bom.bom.lines.find(item=>item.part==='TEST-PART');
    const manufacturing=ops.operations.find(item=>item.productKey===a);
    return {products,partUse:line.usage[0],manufacturing:{demand:manufacturing.demand,
      personHours:manufacturing.records[0].personHours,capacity:manufacturing.records[0].lines[0].capacity,
      takt:manufacturing.records[0].lines[0].takt,labor:manufacturing.laborTotal}};
  };
  const before=await read();
  assert.equal(before.products.A.revenue.value,'11700.00');
  assert.equal(before.products.B.revenue.value,'11700.00');
  assert.equal(before.products.C.revenue.value,'12000.00');
  assert.equal(before.partUse.demand,'2340');
  assert.equal(before.manufacturing.demand,'1170');
  assert.equal(before.products.A.labor.value,'1170.00');
  assert.equal(before.products.A.factory_variable.value,'2340.00');
  assert.equal(before.products.B.labor.status,'missing_input');
  assert.equal(before.products.B.material.status,'missing_input');

  await buyer.reload();await btn(buyer,'Edit project finance').click();await btn(buyer,'Exit editing').waitFor();
  assert.equal(await btn(buyer,'+ Add 2027').count(),0);
  await openSetup(buyer);assert.equal(await btn(buyer,'Add product or market').count(),0);
  await btn(buyer,'Close').click();
  const buyerLogin=await fixture.call('login',{id:'commercial-user',password});
  const scope={collection:'commercialScope',dimension:'products',key:'forbidden-product',label:'Forbidden product'};
  const command=(rev,changeSet)=>({revision:rev,requestKey:randomUUID(),reason:'Verify editable and isolated forecast scope',
    effectivePeriod:{from:year,to:year},changeSet});
  const forbidden=await fixture.call(base+root+'/preview?view=panel',command((await state()).revision,[scope]),buyerLogin.cookie);
  assert.equal(forbidden.status,403);

  await expand(buyer,a);
  await gridCell(buyer,a,market,year,'volume').getByRole('button',{name:/Vehicle demand/}).click();
  assert.equal(await dlg(buyer).locator('[name=sharedVehicles]').inputValue(),'585');
  await dlg(buyer).locator('[name=sharedVehicles]').fill('586');
  await apply(buyer);
  await buyer.locator('[data-grid-messages]').getByText(/Product A 1,170 → 1,172 pcs, Product B 585 → 586 pcs|Product B 585 → 586 pcs, Product A 1,170 → 1,172 pcs/).waitFor();
  await shot(buyer,'04-shared-demand-preview');
  await saveGrid(buyer,operationalRevision+1);
  const after=await read();
  assert.equal(after.products.A.volume.value,'1172');
  assert.equal(after.products.B.volume.value,'586');
  assert.deepEqual(before.products.C,after.products.C);
  assert.equal(after.partUse.demand,'2344');
  assert.equal(after.manufacturing.demand,'1172');
  assert.equal(after.products.A.labor.value,'1172.00');
  assert.equal(after.products.A.revenue.value,'11720.00');
  assert.equal(after.products.B.revenue.value,'11720.00');
  assert.equal(after.products.A.factory_variable.value,'2344.00');
  const demandRecords=(await state()).snapshot.inputs.filter(item=>item.metricKey==='commercial.vehicle_demand');
  assert.equal(demandRecords.length,1);
  assert.equal(demandRecords[0].value.coefficient,'586');

  await expand(buyer,a);
  await gridCell(buyer,a,market,year,'volume').getByRole('button',{name:/Units per vehicle/}).click();
  await dlg(buyer).locator('[name=units_per_vehicle]').fill('3');
  await apply(buyer);await saveGrid(buyer,operationalRevision+2);
  const fitment=await read();
  assert.equal(fitment.products.A.volume.value,'1758');
  assert.equal(fitment.partUse.demand,'3516');
  assert.deepEqual(after.products.B,fitment.products.B);
  assert.deepEqual(after.products.C,fitment.products.C);

  // A demand from a different project cannot be linked either by path or by its stable key.
  const otherBase='projects/'+other+'/finance';
  const otherPage=await open('admin',other);
  await btn(otherPage,'Edit project finance').click();await btn(dlg(otherPage),'Create draft and edit').click();
  await addYear(otherPage,2026,true);
  await btn(otherPage,'Save draft').click();await otherPage.getByText(/Saved · Revision 1/).waitFor();
  const otherState=(await fixture.call(otherBase,undefined,fixture.cookie)).data.sharedDraft.version;
  const foreign=await fixture.call(otherBase+'/versions/'+otherState.id+'/preview?view=panel',
    command(1,[{collection:'commercialDemand',key:demandRecords[0].key,marketKey:market,periodKey:year,vehicle:'Program 01',
      reference:'Fixture cross-project check',value:{coefficient:'999',scale:0}}]),fixture.cookie);
  assert.equal(foreign.status,400);
  assert.match(foreign.data.error,/market from this version/);
  const denied=await fixture.call(otherBase+'/versions/'+version,undefined,buyerLogin.cookie);
  assert.equal(denied.status,404);
  const duplicate=await fixture.call(base+root+'/preview?view=panel',command(operationalRevision+2,[{...scope,key:'duplicate-a',label:'Ｐｒｏｄｕｃｔ A'}]),fixture.cookie);
  assert.equal(duplicate.status,400);assert.match(duplicate.data.error,/already exists/);

  await page.reload();await btn(page,'Exit editing').waitFor();
  await addYear(page,2027);await saveGrid(page,operationalRevision+3);
  const wrongPeriod=await fixture.call(base+root+'/preview?view=panel',{
    ...command(operationalRevision+3,[{collection:'commercial',action:'add',productKey:a,marketKey:market,periodKey:nextYear,
      currency:'CNY',reference:'New year source required',forecastInput:true,sharedDemandKey:demandRecords[0].key,
      values:{configuration:{coefficient:'1',scale:0},units_per_vehicle:{coefficient:'2',scale:0}}}]),
    effectivePeriod:{from:nextYear,to:nextYear}},fixture.cookie);
  assert.equal(wrongPeriod.status,400);assert.match(wrongPeriod.data.error,/must belong to this market and year/);
  const plannedPayment={collection:'development',action:'new',module:'engineering',costRef:'POST-2027',currency:'CNY',
    record:{title:'Post-production payment',group:'Engineering',category:'labor',role:'PM',
      quantity:'5',components:{rate:'100'},period:year,paymentPeriod:nextYear,reference:'Service commitment 01',
      allocationBasis:'One benefiting product',allocations:[{productKey:a,share:'1'}],coverage:[],recovery:{method:'none'}}};
  assert.equal(await change([plannedPayment],year,nextYear),operationalRevision+4);
  await page.reload();await btn(page,'Exit editing').waitFor();
  await btn(page,'Delete 2027').click();await btn(dlg(page),'Confirm delete 2027').click();
  const finalRevision=operationalRevision+5;
  await saveGrid(page,finalRevision);
  const {calculation}=await api(root+'/calculation');
  const idx=calculation.periods.indexOf(nextYear);
  assert(idx>=0);
  const settlement=calculation.products[a].periodic[idx];
  assert.equal(settlement.volume.displayValue,'0');
  assert.equal(settlement.development_cash.displayValue,'-500.00');
  const retained=(await state()).snapshot.periods.find(item=>item.key===nextYear);
  assert.equal(retained.metadata.salesForecastClosed,true);
  assert.equal(await btn(page,'Delete 2027').count(),0);
  await page.locator('#module-returns').click();
  await page.locator('#fin-filter-period option[value="'+nextYear+'"]').waitFor({state:'attached'});
  await page.locator('#fin-filter-period').selectOption(nextYear);
  await page.waitForURL('**period='+nextYear+'**');
  await shot(page,'05-financial-period-retained');
  await buyer.setViewportSize({width:390,height:844});
  await expand(buyer,a);
  await gridCell(buyer,a,market,year,'volume').getByRole('button',{name:/Vehicle demand/}).click();
  await dlg(buyer).locator('[name=sharedVehicles]').waitFor();
  assert.equal(await buyer.evaluate(()=>document.documentElement.scrollWidth),390);
  const box=await dlg(buyer).boundingBox();
  assert(box.x>=0&&box.x+box.width<=390);
  await shot(buyer,'06-shared-demand-at-390');
  await btn(dlg(buyer),'Cancel').click();
  const integrated=process.argv.includes('--stage5')?await (await import('../docs/validation/project-finance/CASE-001/v2-stage5/new-project.mjs')).default({
    fixture,page,base,root,version,product:a,products:[a,b,c],period:year,payment:nextYear,api,state,change,shot,fitment
  }):null;
  assert.deepEqual(failures,[]);
  await writeFile(join(evidence,'results.json'),JSON.stringify({browser:browser.version(),before,after,fitment,
    settlement:{year:retained.label,closed:retained.metadata.salesForecastClosed,volume:settlement.volume.displayValue,
      engineeringCash:settlement.development_cash.displayValue},finalRevision,permissions:{scopeWrite:forbidden.status,foreignWrite:foreign.status,foreignRead:denied.status},
    duplicateScope:duplicate.status,wrongPeriod:wrongPeriod.status,...(integrated?{integrated}:{})},null,2)+'\n');
  console.log('Stage 2 browser passed: first forecast and BOM, shared vs direct, finance dependencies, isolation and closing period.');
}finally{
  await browser?.close();
  await fixture.stop();
  assert.equal(resolve(data,'..'),evidence);
  assert.match(data.split(/[\\/]/).at(-1),/^data-[A-Za-z0-9]{6}$/);
  await rm(data,{recursive:true,force:true,maxRetries:3,retryDelay:200});
}
