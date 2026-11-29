import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {CqaWorkbook} from '../lib/finance-cqa.ts';
import {Decimal,sum} from '../lib/finance-decimal.ts';

const run=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
const admin=JSON.parse(await readFile(run.credentials,'utf8'));
const isolated=process.argv.includes('--write-check');
assert(!isolated||(run.isolated===true&&run.port!==18755&&run.reader&&run.reviewer&&run.frozen),
  'Write checks require an isolated CASE-001 copy, an independent reviewer and a frozen version.');
const base='http://127.0.0.1:'+run.port,path='/projects/'+run.project+'/finance',root=base+path+'/budget';
const url=root+'?version='+run.version;
const evidence=process.env.FINANCE_BUDGET_EVIDENCE??'.deploy/budget-10-evidence';
await mkdir(evidence,{recursive:true});
const workbook=new CqaWorkbook(await readFile(process.env.FINANCE_BUDGET_WORKBOOK??
  join(homedir(),'Downloads','财务模块验证模板_001_后排安全带.xlsx')));
const periods=['year-0','year-2019'],decimal=Decimal.from;
const subtotal=amounts=>sum(amounts.map(decimal)).text(2);
const products=[
  ['outboard','Financials RO Ret_SPR4'],['center','Financials RC Retr_FS1'],
  ['double_buckle','Financials Dbl BK+SW'],['single_buckle','Financials Sgl BK+SW']
].map(([key,sheet])=>{
  const source=['D426','E426'].map(address=>{
    const cell=workbook.cell(sheet,address);
    assert.equal(cell.state,'number',sheet+'!'+address);
    return {address,raw:decimal(cell.value).mul(decimal(1000)).text()};
  });
  return {key,sheet,source,expected:source.map(cell=>decimal(cell.raw).text(2))};
});
const quoted=subtotal(products.flatMap(product=>product.source.map(cell=>cell.raw)));
const expected=subtotal(products.flatMap(product=>product.expected));
assert.equal(quoted,'10152850.18');
assert.equal(expected,'10152850.20');

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
const checks=[],reconciled=[];
const check=name=>{checks.push(name);console.log(name);};
const matrix=page=>page.getByRole('region',{name:'Budget allocations'});
const execution=page=>page.getByRole('region',{name:'Execution evidence'});
const posting=page=>page.locator('#fin-budget-posting');
const summary=(page,key)=>page.locator('#fin-budget-'+key+' .fin-value');
const normalized=text=>text.replaceAll(',','').replace(/ CNY$/,'');
const filter=(page,key)=>page.locator('#fin-filter-'+key);
const query=page=>new URL(page.url()).searchParams;
const back=page=>page.locator('[data-finance-back]');
const form=page=>page.locator('#fin-impact-form');

async function open(width=1440,theme='light',account=admin){
  const context=await browser.newContext({viewport:{width,height:width===390?844:1000},hasTouch:width===390,colorScheme:theme});
  await context.addInitScript(value=>localStorage.setItem('project-station-theme',value),theme);
  const login=await context.request.post(base+'/api/login',{data:account});
  assert.equal(login.status(),200);
  return context;
}
async function capture(page,name){
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Page horizontal overflow');
  await page.screenshot({path:join(evidence,name+'.png')});
}
async function verifyMatrix(page,version,width){
  await matrix(page).waitFor();
  assert.equal(await matrix(page).locator('tbody tr').count(),4);
  assert.equal(await matrix(page).locator('tbody tr').first().getAttribute('data-budget-scope'),'dev-outboard');
  assert.equal(await matrix(page).locator('thead th').allTextContents().then(items=>items.join('|')),
    'Product / cost scope|Pre-SOP (Year 0)|2019|Draft total|Approval status');
  for(const product of products){
    const row=matrix(page).locator('tr').filter({has:page.locator('[href*="product='+product.key+'"]')});
    assert.equal(await row.count(),1);
    assert.equal(await row.locator('[data-budget-approval]').innerText(),'Awaiting approval');
    const actual=[];
    for(const [index,period] of periods.entries()){
      const link=row.locator('[data-budget-period="'+period+'"] a');
      const href=new URL(await link.getAttribute('href'),base);
      assert.equal(href.searchParams.get('period'),period);
      assert.equal(href.searchParams.get('product'),product.key);
      assert.equal(href.searchParams.get('version'),version);
      actual.push(normalized(await link.innerText()));
      assert.equal(actual[index],product.expected[index],product.sheet+'!'+product.source[index].address);
    }
    assert.equal(normalized(await row.locator('[data-budget-draft-total]').innerText()),subtotal(product.expected));
    reconciled.push({version,width,product:product.key,sheet:product.sheet,expected:product.expected,actual,
      differences:actual.map((amount,index)=>decimal(amount).sub(decimal(product.expected[index])).text(2))});
  }
  assert.equal(normalized(await summary(page,'draft-total').innerText()),expected);
  assert.equal(await summary(page,'draft-count').innerText(),'8');
  for(const key of ['approved-total','eac-total'])assert.equal(await summary(page,key).innerText(),'Pending');
}
async function previewAndSave(page,label,revision,verify){
  const pending=page.waitForResponse(response=>response.url().includes('/preview?view=panel')&&response.request().method()==='POST');
  await page.getByRole('button',{name:'Preview Change',exact:true}).click();
  const response=await pending;
  assert.equal(response.status(),200,await response.text());
  const preview=await response.json();
  assert.equal(preview.persisted,false);
  assert.equal(preview.revision,revision);
  assert.equal(preview.saveBlocked,false);
  verify(preview);
  const versionPath=base+'/api'+path+'/versions/'+run.version;
  assert.equal((await (await page.request.get(versionPath)).json()).revision,revision);
  const write=page.waitForResponse(response=>response.request().method()==='PUT'&&response.url().includes(versionPath));
  await page.getByRole('button',{name:label,exact:true}).click();
  const saved=await write;
  assert.equal(saved.status(),200,await saved.text());
  const receipt=await saved.json();
  assert.equal(receipt.revision,revision+1);
  assert.equal(receipt.calculationSha256,preview.calculationSha256);
}

try{
  for(const [width,theme] of [[1440,'light'],[390,'dark']]){
    const context=await open(width,theme),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(url);
    await verifyMatrix(page,run.version,width);
    assert.equal(await page.getByText('No approved baseline',{exact:false}).count(),0);
    assert.equal(await page.locator('#fin-budget-compare,#fin-budget-policy').count(),0);
    assert.match(await page.locator('.fin-scope').innerText(),/All products.*CNY.*draft.*Revision 1/i);
    await capture(page,'budget-allocations-'+width);
    if(width===390){
      assert(await matrix(page).evaluate(node=>node.scrollWidth>node.clientWidth));
      await matrix(page).scrollIntoViewIfNeeded();
      await capture(page,'budget-matrix-'+width);
      const scope=matrix(page).locator('tbody th').first();
      const left=(await scope.boundingBox()).x;
      await matrix(page).evaluate(node=>node.scrollLeft=node.scrollWidth);
      assert(await matrix(page).evaluate(node=>node.scrollLeft>0));
      assert(Math.abs((await scope.boundingBox()).x-left)<1,'The product column remains visible while scrolling');
    }
    await filter(page,'product').selectOption('outboard');
    await filter(page,'period').selectOption('year-2019');
    const allocation=matrix(page).locator('[data-budget-period="year-2019"] a');
    await allocation.waitFor();
    assert.equal(await matrix(page).locator('tbody tr').count(),1);
    assert.equal(await matrix(page).locator('[data-budget-period="year-0"]').count(),0);
    assert.equal(normalized(await summary(page,'draft-total').innerText()),products[0].expected[1]);
    const filteredURL=page.url();
    await allocation.click();
    await posting(page).getByText(/Financials RO Ret_SPR4!E426/).waitFor();
    assert.match(await posting(page).innerText(),/2019/);
    const recordURL=page.url();
    await page.reload();
    await posting(page).getByText(/Financials RO Ret_SPR4!E426/).waitFor();
    await capture(page,'budget-source-'+width);
    await back(page).click();
    await allocation.waitFor();
    assert.equal(page.url(),filteredURL);
    await page.goto(recordURL);
    await posting(page).waitFor();
    await back(page).click();
    await allocation.waitFor();
    assert.equal(query(page).get('period'),'year-2019');
    assert.equal(query(page).get('product'),'outboard');
    await page.goto(url+'&budgetView=execution');
    await execution(page).waitFor();
    assert.equal(await execution(page).locator('tbody tr').count(),8);
    for(const state of ['Approval not recorded','No cost posting','No payment posting','ETC not recorded'])
      assert.equal(await execution(page).getByText(state,{exact:true}).count(),8);
    const projectTotals=page.locator('details').filter({has:page.locator('summary',{hasText:'Project totals and baseline'})});
    assert.equal(await projectTotals.evaluate(node=>node.open),false);
    await capture(page,'budget-execution-'+width);
    await page.locator('#fin-budget-view-versions').click();
    const versions=page.getByRole('heading',{name:'Versions & comparison',exact:true});
    await versions.waitFor();
    assert.match(await page.locator('[data-budget-version="'+run.original+'"]').innerText(),/Operating and development forecast.*draft.*127.*CNY/is);
    assert.match(await page.locator('[data-budget-version="'+run.cash+'"]').innerText(),/Cash-flow reconciliation.*draft/is);
    await capture(page,'budget-versions-'+width);
    assert.equal(await page.locator('a[href*="/finance/compare?"]').count(),0);
    await page.locator('#fin-dashboard').click();
    await page.locator('#dashboard-compare').click();
    await page.getByRole('heading',{name:'Version Comparison',exact:true}).waitFor();
    await page.goBack();
    await page.locator('#dashboard-compare').waitFor();
    await page.goBack();
    await versions.waitFor();
    await page.locator('[data-budget-version="'+run.cash+'"] a').click();
    await page.getByText('This version has no scoped budget policy or allocation records.',{exact:true}).waitFor();
    assert.equal(await summary(page,'draft-total').innerText(),'—');
    assert.equal(await page.locator('#fin-budget-allocation-table').count(),0);
    await page.goto(root+'?version='+run.original);
    await verifyMatrix(page,run.original,width);
    assert.deepEqual(errors,[]);
    await context.close();
    check(width+'px '+theme+': eight workbook allocations in each operating version, period and product filtering, source, reload, back, versions and cash-only boundary');
  }

  if(isolated){
    const selection='&period=year-2019&product=outboard';
    const context=await open(),page=await context.newPage();
    await page.goto(url+selection);
    const amount=matrix(page).locator('[data-budget-period="year-2019"] a');
    await amount.click();
    await posting(page).waitFor();
    const recordURL=page.url();
    for(const [account,version] of [[run.reader,run.version],[admin,run.frozen]]){
      const readonly=await open(1440,'light',account),tab=await readonly.newPage();
      const record=new URL(recordURL);
      record.searchParams.set('version',version);
      await tab.goto(record.href);await posting(tab).waitFor();
      assert.equal(await tab.locator('#fin-budget-edit,#fin-budget-confirm,#fin-budget-allocation,#fin-budget-cost,#fin-budget-etc,#fin-impact-form').count(),0);
      if(version===run.frozen)assert.match(await tab.locator('.fin-scope').innerText(),/Frozen · read-only/);
      await readonly.close();
    }
    check('Reader and frozen version can trace the source without any posting actions');
    await page.locator('#fin-budget-etc').click();
    assert.equal(await form(page).locator('[name=accounting-period]').inputValue(),'year-2019');
    await form(page).locator('[name=amount]').fill('0');
    await form(page).locator('[name=reference]').fill('Isolated CASE-001 validation: completed work example');
    await previewAndSave(page,'Save ETC',1,preview=>{
      assert.equal(preview.comparison.budget.etc.after.value,null);
      assert.equal(decimal(preview.fields[0].after).text(2),'0.00');
    });
    const scope=page.locator('#fin-budget-source');
    await scope.getByText('Isolated CASE-001 validation: completed work example',{exact:true}).waitFor();
    await page.reload();
    for(const key of ['etc','eac'])await scope.locator('[data-budget-metric="'+key+'"]').getByText('0.00 CNY',{exact:true}).waitFor();
    await capture(page,'budget-isolated-zero');
    await page.goto(url+selection+'&budgetView=execution');
    await execution(page).getByRole('link',{name:'0.00 CNY',exact:true}).waitFor();
    await context.close();
    check('Isolated CASE-001: no-write preview, save, and reload of an explicit 0.00 CNY ETC and EAC for one product scope');
    const reviewer=await open(1440,'light',run.reviewer),review=await reviewer.newPage();
    await review.goto(recordURL);
    await review.locator('#fin-budget-confirm').click();
    await form(review).locator('[name=reference]').fill('Isolated CASE-001 validation: independent approval example');
    await previewAndSave(review,'Confirm Posting',2,preview=>{
      assert.equal(preview.comparison.budget.approved_budget.after.value,null);
      assert.equal(decimal(preview.fields[0].after).text(2),products[0].expected[1]);
    });
    await posting(review).getByText('Isolated CASE-001 validation: independent approval example',{exact:true}).waitFor();
    await review.goto(url+selection+'&budgetView=execution');
    await execution(review).getByRole('link',{name:'2,138,298.65 CNY',exact:true}).waitFor();
    assert.equal(await execution(review).getByText('Approval not recorded',{exact:true}).count(),0);
    await reviewer.close();
    check('Isolated CASE-001: independent approval preserves the exact 2019 allocation and adds decision evidence');
  }
  await writeFile(join(evidence,isolated?'isolated-checks.json':'case-checks.json'),JSON.stringify({quoted,expected,reconciled,checks},null,2)+'\n');
}finally{await browser.close();}
