import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {CqaWorkbook} from '../lib/finance-cqa.ts';

const run=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
const admin=JSON.parse(await readFile(run.credentials,'utf8'));
const isolated=process.argv.includes('--write-check');
assert(!isolated||(run.isolated===true&&run.port!==18755&&run.reader&&run.frozen),
  'Write checks require an isolated project copy, a frozen forecast and a finance reader.');
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance';
const url=finance+'/returns?version='+run.version;
const workbook=new CqaWorkbook(await readFile(process.env.FINANCE_RETURNS_WORKBOOK??
  join(homedir(),'Downloads','财务模块验证模板_001_后排安全带.xlsx')));
function number(sheet,address){
  const cell=workbook.cell(sheet,address);
  assert(cell.state==='number'||cell.state==='blank',sheet+'!'+address+' '+cell.state);
  return cell.state==='number'?Number(cell.value):0;
}
const products=[
  ['outboard','Financials RO Ret_SPR4'],['center','Financials RC Retr_FS1'],
  ['double_buckle','Financials Dbl BK+SW'],['single_buckle','Financials Sgl BK+SW']
].map(([key,sheet])=>({key,sheet,days:[447,446,448].map(row=>number(sheet,'D'+row))}));
const years=['year-0',...Array.from({length:10},(_,index)=>'year-'+(2019+index))];
const columns=[...'DEFGHIJKLMN'];
const discount=number('Financials RO Ret_SPR4','C330');
const cellValues=(scope,rows,index)=>rows.map(row=>scope.reduce((total,product)=>total+number(product.sheet,columns[index]+row)*1000,0));
function reference(scope){
  let cumulative=0;
  return years.map((period,index)=>{
    const [cash,movement]=cellValues(scope,[343,341],index);
    cumulative+=cash;
    return {period,cash,cumulative,discounted:cash/(1+discount)**index,movement};
  });
}
const overall=reference(products);
const fx={USD:number('Input','C8'),EUR:number('Input','C9'),CNY:1};
const npv=number('Exec Sum ','D162')*1000*fx.USD;
const irr=number('Exec Sum ','D161')*100;
const payback=number('Exec Sum ','D160');
const peak=-Math.min(...overall.map(row=>row.cumulative));
const amount=text=>Number(text.trim().replaceAll(',','').replaceAll('−','-').split(/[ %]/)[0]);
const max={annual:0,cumulative:0,discounted:0,movement:0,working:0,reconciliation:0,reconciliationProduct:0};
function compare(text,expected,tolerance,key){
  const difference=Math.abs(amount(text)-expected);
  assert(difference<tolerance,text+' versus '+expected);
  if(key)max[key]=Math.max(max[key],difference);
}
const evidence=process.env.FINANCE_RETURNS_EVIDENCE;
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--no-proxy-server']});
const capture=(page,name)=>evidence?page.screenshot({path:join(evidence,name+'.png'),animations:'disabled',fullPage:page.viewportSize().width===390}):undefined;
const region=(page,name)=>page.getByRole('region',{name,exact:true});
const source=page=>page.locator('#fin-capital-source');
const filter=(page,key)=>page.locator('#fin-filter-'+key);
const returns=page=>region(page,'Lifecycle cash flow');
const wc=page=>region(page,'Working capital by product');
async function open(width=1440,theme='light',account=admin){
  const context=await browser.newContext({viewport:{width,height:963},colorScheme:theme,hasTouch:width===390});
  const auth=await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(auth.status(),200);
  return context;
}
async function termsPath(page,version=run.version){
  await page.goto(url.replace(run.version,version)+'&returnDetail=working-capital&period=year-2019');
  await wc(page).locator('#returns-terms-outboard').click();
  await source(page).waitFor();
}
async function checkCash(page,expected,withWorkingCapital=true){
  const table=returns(page);
  await table.waitFor();
  assert.equal(await table.locator('tbody tr').filter({has:page.locator('[id^="returns-period-"]')}).count(),expected.length);
  for(const row of expected){
    const cells=await table.locator('#returns-period-'+row.period).locator('xpath=ancestor::tr').locator('td').allTextContents();
    const wanted=[row.cash,row.cumulative,row.discounted,...(withWorkingCapital?[row.movement]:[])];
    assert.equal(cells.length,wanted.length);
    const limits=withWorkingCapital?[0.018,0.037,0.015,0.005001]:[0.021,0.021,0.021];
    const keys=['annual','cumulative','discounted','movement'];
    wanted.forEach((value,index)=>compare(cells[index],value,limits[index],withWorkingCapital?keys[index]:undefined));
    if(!withWorkingCapital)compare(cells[0],row.cash,0.021,'reconciliation');
  }
}

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']]){
    const context=await open(width,theme),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const summary=page.getByLabel('Returns summary'),cards=summary.locator('.fin-value'),back=page.locator('.fin-back');
    const options=page.locator('#fin-more-settings'),dialog=page.getByRole('dialog',{name:'Calculation sources'});
    const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.goto(finance+'?version='+run.version);
    await page.locator('#module-returns').click();await returns(page).waitFor();
    assert.equal(await options.evaluate(node=>node.open),false);
    assert.equal(await page.locator('#fin-new-terms').count(),0);
    assert.equal(await page.locator('.fin-chart canvas').count(),0);
    assert.equal(await page.getByRole('heading',{name:'Connected Calculation Inputs'}).count(),0);
    const kpis=await cards.allTextContents();
    compare(kpis[0],npv,0.015);
    compare(kpis[1],payback,0.0000006);
    compare(kpis[2],peak,0.015);
    assert.equal(kpis[3],'Review');
    await noOverflow();await capture(page,'returns-overview-'+width);
    if(width===390){
      assert(await returns(page).evaluate(node=>{node.scrollLeft=220;return node.scrollLeft;})>0);
      await returns(page).evaluate(node=>node.scrollLeft=0);
    }
    await checkCash(page,overall);
    await returns(page).getByRole('row',{name:/^2028/}).getByText('Rounded to zero',{exact:true}).waitFor();
    for(const product of products){
      await filter(page,'product').selectOption(product.key);
      await checkCash(page,reference([product]));
    }
    await filter(page,'product').selectOption('');
    await filter(page,'period').selectOption('year-2019');
    await checkCash(page,[overall[1]]);
    assert.deepEqual(await cards.allTextContents(),kpis);
    await returns(page).locator('#returns-period-year-2019').click();
    const period=region(page,'Cash measures and sources');
    await period.waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · (Draft forecast|Legacy draft · Read-only)/);
    await period.getByRole('button',{name:'Sources',exact:true}).first().click();
    await dialog.locator('li').first().waitFor();
    await dialog.getByText(/Financials RO Ret_SPR4!D446:D448/).first().waitFor();
    await dialog.getByRole('button',{name:'Close'}).click();
    await page.getByRole('link',{name:'Connected inputs for this period',exact:true}).click();
    await page.getByRole('heading',{name:'Connected Calculation Inputs'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('period'),'year-2019');
    await back.click();await period.waitFor();
    await page.reload();await period.waitFor();await noOverflow();
    await back.click();await returns(page).waitFor();
    assert.equal(await returns(page).locator('tbody tr').filter({has:page.locator('[id^="returns-period-"]')}).count(),1);
    await page.waitForFunction(()=>document.activeElement?.id==='returns-period-year-2019');
    await page.locator('#fin-returns-funding').click();
    await page.locator('#fin-funding-events').waitFor();
    await page.locator('.fin-chart canvas').waitFor();
    assert.match(await page.locator('#fin-funding-events').innerText(),/First minimum · 2019 · First recovery 2022/);
    await page.locator('#fin-funding-events').getByRole('link',{name:/3PGA/}).first().click();
    await source(page).waitFor();
    await back.click();await page.locator('#fin-funding-events').waitFor();
    await page.locator('#fin-returns-working-capital').click();await wc(page).waitFor();
    await capture(page,'returns-working-capital-'+width);
    for(const [index,periodKey] of years.entries()){
      await filter(page,'period').selectOption(periodKey);
      const table=wc(page);
      await table.waitFor();
      for(const product of products){
        const row=table.locator('#returns-terms-'+product.key).locator('xpath=ancestor::tr');
        assert.match(await row.innerText(),/360-day basis/);
        const cells=await row.locator('td').allTextContents();
        product.days.forEach((value,i)=>compare(cells[i],value,0.005001));
      cellValues([product],[321,320,322,323,341],index).forEach((value,i)=>compare(cells[i+3],value,0.005001,'working'));
      }
    }
    await filter(page,'period').selectOption('year-2027');
    await wc(page).locator('#returns-terms-outboard').click();await source(page).waitFor();
    assert.match(await source(page).innerText(),/Financials RO Ret_SPR4!D446:D448/);
    assert.match(await source(page).innerText(),/360 days/);
    await page.reload();await source(page).waitFor();
    await back.click();await wc(page).waitFor();
    assert.equal(await filter(page,'period').inputValue(),'year-2027');
    await page.locator('#fin-returns-cash').click();await checkCash(page,[overall[9]]);
    assert.equal(await cards.nth(3).innerText(),'Review');
    await page.locator('#fin-returns-irr').click();
    const comparison=region(page,'IRR version reconciliation'),audit=region(page,'IRR inputs by period');
    await comparison.waitFor();
    assert.match(await comparison.locator('tbody tr').first().innerText(),/−0\.0007875 CNY.*Multiple sign changes/s);
    const terminal=audit.getByRole('row',{name:/^2028/});
    assert.match(await terminal.innerText(),/−0\.0007875 CNY.*Negative.*Sign changed/s);
    assert.match(await comparison.getByRole('row',{name:/Original workbook/}).innerText(),/0 CNY.*25\.522464%.*D161/s);
    const reconciled=comparison.locator('#returns-reconciliation-'+run.cash);
    assert.match(await reconciled.locator('xpath=ancestor::tr').innerText(),/0 CNY.*25\.522464%/s);
    await capture(page,'returns-irr-'+width);
    await reconciled.click();await audit.waitFor();
    assert.match(await terminal.innerText(),/0 CNY.*Zero/s);
    await page.locator('#fin-returns-cash').click();await returns(page).waitFor();
    await checkCash(page,overall,false);
    assert.equal(await returns(page).getByText('Rounded to zero',{exact:true}).count(),0);
    assert.equal(await page.locator('#fin-returns-working-capital').count(),0);
    for(const product of products){
      await filter(page,'product').selectOption(product.key);
      const rows=reference([product]);
      await checkCash(page,rows,false);
      for(const row of rows)compare(await returns(page).locator('#returns-period-'+row.period).locator('xpath=ancestor::tr').locator('td').first().innerText(),
        row.cash,0.005001,'reconciliationProduct');
    }
    await page.goto(url);await returns(page).waitFor();
    await options.locator('summary').click();
    for(const currency of ['USD','EUR','JPY','CNY']){
      await page.locator('#fin-display-currency').selectOption(currency);
      await page.waitForFunction(code=>document.querySelector('.fin-scope')?.textContent?.includes(' · '+code+' · '),currency);
      if(currency==='JPY')await summary.getByText('Exchange rate required').first().waitFor();
      else compare(await cards.first().innerText(),npv/fx[currency],0.015);
      assert.equal(await cards.nth(3).innerText(),'Review');
    }
    await filter(page,'product').selectOption('outboard');
    await filter(page,'period').selectOption('year-2019');
    if(!await options.evaluate(node=>node.open))await options.locator('summary').click();
    assert.equal(await options.locator('a[href*="/finance/compare?"]').count(),0);
    await page.locator('#fin-dashboard').click();
    await page.locator('#dashboard-compare').click();
    await page.getByRole('heading',{name:'Version Comparison',exact:true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('cutoff'),'year-2019');
    assert.equal(new URL(page.url()).searchParams.get('compareProduct'),'outboard');
    await page.goBack();
    await page.locator('#dashboard-compare').waitFor();
    await page.goBack();
    await checkCash(page,[reference([products[0]])[1]]);
    await noOverflow();assert.deepEqual(errors,[]);
    await context.close();
    console.log(theme,width,'11 project periods, 44 product cash rows per version, 44 working capital rows, versioned IRR and display currency');
  }

  if(isolated){
    for(const [account,version] of [[run.reader,run.version],[admin,run.frozen]]){
      const context=await open(1440,'light',account),page=await context.newPage();
      await termsPath(page,version);
      assert.equal(await page.locator('#fin-edit-terms,#fin-impact-form').count(),0);
      if(version===run.frozen)assert.match(await page.locator('.fin-scope').innerText(),/Frozen version/);
      if(account===run.reader){
        await page.goto(url+'&returnDetail=irr');
        const table=region(page,'IRR version reconciliation');
        await table.waitFor();
        assert.equal(await table.getByRole('row',{name:/Original workbook/}).count(),0);
      }
      await context.close();
    }
    const context=await open(),page=await context.newPage();
    await termsPath(page);
    await page.locator('#fin-edit-terms').click();
    const form=page.locator('#fin-impact-form');
    await form.locator('[name=receivable-days]').fill('80');
    const pending=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
    await page.getByRole('button',{name:'Preview Change',exact:true}).click();
    const response=await pending;
    assert.equal(response.status(),200,await response.text());
    const preview=await response.json();
    assert.equal(preview.persisted,false);
    assert.equal(preview.revision,1);
    const revenue=number(products[0].sheet,'E265')*1000;
    compare(preview.comparison.products.outboard.periodic[1].receivables.delta.displayValue,revenue*5/360,0.005001);
    const write=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
    await page.getByRole('button',{name:'Save Draft',exact:true}).click();
    const saved=await write;
    assert.equal(saved.status(),200,await saved.text());
    assert.equal((await saved.json()).calculationSha256,preview.calculationSha256);
    await source(page).getByText('80',{exact:true}).waitFor();
    await page.reload();await source(page).getByText('80',{exact:true}).waitFor();
    await page.goto(url+'&returnDetail=working-capital&period=year-2019&product=outboard');
    const row=wc(page).locator('#returns-terms-outboard').locator('xpath=ancestor::tr');
    await row.waitFor();
    const cells=await row.locator('td').allTextContents();
    assert.equal(cells[0],'80');
    compare(cells[3],revenue*80/360,0.005001);
    await capture(page,'returns-isolated-saved');
    await context.close();
    console.log('Isolated 75 → 80 receivable days preview, save and reload verified; read-only access controls passed.');
  }
  console.log('Maximum absolute CNY difference vs unrounded workbook:',JSON.stringify(max));
}finally{await browser.close();}
