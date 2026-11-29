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
const isolated=process.argv.includes('--write-check');
assert(!isolated||(process.env.FINANCE_REVIEW_CASE&&run.isolated===true&&run.port!==18755&&run.reader),
  'Write check requires its own isolated case copy and reader.');
const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']
});
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance',factory=finance+'/factory-costs';
const query='?version='+run.original,expense=field=>factory+query+'&product=outboard&period=year-2019&factoryCost='+field;
const evidence=process.env.FINANCE_FACTORY_EVIDENCE;
const fields={variable:'voh',fixed:'foh',scrap:'scrap',warranty:'warranty',packaging:'pack',launch:'launch',allocation:'alloc'};
// Fixed overhead and allocation are stored as currency-scale period amounts.
const expectedTotal=(field,index)=>reference.products.reduce((sum,p)=>{
  const value=p.a[index][fields[field]];
  return sum+(['fixed','allocation','launch'].includes(field)?Number(value.toFixed(2)):value);
},0);
const num=text=>Number(text.split(/\s/)[0].replaceAll(',',''));
const close=(text,expected,tolerance,label)=>assert(Math.abs(num(text)-expected)<tolerance,label+' actual '+text+', expected '+expected);
const capture=(page,name)=>evidence?page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'}):undefined;

async function login(context,user=account){
  const response=await context.request.post(base+'/api/login',{data:{id:user.id,password:user.password}});
  assert.equal(response.status(),200);
}

try{
 if(evidence)await mkdir(evidence,{recursive:true});
 for(const [width,theme] of [[1440,'light'],[390,'dark']]){
  const context=await browser.newContext({viewport:{width,height:970},colorScheme:theme});
  await login(context);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const summary=page.getByLabel('Factory cost summary');
  const table=page.getByRole('region',{name:'Factory cost breakdown',exact:true});
  const trends=page.getByRole('region',{name:'Factory cost trends',exact:true});
  const annual=page.getByRole('region',{name:'Annual factory cost comparison',exact:true});
  const scope=page.locator('.fin-scope'),back=page.locator('.fin-back');
  const input=key=>page.locator('#fin-filter-'+key);
  const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);

  await page.goto(finance+query);await page.locator('#module-factory-costs').click();
  await table.waitFor();await noOverflow();
  assert.deepEqual(await summary.locator('.fin-value').allTextContents(),['6,388.70','13,837.80','5.0566','350,000.00']);
  assert.equal(await page.getByRole('heading',{name:'Factory cost inputs'}).count(),0);
  assert.equal(await page.locator('#fin-impact-mount').count(),0);
  await capture(page,'factory-overview-'+width);
  if(width===390){
    const canScroll=await table.evaluate(region=>region.scrollWidth>region.clientWidth);
    assert(canScroll);
    const amount=table.locator('#factory-cost-outboard-fixed');
    await amount.click();
    await page.getByRole('heading',{name:'Cost assumption'}).waitFor();
    await back.click();await table.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==='factory-cost-outboard-fixed');
  }
  let largestDifference=0;
  for(const [index,year] of reference.periods.entries()){
    const period=index===0?'year-0':'year-'+year;
    await input('period').selectOption(period);
    await page.waitForFunction(value=>document.querySelector('#fin-filter-period')?.value===value,period);
    await table.waitFor();
    for(const [field,key] of Object.entries(fields)){
      for(const product of reference.products){
        const value=await table.locator('#factory-cost-'+product.id+'-'+field).innerText();
        close(value,product.a[index][key],0.005001,period+' '+product.id+' '+field);
        largestDifference=Math.max(largestDifference,Math.abs(num(value)-product.a[index][key]));
      }
      const expected=expectedTotal(field,index);
      const volume=reference.products.reduce((sum,p)=>sum+p.a[index].q,0);
      const total=table.locator('#factory-cost-total-'+field);
      close(await total.innerText(),expected,0.005001,period+' '+field+' total');
      const unit=await total.locator('xpath=ancestor::tr').locator('td').last().innerText();
      if(volume>0)close(unit,expected/volume,0.00005001,period+' '+field+' per piece');
      else assert.match(unit,/No forecast volume/);
    }
  }
  await page.locator('#fin-factory-annual').click();await trends.waitFor();
  assert.equal(await trends.locator('thead th').count(),12);
  for(const field of Object.keys(fields))for(const [index,year] of reference.periods.entries()){
    const link=trends.locator('#factory-trend-'+field+'-'+(index===0?'year-0':'year-'+year));
    close(await link.innerText(),expectedTotal(field,index),0.005001,field+' '+year+' trend');
  }
  if(width===1440)await capture(page,'factory-annual-1440');
  await trends.locator('#factory-trend-launch-year-2019').click();
  const byProduct=page.getByRole('region',{name:'Selected expense by product'});
  await byProduct.waitFor();
  assert.equal(await byProduct.locator('tbody tr').count(),4);
  assert.match(await byProduct.locator('#factory-detail-outboard').locator('xpath=ancestor::tr').innerText(),/200,000\.00 CNY/);
  await back.click();await trends.waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='factory-trend-launch-year-2019');
  await input('product').selectOption('outboard');
  assert.equal(await trends.locator('#factory-trend-launch-year-2019').innerText(),'200,000.00');

  await page.goto(expense('fixed')+'&displayCurrency=USD');await annual.waitFor();
  assert.match(await scope.innerText(),/2019 · CNY · Draft forecast/);
  assert.match(await page.getByRole('heading',{name:'Cost assumption'}).locator('..').innerText(),/Period total.*6,790\.76 CNY/s);
  await page.locator('#factory-period-year-2020').click();
  await annual.waitFor();await page.reload();await annual.waitFor();
  assert.equal(await input('product').inputValue(),'outboard');
  assert.equal(await input('period').inputValue(),'year-2020');
  assert.equal(new URL(page.url()).searchParams.get('displayCurrency'),'USD');
  assert.match(await annual.getByRole('row',{name:/^2020/}).innerText(),/405,595\.95 CNY.*3\.4760 CNY/s);
  await page.getByRole('button',{name:'Sources',exact:true}).click();
  const sources=page.getByRole('dialog',{name:'Calculation sources'});
  await sources.locator('ul li').first().waitFor();
  await sources.getByRole('button',{name:'Close',exact:true}).click();
  await page.locator('#factory-assumption').click();
  await page.locator('#fin-impact-form [name=value]').waitFor();
  assert.equal(await page.locator('#fin-impact-form [name=value]').inputValue(),'405595.95');
  assert.match(await page.locator('.fin-impact').innerText(),/Financials RO Ret_SPR4!F189:F209/);
  assert.equal(await annual.count(),0);
  await back.click();await annual.waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='factory-assumption');
  await page.locator('#factory-period-year-2027').click();await annual.waitFor();
  const zero=annual.getByRole('row',{name:/^2027/});
  assert.match(await zero.innerText(),/0\.00 CNY.*No forecast volume/s);
  await noOverflow();
  await capture(page,'factory-zero-volume-'+width);
  await page.locator('#module-factory-costs').click();await table.waitFor();
  await page.locator('#fin-factory-inputs').click();
  const search=page.locator('#fin-business-search');
  await search.locator('input').fill('Fixed manufacturing overhead');
  await search.getByRole('button').click();
  await page.waitForFunction(()=>location.search.includes('part=Fixed+manufacturing+overhead')&&document.querySelector('#fin-business-search'));
  assert.equal(await page.getByRole('link',{name:'Fixed manufacturing overhead',exact:true}).count(),1);
  await page.goto(factory+'?version='+run.cash);
  await page.getByRole('heading',{name:'Factory cost forecast unavailable'}).waitFor();
  assert.equal(await summary.count(),0);
  assert.deepEqual(errors,[]);
  console.log(theme,width,'308 product amounts, 77 totals and per-piece values, 77 annual totals. Largest product rounding difference:',largestDifference);
  await context.close();
 }

 if(isolated){
  const viewer=await browser.newContext(),editor=await browser.newContext();
  await login(viewer,run.reader);await login(editor);
  const readPage=await viewer.newPage();
  await readPage.goto(expense('fixed'));
  await readPage.locator('#factory-assumption').click();
  await readPage.getByText(/Read-only source/).waitFor();
  assert.equal(await readPage.locator('#fin-impact-form,#fin-save').count(),0);
  await viewer.close();

  const page=await editor.newPage(),value=page.locator('#fin-impact-form [name=value]');
  await page.goto(expense('fixed'));
  await page.locator('#factory-assumption').click();
  assert.equal(await value.inputValue(),'6790.76');
  await value.fill('6890.76');
  const response=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
  await page.getByRole('button',{name:'Preview Change',exact:true}).click();
  const candidate=await response;
  assert.equal(candidate.status(),200,await candidate.text());
  const preview=await candidate.json(),year=preview.candidate.periods.indexOf('year-2019');
  const cost=preview.comparison.products.outboard.periodic[year].factory_fixed;
  assert.equal(Number(cost.delta.value),100);
  assert.equal(preview.persisted,false);
  assert.equal(preview.revision,127);
  const saved=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
  await page.getByRole('button',{name:'Save Draft',exact:true}).click();
  const receipt=await saved;
  assert.equal(receipt.status(),200,await receipt.text());
  await page.reload();await value.waitFor();assert.equal(await value.inputValue(),'6890.76');
  await page.goto(expense('fixed'));
  const updated=page.getByRole('region',{name:'Annual factory cost comparison'}).getByRole('row',{name:/^2019/});
  await updated.waitFor();
  assert.match(await updated.innerText(),/6,890\.76 CNY.*4\.3067 CNY/s);
  await capture(page,'factory-isolated-saved');
  console.log('Read-only access and isolated fixed-cost preview/save verified: +100.00 CNY and 4.3067 CNY/piece.');
  await editor.close();
 }
}finally{await browser.close();}
