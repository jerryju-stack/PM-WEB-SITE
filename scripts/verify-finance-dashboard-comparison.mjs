import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {httpFixture} from '../tests/http-fixture.ts';
import {cashScenario,laborScenario} from '../tests/fixtures/finance-p06.ts';
import {sampleFinance} from '../tests/fixtures/finance-p04.ts';
import {syntheticCqa} from '../tests/fixtures/finance-cqa.ts';
import {testFx} from '../tests/fixtures/finance-fx.ts';
import {cqaImport} from '../lib/finance-cqa-import.ts';
import {openStore} from '../lib/database.ts';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const evidence=process.env.FINANCE_CASE_EVIDENCE??'.deploy/finance-case-stage-a';
const password='Synthetic-Case-A-Only';
const fixture=await httpFixture({password,env:{COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'}});
let browser;
const passed=[];
try{
  await mkdir(evidence,{recursive:true});
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--no-proxy-server']});
  const read=async(path,body)=>{
    const result=await fixture.call(path,body,fixture.cookie);
    assert.ok(result.status<300,JSON.stringify(result.data));
    return result.data;
  };
  const project=async(title)=>'projects/'+(await read('projects',{title})).id+'/finance';
  const create=async(base,snapshot,name)=>(await read(base+'/versions',{snapshot:{...snapshot,name},requestKey:crypto.randomUUID(),reason:'Browser acceptance fixture'})).id;
  const freeze=async(base,id)=>{
    const state=await read(base);
    await read(base+'/versions/'+id+'/freeze',{revision:0,stateRevision:state.stateRevision,requestKey:crypto.randomUUID(),reason:'Browser reference fixture'});
  };
  const overview=await project('Case comparison acceptance');
  const prior=laborScenario(),next=laborScenario();
  for(const snapshot of [prior,next]){
    snapshot.policy.currencyScales.EUR=2;
    snapshot.policy.fx=structuredClone(testFx);
  }
  next.inputs.find(input=>input.key==='unit_sales-1').value={coefficient:'24',scale:0};
  next.inputs.find(input=>input.key==='unit_material-1').value={coefficient:'950',scale:2};
  next.inputs.find(input=>input.key==='cash_adjustment-0').value={coefficient:'-2500000',scale:2};
  next.sources[0].externalKey='Qualified customer assumptions';
  const reference=await create(overview,prior,'Approved estimate');
  await freeze(overview,reference);
  const approved=await create(overview,next,'Approved revision');
  await freeze(overview,approved);
  const draft=await create(overview,next,'Working forecast');
  const management=await project('Management profit acceptance');
  const beforeMapping=structuredClone(prior),afterMapping=structuredClone(next);
  for(const snapshot of [beforeMapping,afterMapping])delete snapshot.policy.rules.operatingMapping;
  const managementReference=await create(management,beforeMapping,'Management reference');
  await freeze(management,managementReference);
  const managementDraft=await create(management,afterMapping,'Management draft');
  const cash=await project('Cash horizons acceptance');
  const cashReference=await create(cash,cashScenario([['-100','120','0']]),'Cash reference');
  await freeze(cash,cashReference);
  const cashDraft=await create(cash,cashScenario([['-130','0','180','20']]),'Cash extension');
  await freeze(cash,cashDraft);
  const comparableCash=await create(cash,cashScenario([['-130','0','180']]),'Cash equal horizon');
  await freeze(cash,comparableCash);
  const missingCash=cashScenario([['-100','0','120']]);
  missingCash.inputs.pop();
  const missing=await create(cash,missingCash,'Cash with missing data');
  const single=await project('Single approved Case acceptance');
  const singleCash=await create(single,cashScenario([['-100','120','0']]),'Only cash Case');
  await freeze(single,singleCash);
  const cqa=await project('Historical reporting acceptance');
  const historical=async(change,name)=>{
    const empty={...sampleFinance(),products:[],markets:[],lines:[],sources:[],inputs:[],events:[]};
    const target=await create(cqa,empty,name);
    const {archive,matrix}=syntheticCqa(change);
    const store=openStore(fixture.directory);
    try{
      const actor=store.get('users','admin'),service=cqaImport(store);
      const {preview,candidate,previewDigest}=service.preview(actor,cqa.split('/')[1],target,archive,matrix);
      service.confirm(actor,preview,candidate,{status:'passed',sourceSha256:preview.sourceSha256,
        candidateFileSha256:preview.candidateSha256,websiteCalculation:'not_implemented'},previewDigest,{actorId:actor.uid,actorUid:actor.uid,actorName:actor.name,requestId:'synthetic-case-dashboard'});
      return target;
    }finally{store.db.close();}
  };
  const cqaBaseline=await historical('1','Historical report');
  const cqaVersion=await historical('2','Historical alternative');

  const gitPath=process.cwd().replaceAll('\\','/');
  const originalFiles=Object.fromEntries(['finance.ts','finance-view.ts','finance.css'].map(name=>{
    const original=execFileSync('git',['-c','safe.directory='+gitPath,'show','4b26f8c:src/'+name],{encoding:'utf8'});
    return [name.replace(/\.ts$/,'.js'),name.endsWith('.ts')?stripTypeScriptTypes(original):original];
  }));
  const dashboardUrl=(base,version,baseline,scope={})=>fixture.base+'/'+base+'?'+new URLSearchParams({version,baseline,...scope});
  const current=page=>page.locator('#fin-filter-version');
  const comparison=page=>page.locator('#fin-filter-baseline');
  const dashboard=page=>page.getByRole('heading',{name:'Project Finance Dashboard',exact:true});
  const numberText=(amount,compact=false)=>{
    if(amount?.value==null)return '—';
    const value=Number(amount.value);
    if(compact&&Math.abs(value)>=1000)return new Intl.NumberFormat('en',{maximumFractionDigits:2}).format(value/1000)+'K';
    return amount.displayValue.replace(/\B(?=(\d{3})+(?!\d))(?=\d*\.)/g,',');
  };
  for(const width of [1440,390,320])for(const theme of ['light','dark']){
    const context=await browser.newContext({viewport:{width,height:width===1440?1020:820},colorScheme:theme,
      deviceScaleFactor:1,hasTouch:width!==1440});
    try{
      assert.equal((await context.request.post(fixture.base+'/api/login',{data:{id:'admin',password}})).status(),200);
      const page=await context.newPage(),errors=[],writes=[],apiRequests=[];
      page.setDefaultTimeout(12000);
      page.on('pageerror',error=>errors.push(error.message));
      page.on('request',request=>{
        if(request.url().includes('/api/'))apiRequests.push(request.url());
        if(request.url().includes('/finance/')&&request.method()!=='GET')writes.push(request.url());
      });
      const home=async()=>{
        await page.goto(fixture.base+'/');
        await page.waitForLoadState('networkidle');
        await page.evaluate(()=>document.fonts.ready.then(()=>{}));
        return page.screenshot({animations:'disabled'});
      };
      const screenshot=await home();
      await page.route(/\/finance(?:-view)?\.(?:js|css)$/,route=>{
        const name=new URL(route.request().url()).pathname.slice(1);
        return route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',body:originalFiles[name]});
      });
      const old=await home();
      assert.ok(screenshot.equals(old),'Website homepage pixels at '+width+' '+theme);
      assert.ok(!apiRequests.some(url=>url.includes('/finance/')),'Website homepage does not call project finance');
      await page.unroute(/\/finance(?:-view)?\.(?:js|css)$/);

      await page.goto(dashboardUrl(overview,draft,reference));
      await dashboard(page).waitFor();
      const toolbar=page.locator('.fin-dashboard-toolbar');
      assert.deepEqual(await toolbar.locator('select[data-filter-key]').evaluateAll(nodes=>nodes.slice(0,4).map(node=>node.dataset.filterKey)),
        ['version','baseline','period','product']);
      const a=await current(page).boundingBox(),b=await comparison(page).boundingBox();
      assert.ok(a&&b&&Math.abs(a.y-b.y)<1&&a.x+a.width<=b.x+1&&b.x+b.width<=width,'Adjacent version selectors');
      const reportButton=toolbar.getByRole('link',{name:'Full version comparison',exact:true});
      const buttonBox=await reportButton.boundingBox();
      assert.ok(buttonBox&&buttonBox.x>=0&&buttonBox.x+buttonBox.width<=width);
      if(width===1440)assert.ok(buttonBox.x>=b.x+b.width-1&&buttonBox.y<b.y+b.height);
      await toolbar.locator('#fin-more-settings > summary').click();
      assert.equal(await toolbar.locator('#fin-more-settings select[data-filter-key="displayCurrency"]').isVisible(),true);
      await toolbar.locator('#fin-more-settings > summary').click();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Dashboard overflows '+width);
      assert.equal(await page.getByRole('link',{name:'Project Overview',exact:true}).isVisible(),true);
      await page.screenshot({path:join(evidence,`dashboard-${width}-${theme}.png`),animations:'disabled',fullPage:true});
      if(width!==1440){
        await page.locator('.fin-chart canvas').tap({position:{x:85,y:40}});
        assert.match(await page.locator('.fin-case-chart-tip').innerText(),/Approved estimate[\s\S]*Working forecast/);
        await page.locator('.fin-case-periods summary').tap();
        assert.equal(await page.locator('.fin-case-chart-tip').isVisible(),false);
        await page.locator('.fin-case-periods table').waitFor({state:'visible'});
        const homeUrl=page.url();
        await reportButton.tap();
        await page.getByRole('link',{name:'← Back to Overview',exact:true}).tap();
        await page.waitForFunction(()=>document.activeElement?.id==='dashboard-compare');
        assert.equal(page.url(),homeUrl);
        assert.ok(await page.locator('.fin-case-periods table').isVisible());
      }
      assert.deepEqual(errors,[]);
      if(width!==1440||theme!=='light')continue;

      const rendered=async()=>{
        await dashboard(page).waitFor();
        const url=new URL(page.url());
        return read(url.pathname.slice(1)+'/workspace?shape=screen&'+url.searchParams);
      };
      const compareMetrics=async(period='',product='')=>{
        const model=await rendered();
        const bucket=product?model.current.products[product]:model.current;
        const delta=product?model.comparison.products[product]:model.comparison;
        const idx=model.current.periods.findIndex(item=>item.key===period);
        for(const key of ['revenue','operating_profit','npv','peak_funding_requirement']){
          const selected=key==='revenue'&&idx>=0;
          const value=selected?bucket.periodic[idx].reported_revenue:bucket.metrics[key];
          const change=selected?delta.periodic[idx].reported_revenue:delta.metrics[key];
          const label=page.locator('#fin-case-'+key);
          assert.match(await label.innerText(),new RegExp((Number(change.value)>0?'\\+':'')+numberText(change,true).replaceAll('.','\\.')));
          assert.equal(await label.locator('..').locator('.fin-summary-value .fin-value').innerText(),numberText(value,true));
        }
      };
      await compareMetrics();
      assert.match(await page.locator('#fin-case-peak_funding_requirement').innerHTML(),/fin-unfavorable/);
      const productRow=page.locator('.fin-product-contribution tbody tr').first();
      const report=await rendered();
      for(const [index,key] of ['revenue','total_cost','operating_profit'].entries()){
        const cell=productRow.locator('td').nth(index);
        assert.equal(await cell.locator('.fin-value').innerText(),numberText(report.current.products['product-a'].metrics[key],true)+' CNY');
        const expected=report.comparison.products['product-a'].metrics[key];
        assert.match(await cell.locator('.fin-case-delta').innerText(),new RegExp(numberText(expected,true)));
      }
      assert.ok(await productRow.locator('td').nth(1).locator('.fin-unfavorable').isVisible());
      assert.match(await productRow.locator('td').last().innerText(),/ pp/);
      await page.locator('#fin-filter-period').selectOption('year-1');
      await page.locator('#fin-filter-product').selectOption('product-a');
      await compareMetrics('year-1','product-a');
      assert.equal(apiRequests.filter(url=>url.includes('/sources?')).length,0);
      await page.locator('#fin-case-revenue').click();
      const dialog=page.getByRole('dialog');
      await dialog.getByText('Qualified customer assumptions',{exact:false}).first().waitFor();
      assert.equal(await dialog.getByText('Selling price per product',{exact:false}).count(),1);
      assert.match(await dialog.innerText(),/Approved estimate[\s\S]*Working forecast/);
      const sourceCalls=apiRequests.filter(url=>url.includes('/sources?')).map(url=>new URL(url));
      assert.deepEqual(new Set(sourceCalls.map(url=>url.pathname.split('/').at(-2))),new Set([reference,draft]));
      assert.deepEqual(new Set(sourceCalls.map(url=>url.searchParams.get('revision'))),new Set(['0','1']));
      await page.screenshot({path:join(evidence,'kpi-sources.png'),animations:'disabled'});
      assert.equal(await dialog.locator('a[href*="/compare?"]').count(),0);
      await dialog.getByRole('button',{name:'Close',exact:true}).click();
      const entry=toolbar.getByRole('link',{name:'Full version comparison',exact:true});
      assert.equal(await page.locator('a[href*="/finance/compare?"]').count(),1);
      const full=new URL(await entry.getAttribute('href'),fixture.base);
      assert.equal(full.searchParams.get('from'),reference);assert.equal(full.searchParams.get('to'),draft);
      assert.equal(full.searchParams.get('cutoff'),'year-1');assert.equal(full.searchParams.get('compareProduct'),'product-a');
      const overviewUrl=page.url(),periodValues=page.locator('.fin-case-periods');
      if(!await periodValues.evaluate(el=>el.open))await periodValues.locator('summary').click();
      await entry.focus();
      const overviewScroll=await page.evaluate(()=>scrollY);
      await entry.press('Enter');
      const back=page.getByRole('link',{name:'← Back to Overview',exact:true});
      await back.waitFor();
      await page.locator('#fin-compare-cutoff').selectOption('year-0');
      await page.waitForURL(url=>url.searchParams.get('cutoff')==='year-0');
      await page.reload();await back.click();
      await page.waitForFunction(()=>document.activeElement?.id==='dashboard-compare');
      assert.equal(page.url(),overviewUrl);
      assert.equal(await periodValues.evaluate(el=>el.open),true);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-overviewScroll)<=2);
      await page.goForward();await back.waitFor();
      assert.equal(await page.locator('#fin-compare-cutoff').inputValue(),'year-1');
      await page.goForward();await back.waitFor();
      assert.equal(await page.locator('#fin-compare-cutoff').inputValue(),'year-0');
      await page.goBack();await back.waitFor();await page.goBack();await entry.waitFor();
      assert.equal(page.url(),overviewUrl);
      passed.push('H2 manufacturing figures and revision-bound source details');

      await page.goto(dashboardUrl(cash,comparableCash,cashReference));
      await dashboard(page).waitFor();
      assert.equal(await page.locator('.fin-overview-metrics .fin-metric').count(),2);
      assert.equal(await page.locator('.fin-chart-legend .fin-series-reference-bars').count(),1);
      assert.equal(await page.locator('.fin-chart-legend .fin-series-bars').count(),1);
      assert.match(await page.locator('.fin-chart-legend').innerText(),/Cash reference · Cumulative cash flow/);
      assert.match(await page.locator('.fin-chart-legend').innerText(),/Cash equal horizon · Cumulative cash flow/);
      const chart=page.locator('.fin-chart canvas');
      await chart.hover({position:{x:100,y:80}});
      assert.match(await page.locator('.fin-case-chart-tip').innerText(),/Year 0[\s\S]*-100\.00 CNY[\s\S]*-130\.00 CNY[\s\S]*-30\.00 CNY/);
      const details=page.locator('.fin-case-periods');
      await details.locator('summary').focus();await page.keyboard.press('Enter');
      await details.locator('table').waitFor();
      const cashReport=await read(cash+'/workspace?shape=screen&version='+comparableCash+'&baseline='+cashReference);
      for(const [i,period] of cashReport.current.periods.entries())for(const [j,measure] of ['cash_flow','cumulative_cash'].entries()){
        const row=details.locator('tbody tr').nth(i*2+j);
        if(!j)assert.match(await row.innerText(),new RegExp(period.label));
        const expected=[cashReport.baseline.periodic[i][measure],cashReport.current.periodic[i][measure],cashReport.comparison.periodic[i][measure]];
        assert.deepEqual(await row.locator('td .fin-value').allTextContents(),expected.map((amount,side)=>
          (side===2&&Number(amount.value)>0?'+':'')+amount.displayValue+' CNY'));
      }
      const recovery=await page.locator('.fin-case-recovery').allTextContents();
      assert.match(recovery[0],/First recovery: Year 1/);assert.match(recovery[1],/First recovery: Year 2/);
      await current(page).selectOption(cashDraft);
      await page.getByText('The selected versions use different reporting scopes',{exact:false}).waitFor();
      await details.locator('summary').click();
      const added=details.getByRole('row').filter({hasText:'Added'});await added.waitFor();
      assert.deepEqual(await added.locator('td').allTextContents(),['—','20.00 CNY','—']);
      await page.screenshot({path:join(evidence,'extended-cash-horizon.png'),animations:'disabled',fullPage:true});
      await current(page).selectOption(missing);
      await page.getByText('Cash with missing data · First recovery',{exact:false}).waitFor();
      assert.match(await page.locator('#fin-case-npv').innerText(),/Unavailable/);
      await page.goto(dashboardUrl(cash,comparableCash,cashReference,{displayCurrency:'USD'}));
      await page.getByText('A display exchange rate is missing',{exact:false}).waitFor();
      await details.locator('summary').click();
      const nativeAmounts=details.locator('tbody tr').first();
      assert.deepEqual(await nativeAmounts.locator('td').allTextContents(),['-100.00 CNY','-130.00 CNY','—Unavailable']);
      passed.push('H3 dual cash series, server period values, zero, missing, extended horizon and recovery');

      await page.goto(dashboardUrl(management,managementDraft,managementReference,{period:'year-1',product:'product-a'}));
      await dashboard(page).waitFor();
      const managementReport=await rendered();
      const annual=managementReport.comparison.products['product-a'].periodic[1].reported_profit;
      assert.ok(Number(annual.value)>0);
      assert.match(await page.locator('#fin-case-full_cost_management_profit').innerText(),new RegExp(numberText(annual,true)));
      await page.goto(dashboardUrl(cqa,cqaVersion,cqaBaseline,{period:'year-2019',product:'outboard'}));
      await dashboard(page).waitFor();
      const historyReport=await read(cqa+'/workspace?shape=screen&version='+cqaVersion+'&baseline='+cqaBaseline);
      assert.equal(historyReport.current.products.outboard.periodic[1].reported_profit.status,'missing_input');
      const historicalProfit=page.locator('#fin-case-cqa\\.mpbitri');
      assert.match(await historicalProfit.innerText(),/Unavailable vs Historical report/);
      assert.match(await historicalProfit.locator('..').innerText(),/Data missing[\s\S]*2019/);
      passed.push('H2 original cash-only and archived management KPI scopes');

      await page.goto(dashboardUrl(overview,draft,approved));
      await dashboard(page).waitFor();
      const unchanged=page.locator('#fin-case-revenue');
      assert.match(await unchanged.innerText(),/Δ 0\.00 CNY/);
      assert.equal(await unchanged.locator('.fin-favorable,.fin-unfavorable').count(),0);

      await page.goto(dashboardUrl(overview,approved,reference));
      await dashboard(page).waitFor();
      assert.equal(await comparison(page).inputValue(),reference);
      assert.ok(await page.locator('#dashboard-compare').isEnabled());
      await comparison(page).selectOption('none');
      await page.locator('.fin-chart-legend').getByText('Period cash flow',{exact:true}).waitFor();
      await page.reload();await dashboard(page).waitFor();
      assert.equal(await comparison(page).inputValue(),'none');
      assert.ok(await page.locator('#dashboard-compare').isDisabled());
      assert.equal(await page.locator('.fin-overview-metrics .fin-case-delta').count(),0);
      await page.goBack();await dashboard(page).waitFor();assert.equal(await comparison(page).inputValue(),reference);
      await page.goForward();await dashboard(page).waitFor();assert.equal(await comparison(page).inputValue(),'none');
      await page.goto(dashboardUrl(single,singleCash,singleCash));
      await dashboard(page).waitFor();assert.equal(await comparison(page).inputValue(),'none');
      assert.ok(await page.locator('#dashboard-compare').isDisabled());
      await page.goto(dashboardUrl(overview,approved,approved));
      await dashboard(page).waitFor();assert.equal(await comparison(page).inputValue(),reference);
      await comparison(page).selectOption(reference);
      await page.locator('#fin-case-revenue').getByText('vs Approved estimate').waitFor();
      const requests='**/workspace?*';
      let release;
      const held=new Promise(resolve=>release=resolve);
      let oldStarted;
      const pending=new Promise(resolve=>oldStarted=resolve);
      await page.route(requests,async route=>{
        if(new URL(route.request().url()).searchParams.get('version')===draft){
          oldStarted();
          await held;
        }
        await route.continue();
      });
      await current(page).selectOption(draft);
      await pending;
      await page.goBack();await dashboard(page).waitFor();
      assert.equal(await current(page).inputValue(),approved);
      const staleResponse=page.waitForResponse(response=>response.url().includes('version='+draft));
      release();await (await staleResponse).finished();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.unroute(requests);
      assert.equal(await current(page).inputValue(),approved);
      assert.equal(await comparison(page).inputValue(),reference);
      assert.deepEqual(writes,[]);
      assert.deepEqual(errors,[]);
      passed.push('H4 frozen pair, single version, explicit no comparison, back/forward and stale response');
    }finally{await context.close();}
  }
  passed.push('H1 original website pixels and adjacent selectors at 1440, 390 and 320 in both themes');
  await writeFile(join(evidence,'checks.json'),JSON.stringify({passed},null,2));
  console.log(passed.join('\n'));
}finally{
  await browser?.close();
  await fixture.stop();
}
