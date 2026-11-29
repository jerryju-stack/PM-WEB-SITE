import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';

const run=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
const account=JSON.parse(await readFile(run.credentials,'utf8'));
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']
});
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance';
const evidence=process.env.FINANCE_COMMERCIAL_EVIDENCE;
const isolatedPreview=process.argv.includes('--preview');
const design=await readFile('docs/validation/project-finance/CASE-001/设计审核/财务工作台交互审核稿.html','utf8');
const reference=JSON.parse(design.match(/class="fr-data">([^<]+)<\/script>/)[1]);

assert(run.port!==18769,'Use an isolated commercial fixture.');
if(isolatedPreview)assert(run.isolated===true,'Run archived quote previews on a copied fixture.');

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const theme of ['light','dark'])for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme});
    try{
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      assert.equal((await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}})).status(),200);
      const dashboard=page.locator('.fin-overview-metrics'),back=page.locator('.fin-back');
      const returnFromSource=async()=>{
        const drawer=page.locator('#fin-impact-mount details[open] > summary');
        if(width<600&&await drawer.isVisible())await drawer.click();
        await back.click();
      };
      const annual=page.getByRole('region',{name:'Annual volume and selling prices',exact:true});
      const filter=key=>page.locator('#fin-filter-'+key);
      const summary=page.getByLabel('Commercial forecast summary');
      const cell=(product,market,year,field)=>annual.locator('[data-grid-output='+JSON.stringify(JSON.stringify([{product,market,period:'year-'+year},field]))+']');
      const value=async(product,market,year,field)=>Number(await cell(product,market,year,field).getAttribute('data-grid-value'));
      await page.goto(finance+'?version='+run.original);
      await dashboard.waitFor();
      await page.locator('[data-theme-control]').first().selectOption(theme);
      await page.reload();await dashboard.waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
      assert.match(await dashboard.innerText(),/151,178\.46K/);
      await page.locator('#module-commercial').click();await annual.waitFor();
      assert.deepEqual(await summary.locator('.fin-value').allTextContents(),['2,112,775','151,178.46','71.55','2019–2026']);
      assert.deepEqual(await annual.getByRole('columnheader').allTextContents(),
        ['Product / metric',...Array.from({length:10},(_,index)=>String(2019+index)),'Total sales (CNY)']);
      assert.equal(await cell('outboard','',2028,'volume').getAttribute('data-grid-value'),'0');
      assert.equal(await cell('outboard','',2028,'unitPrice').getAttribute('data-grid-value'),'');
      if(width===390){
        const positions=await annual.evaluate(box=>{
          const totals=[...box.querySelectorAll('.fin-grid-sales')];
          const maximum=box.scrollWidth-box.clientWidth;
          return [0,maximum/2,maximum].map(left=>{
            box.scrollLeft=left;
            const edge=box.getBoundingClientRect().left+box.clientLeft+box.clientWidth;
            return {left:box.scrollLeft,pinned:totals.every(cell=>Math.abs(cell.getBoundingClientRect().right-edge)<2)};
          });
        });
        assert(positions[2].left>positions[1].left&&positions[1].left>0);
        assert(positions.every(position=>position.pinned));
        await annual.evaluate(box=>{box.scrollLeft=0;});
      }
      assert.equal(await page.locator('#fin-commercial-ledger').evaluate(node=>node.open),false);
      async function checkMatrix(items,byMarket){
        for(const item of items){
          const product=byMarket?item.p:item.id,market=byMarket?item.id:'';
          for(let i=0;i<8;i++){
            const year=reference.periods[i+1],row=item.a[byMarket?i:i+1];
            assert.equal(await value(product,market,year,'volume'),row.q);
            assert(Math.abs(await value(product,market,year,'unitPrice')-row.price)<0.005001,product+' '+year+' price');
          }
        }
      }
      await checkMatrix(reference.products,false);
      const showMarkets=annual.getByRole('button',{name:'Show markets',exact:true});
      while(await showMarkets.count())await showMarkets.first().click();
      await checkMatrix(reference.markets,true);
      assert.equal(await value('outboard','out_eu',2019,'volume'),0);
      const firstQuote=cell('outboard','out_eu',2019,'unitPrice');
      assert.match(await firstQuote.innerText(),/Original quote 105\.37\d* CNY/);
      assert.equal(await firstQuote.getByRole('link').count(),0);
      const ledger=page.locator('#fin-commercial-ledger');
      await ledger.locator('summary').first().click();
      await ledger.getByRole('searchbox').fill('price');
      await ledger.getByRole('button',{name:'Find',exact:true}).click();
      await page.waitForURL('**part=price**');await annual.waitFor();
      assert(await ledger.locator('[id^=source-]').count()>0);
      const source=ledger.locator('[id^=source-]').first(),sourceId=await source.getAttribute('id');
      const searchUrl=page.url();
      await source.click();await back.waitFor();
      await page.locator('#fin-view-heading').filter({hasNotText:'Commercial & Volume'}).waitFor();
      await returnFromSource();
      await page.waitForFunction(id=>document.activeElement?.id===id,sourceId);
      assert.equal(page.url(),searchUrl);
      assert.equal(await ledger.getByRole('searchbox').inputValue(),'price');
      await page.locator('#fin-dashboard').click();await dashboard.waitFor();
      await page.locator('#dashboard-product-outboard').click();await annual.waitFor();
      assert.equal(await filter('product').inputValue(),'outboard');
      assert.equal(await value('outboard','',2020,'volume'),116684);
      assert.equal(await value('outboard','',2020,'unitPrice'),102.47);
      await filter('market').selectOption('out_chn');
      const price=cell('outboard','out_chn',2020,'unitPrice');
      assert.match(await price.innerText(),/Original quote 104\.84315 CNY/);
      assert.equal(await price.getByRole('link').count(),0);
      await filter('period').selectOption('year-2020');
      await ledger.locator('summary').first().click();
      await ledger.getByRole('searchbox').fill('price');
      await ledger.getByRole('button',{name:'Find',exact:true}).click();
      await page.waitForURL('**part=price**');
      const quote=ledger.getByRole('row').filter({hasText:'104.84315'}).locator('[id^=source-]');
      await quote.waitFor();
      const matrixUrl=page.url(),quoteId=await quote.getAttribute('id');
      const links=await quote.getAttribute('href');
      await quote.click();
      assert.equal(await filter('market').inputValue(),'out_chn');
      assert.equal(await filter('period').inputValue(),'year-2020');
      if(isolatedPreview&&theme==='light'&&width===1440&&await page.locator('#fin-impact-form [name=value]').isVisible()){
        await page.locator('#fin-impact-form [name=value]').fill('105.84315');
        const watch=page.waitForResponse(response=>response.url().includes('/preview?view=panel'));
        await page.getByRole('button',{name:'Preview Change',exact:true}).click();
        const response=await watch;
        assert.equal(response.status(),200);
        const payload=await response.json(),year=payload.candidate.periods.indexOf('year-2020');
        assert.equal(Number(payload.comparison.products.outboard.periodic[year].market_revenue_out_chn.delta.value),27354);
        page.once('dialog',dialog=>dialog.accept());
      }
      await returnFromSource();
      await page.waitForFunction(id=>document.activeElement?.id===id,quoteId);
      assert.equal(page.url(),matrixUrl);
      await page.goto(base+links);await back.waitFor();await returnFromSource();await annual.waitFor();
      assert.equal(await filter('market').inputValue(),'out_chn');
      await page.goto(finance+'/commercial?version='+run.original+'&product=outboard&period=year-2020&salesView=quotes&displayCurrency=USD');
      await annual.waitFor();
      assert.equal(await filter('period').inputValue(),'year-2020');
      assert.equal(await value('outboard','',2020,'volume'),116684);
      assert.deepEqual(await annual.getByRole('columnheader').allTextContents(),['Product / metric','2020','Total sales (CNY)']);
      assert.match(await annual.locator('tfoot').innerText(),/Selected sales/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      if(evidence)await page.screenshot({path:join(evidence,'commercial-forecast-'+theme+'-'+width+'.png'),animations:'disabled'});
      await page.goto(finance+'/commercial?version='+run.cash);
      await page.getByRole('heading',{name:'Commercial forecast unavailable'}).waitFor();
      assert.equal(await summary.count(),0);
      assert.deepEqual(errors,[]);
      console.log(theme,width,'passed: archived totals, original quotes, zero demand, saved sources and deep-link return');
    }finally{await context.close();}
  }
}finally{await browser.close();}
