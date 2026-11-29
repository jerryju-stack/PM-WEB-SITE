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
  'Write checks require an isolated investment forecast, a frozen copy and a finance reader.');
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance';
const url=finance+'/investment?version='+run.version;
const workbook=new CqaWorkbook(await readFile(process.env.FINANCE_INVESTMENT_WORKBOOK??
  join(homedir(),'Downloads','财务模块验证模板_001_后排安全带.xlsx')));
function cell(sheet,ref){
  const raw=workbook.cell(sheet,ref);
  assert(['number','blank'].includes(raw.state),sheet+'!'+ref);
  return raw.state==='blank'?null:Number(raw.value);
}
const expected=[
  ['outboard','外侧卷收器','Financials RO Ret_SPR4'],['center','中央卷收器','Financials RC Retr_FS1'],
  ['double_buckle','双锁扣','Financials Dbl BK+SW'],['single_buckle','单锁扣','Financials Sgl BK+SW']
].map(([product,label,sheet])=>{
  const read=ref=>{const value=cell(sheet,ref);return value===null?null:value*1000;};
  const line=read('D295'),inside=read('D298'),supplier=read('D299'),recovery=-read('E301');
  const gross=(line??0)+inside+supplier;
  assert(Math.abs(gross+read('D342'))<0.001);
  assert.equal(recovery,read('E342'));
  return {product,label,sheet,line,inside,supplier,recovery,gross,net:gross-recovery,payment:read('D342'),zero:read('F342')};
});
const sourceSheet='4# RR S_B(3F)',sourceQuote=cell(sourceSheet,'AD39');
const toolingSheets={
  out_chn:'1-1# RR OTB_SPR4.1 Reverse(CHN)',out_na:'1-3# RR OTB_SPR4.1 Reverse(NA)',
  ctr_chn:'2-1# RC_FS1(CHN)',dbl_all:'3# RR D_B(3F)',sgl_all:sourceSheet
};
assert.equal(sourceQuote,120000);
assert.equal(cell(expected.at(-1).sheet,'S310'),7.2);
const controls=items=>{
  const sum=key=>items.reduce((total,row)=>total+(row[key]??0),0);
  return [sum('gross'),sum('line'),sum('inside')+sum('supplier'),sum('recovery')];
};
const amount=text=>Number(text.trim().replaceAll(',','').split(/\s/)[0]);
let maxDifference=0,maxCashDifference=0;
function checkMoney(text,value,tolerance=0.014){
  const difference=Math.abs(amount(text)-value);
  assert(difference<tolerance,text+' versus '+value);
  maxDifference=Math.max(maxDifference,difference);
  if(tolerance===0.005001)maxCashDifference=Math.max(maxCashDifference,difference);
}

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--no-proxy-server']});
const evidence=process.env.FINANCE_INVESTMENT_EVIDENCE;
const capture=(page,name)=>evidence?page.screenshot({path:join(evidence,name+'.png'),animations:'disabled',fullPage:page.viewportSize().width===390}):undefined;
const region=(page,name)=>page.getByRole('region',{name,exact:true});
const source=page=>page.locator('#fin-capital-source');
const filter=(page,key)=>page.locator('#fin-filter-'+key);
const register=page=>page.getByRole('heading',{name:'Equipment and tooling register'});
async function open(width=1440,theme='light',account=admin){
  const context=await browser.newContext({viewport:{width,height:963},colorScheme:theme,hasTouch:width===390});
  const auth=await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(auth.status(),200);
  return context;
}
async function openToolingQuote(page,version=run.version){
  await page.goto(url.replace(run.version,version)+'&view=items&assetCategory=supplier_tooling&product=single_buckle');
  await page.getByRole('link',{name:/34148687A #39/}).click();
  await page.locator('#fin-tooling-bom').waitFor();
}
const values=page=>page.getByLabel('Investment summary').locator('.fin-value');

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']]){
    const context=await open(width,theme),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const allocation=region(page,'Investment allocation by product'),cash=region(page,'Investment payments by product');
    const cashSource=region(page,'Original investment cash sources'),back=page.locator('.fin-back'),record=source(page);
    const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    async function cards(wanted){
      const actual=await values(page).allTextContents();
      assert.equal(actual.length,4);
      actual.forEach((text,i)=>checkMoney(text,wanted[i]));
    }
    await page.goto(finance+'?version='+run.version);
    await page.locator('#module-investment').click();await allocation.waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/Lifecycle quote · CNY · Draft forecast/);
    assert.equal(await filter(page,'period').count(),0);
    assert.equal(await filter(page,'version').isVisible(),false);
    assert.equal(await page.locator('#fin-new-asset').count(),0);
    await cards(controls(expected));
    await noOverflow();await capture(page,'investment-overview-'+width);
    assert.equal(await allocation.locator('tbody tr').count(),4);
    assert.deepEqual(await allocation.locator('tbody th').allTextContents(),expected.map(row=>row.label));
    if(width===390){
      assert(await allocation.evaluate(node=>{node.scrollLeft=220;return node.scrollLeft;})>0);
      await allocation.evaluate(node=>node.scrollLeft=0);
    }
    for(const row of expected){
      const data=allocation.locator('#investment-product-'+row.product).locator('xpath=ancestor::tr');
      const cells=await data.locator('td').allTextContents();
      [row.line,row.inside,row.supplier,row.gross,row.recovery,row.net].forEach((value,i)=>{
        if(value===null)assert.equal(cells[i],'—');
        else checkMoney(cells[i],value);
      });
    }
    await allocation.locator('#investment-class-outboard-line').click();
    await register(page).waitFor();
    assert.equal(await page.locator('tbody tr').count(),1);
    assert.equal(new URL(page.url()).searchParams.get('assetCategory'),'line');
    await page.getByRole('link',{name:/3PGA/}).click();
    await record.waitFor();
    assert.match(await record.innerText(),/AME-3PGA-001.*Straight-line · 10 years.*3250000\.00 CNY.*Selected product allocation\s+2166666\.68 CNY/s);
    await page.reload();await record.waitFor();await noOverflow();
    await back.click();await register(page).waitFor();
    await back.click();await allocation.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==='investment-class-outboard-line');
    await filter(page,'product').selectOption('single_buckle');await allocation.waitFor();
    await cards(controls(expected.slice(-1)));
    await allocation.locator('#investment-class-single_buckle-in_house_tooling').click();await register(page).waitFor();
    assert.equal(await page.locator('tbody tr').count(),1);
    await page.locator('tbody a').click();
    await page.getByText('7.2 years',{exact:true}).waitFor();
    await page.getByText('120000.00 CNY',{exact:true}).first().waitFor();
    await back.click();await register(page).waitFor();
    await back.click();await allocation.waitFor();
    await filter(page,'product').selectOption('');await allocation.waitFor();
    await page.locator('#fin-equipment-items').click();await register(page).waitFor();
    assert.equal(await page.locator('tbody tr').count(),20);
    const registry=await page.locator('tbody tr').evaluateAll(rows=>rows.map(row=>({
      id:row.querySelector('th small').textContent,cells:[...row.querySelectorAll('td')].map(cell=>cell.innerText)
    })));
    for(const row of registry){
      const quote=/^quote-(.+)-(\d+)$/.exec(row.id);
      if(quote)assert(toolingSheets[quote[1]],row.id);
      const expectedAmount=quote?cell(toolingSheets[quote[1]],'AD'+quote[2]):row.id==='AME-3PGA-001'?controls(expected)[1]:
        expected.find(item=>item.label===row.cells[1])?.inside;
      assert.equal(typeof expectedAmount,'number',row.id);
      checkMoney(row.cells[4],expectedAmount,0.005001);
      checkMoney(row.cells[5],expectedAmount,0.005001);
    }
    await page.locator('[name=assetSupplier]').selectOption('SUP_20');
    await page.locator('#fin-asset-search-submit').click();
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('assetSupplier')==='SUP_20'&&document.querySelectorAll('tbody tr').length===2);
    await openToolingQuote(page);
    await page.locator('#fin-tooling-bom').click();
    await page.locator('#fin-open-quoted-tooling').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('market'),'sgl_all');
    await back.click();await page.locator('#fin-tooling-bom').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('product'),'single_buckle');
    await page.goto(url+'&view=cash');await cash.waitFor();
    await capture(page,'investment-cash-'+width);
    for(const row of expected){
      const payment=cash.locator('#investment-flow-'+row.product+'-payment');
      const recovery=cash.locator('#investment-flow-'+row.product+'-recovery');
      checkMoney(await payment.innerText(),row.payment,0.005001);
      checkMoney(await recovery.innerText(),row.recovery,0.005001);
      checkMoney(await cash.locator('#investment-flow-'+row.product+'-quote-net').innerText(),-row.net,0.005001);
      assert.equal(await cash.locator('#investment-flow-'+row.product+'-received').innerText(),'To collect');
      if(row.product==='outboard'){
        await payment.click();await cashSource.waitFor();
        const contents=await cashSource.innerText();
        assert(contents.includes(row.sheet+'!D342')&&contents.includes('Year 0'));
        await region(page,'Investment cash record links').getByRole('link',{name:/3PGA/}).click();await record.waitFor();
        await back.click();await cashSource.waitFor();
        await back.click();await cash.waitFor();
        await recovery.click();await cashSource.waitFor();
        assert((await cashSource.innerText()).includes(row.sheet+'!E342'));
        await page.reload();await cashSource.waitFor();
        await back.click();await cash.waitFor();
      }
    }
    await filter(page,'period').selectOption('year-2020');
    await cash.locator('#investment-flow-outboard-quote-net').getByText('0.00',{exact:true}).waitFor();
    assert.equal(await cash.locator('#investment-flow-outboard-payment').count(),0);
    assert.equal(await cash.locator('#investment-flow-outboard-recovery').count(),0);
    await cash.locator('#investment-flow-outboard-quote-net').click();await cashSource.waitFor();
    assert.match(await cashSource.innerText(),/Financials RO Ret_SPR4!F342/);
    await capture(page,'investment-zero-'+width);
    await page.goto(url.replace(run.version,run.original));await allocation.waitFor();
    await page.getByText(/Original quoted payments less recorded investment · 1,280,000\.00 CNY/).waitFor();
    assert.equal((await values(page).allTextContents())[0],'5,497,000.00');
    await page.goto(finance+'/investment?version='+run.cash);
    await page.getByRole('heading',{name:'Investment forecast unavailable'}).waitFor();
    await noOverflow();assert.deepEqual(errors,[]);
    await context.close();
    console.log(theme,width,'4 product allocations, 20 register records, 4 payments, 4 recoveries, quote cash zero and version gap');
  }

  if(isolated){
    for(const [account,version] of [[run.reader,run.version],[admin,run.frozen]]){
      const context=await open(1440,'light',account),page=await context.newPage();
      await openToolingQuote(page,version);
      assert.equal(await page.locator('#fin-book-tooling,#fin-edit-asset,#fin-impact-form').count(),0);
      if(version===run.frozen)assert.match(await page.locator('.fin-scope').innerText(),/Frozen version/);
      await context.close();
    }
    const context=await open(),page=await context.newPage(),form=page.locator('#fin-impact-form'),record=source(page);
    async function save(revision,verify){
      const request=page.waitForResponse(response=>response.url().includes('/preview?view=panel'));
      await page.getByRole('button',{name:'Preview Change',exact:true}).click();
      const response=await request;
      assert.equal(response.status(),200,await response.text());
      const preview=await response.json();
      assert.equal(preview.persisted,false);
      assert.equal(preview.revision,revision);
      verify(preview);
      const write=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
      await page.getByRole('button',{name:'Save Draft',exact:true}).click();
      const saved=await write;
      assert.equal(saved.status(),200,await saved.text());
      assert.equal((await saved.json()).calculationSha256,preview.calculationSha256);
    }
    await openToolingQuote(page);
    await page.locator('#fin-book-tooling').click();
    assert.equal(await form.locator('[name=life]').inputValue(),'7.2');
    assert.equal(await form.locator('[name=estimate-amount]').inputValue(),'120000.00');
    await form.locator('[name=me]').fill('CASE-001 isolated tooling specification');
    await form.locator('[name=basis]').fill('Single buckle quote allocation');
    await save(1,preview=>{
      const values=preview.comparison.products.single_buckle.periodic;
      assert.equal(values[0].cash_flow.delta.displayValue,'0.00');
      assert.deepEqual(values.slice(1,9).map(row=>row.depreciation.delta.displayValue),
        [...Array(7).fill('16666.67'),'3333.33']);
      const unrounded=values.slice(1,9).reduce((total,row)=>total+Number(row.depreciation.delta.value),0);
      assert(Math.abs(unrounded-sourceQuote)<0.005);
      assert.equal(values[9].depreciation.delta.displayValue,'0.00');
    });
    await record.getByText('Straight-line · 7.2 years from service',{exact:true}).waitFor();
    await page.reload();await record.getByText('Straight-line · 7.2 years from service',{exact:true}).waitFor();
    const registeredUrl=page.url();
    await capture(page,'investment-registered-tooling');
    await page.goto(url);await region(page,'Investment allocation by product').waitFor();
    assert.deepEqual(await values(page).allTextContents(),['6,777,000.00','3,370,000.00','3,407,000.00','2,383,000.00']);
    await page.goto(registeredUrl);await record.waitFor();
    await page.locator('#fin-asset-agreement').click();
    for(const [name,value] of Object.entries({'agreement-id':'CASE08-RECEIPT-REHEARSAL',title:'Isolated customer compensation',
      reference:'CASE-001 isolated compensation agreement','agreement-amount':'130000'}))
      await form.locator('[name='+name+']').fill(value);
    await form.locator('[name=receipt-period]').selectOption('year-2019');
    await form.getByRole('button',{name:'Add actual receipt',exact:true}).click();
    await form.locator('[name=schedule-period]').selectOption('year-2019');
    for(const [name,value] of Object.entries({'schedule-id':'ISOLATED-RECEIPT','schedule-amount':'50000',
      'schedule-date':'2019-12-01','schedule-reference':'CASE-001 isolated remittance'}))
      await form.locator('[name='+name+']').fill(value);
    await save(2,preview=>{
      const index=preview.candidate.periods.indexOf('year-2019');
      assert.equal(preview.comparison.products.single_buckle.periodic[index].capital_actual_receipts.delta.displayValue,'50000.00');
    });
    await record.getByText('CASE-001 isolated remittance',{exact:true}).waitFor();
    await page.reload();await record.getByText('CASE-001 isolated remittance',{exact:true}).waitFor();
    await page.goto(url+'&view=cash&period=year-2019&product=single_buckle');
    const cash=region(page,'Investment payments by product');
    assert.equal(await cash.locator('#investment-flow-single_buckle-recovery').innerText(),'130,000.00');
    await cash.locator('#investment-flow-single_buckle-received').click();
    await region(page,'Investment cash record links').getByText('50,000.00',{exact:true}).waitFor();
    await capture(page,'investment-receipt-detail');
    await context.close();
    console.log('7.2-year tooling registration and actual customer receipt saved in isolation; quote, coverage and settlement remain separate.');
  }
  console.log('Maximum raw allocation difference:',maxDifference.toFixed(6),'CNY; maximum raw quote cash difference:',maxCashDifference.toFixed(6),'CNY');
}finally{await browser.close();}
