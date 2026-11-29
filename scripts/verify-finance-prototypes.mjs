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
const url=finance+'/prototypes?version='+run.original;
const workbook=new CqaWorkbook(await readFile(process.env.FINANCE_SAMPLE_WORKBOOK??
  join(homedir(),'Downloads','财务模块验证模板_001_后排安全带.xlsx')));
const cell=(sheet,address)=>workbook.cell(sheet,address);
const numericCell=(sheet,address)=>{
  const entry=cell(sheet,address);
  assert.equal(entry.state,'number',sheet+'!'+address);
  return Number(entry.value);
};
const divisor=Number(cell('PM','I4').formula.match(/\/([\d.]+)$/)[1]);
const rate=numericCell('Input','C9'),quoteValue=(row,column)=>numericCell('DV cost',column+row);
const expected=Array.from({length:6},(_,index)=>{
  const row=index+9,rush=quoteValue(row,'U'),inspection=quoteValue(row,'Y'),freight=quoteValue(row,'AD');
  return {row,spec:cell('DV cost','J'+row).value,rush,inspection,freight,converted:rush/divisor*rate+inspection+freight};
});
const totals=rows=>['converted','rush','inspection','freight'].map(key=>rows.reduce((sum,row)=>sum+row[key],0));
const amount=text=>Number(text.trim().split(' ')[0].replaceAll(',',''));
let maxDifference=0;
const equalsMoney=(text,expected)=>{
  const delta=Math.abs(amount(text)-expected);
  assert(delta<0.005001,text+' versus '+expected);
  maxDifference=Math.max(maxDifference,delta);
};
const evidence=process.env.FINANCE_SAMPLE_EVIDENCE;
const modules=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(modules,'playwright/package.json'))('playwright');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--no-proxy-server']});
const capture=(page,file)=>evidence?page.screenshot({path:join(evidence,file+'.png'),animations:'disabled',
  fullPage:page.viewportSize().width===390}):undefined;
const open=async(width=1440,theme='light',account=admin)=>{
  const context=await browser.newContext({viewport:{width,height:963},colorScheme:theme,hasTouch:width===390});
  const auth=await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(auth.status(),200);
  return context;
};
const quotes=page=>page.getByRole('region',{name:'Prototype quote packages'});
const periods=page=>page.getByRole('region',{name:'Prototype period cost records'});
const source=page=>page.locator('#fin-development-source');
const normalPath=async(page,version=run.original,kind='Europe rush samples')=>{
  await page.goto(url.replace(run.original,version)+'&prototypeGroup=dv-9&period=year-2019&product=outboard');
  await periods(page).getByRole('link',{name:kind,exact:true}).click();
  await source(page).waitFor();
};
const statusSelector='#fin-development-edit,#fin-development-actual,#fin-impact-form';

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']]){
    const context=await open(width,theme),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const overview=quotes(page),details=periods(page),record=source(page),back=page.locator('.fin-back');
    const cards=page.getByLabel('Prototype summary').locator('.fin-value');
    const delivery=page.getByRole('region',{name:'Prototype delivery and evidence'});
    const filter=key=>page.locator('#fin-filter-'+key);
    const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    const verifyCards=async expected=>{
      const values=await cards.allTextContents();
      assert.equal(values.length,expected.length);
      expected.forEach((value,i)=>equalsMoney(values[i],value));
    };
    await page.goto(finance+'?version='+run.original);
    await page.locator('#module-prototypes').click();
    await overview.waitFor();
    await verifyCards(totals(expected));
    assert.equal(await page.locator('#fin-development-new').count(),0);
    assert.equal(await page.locator('#fin-filter-version').isVisible(),false);
    assert.equal(await overview.locator('tbody tr').count(),6);
    await noOverflow();
    await capture(page,'prototype-overview-'+width);
    if(width===390){
      const scroll=await overview.evaluate(node=>{node.scrollLeft=250;return node.scrollLeft;});
      assert(scroll>0);
      await overview.evaluate(node=>node.scrollLeft=0);
    }
    for(const spec of expected){
      const packageLink=overview.locator('#prototype-group-dv-'+spec.row);
      assert.equal(await packageLink.innerText(),spec.spec);
      const cells=await packageLink.locator('xpath=ancestor::tr').locator('td').allTextContents();
      [spec.rush,spec.inspection,spec.freight,spec.converted].forEach((value,i)=>equalsMoney(cells[i],value));
      assert.equal(cells[4],'Quote package');
      await packageLink.click();
      await details.waitFor();
      const rows=await details.locator('tbody tr').evaluateAll(nodes=>nodes.map(row=>({
        period:new URL(row.querySelector('a').href).searchParams.get('period'),
        values:[...row.cells].map(cell=>cell.innerText)
      })));
      assert.deepEqual(rows.map(row=>row.period),['year-0','year-0','year-2019','year-2019']);
      for(const [index,row] of rows.entries()){
        const eu=index%2===0,values=row.values;
        assert.match(values[2],new RegExp(eu?'^DV cost!U'+spec.row:'^DV cost!Y'+spec.row+' \\+ AD'+spec.row+'$'));
        assert.equal(values[3],'1 package');
        equalsMoney(values[4],eu?spec.rush/divisor/2:(spec.inspection+spec.freight)/2);
        assert(values[4].endsWith(eu?' EUR':' CNY'));
        assert.equal(values[5],'To collect');
      }
      const coverage=page.locator('[id^=prototype-dv-]');
      assert.deepEqual(await coverage.allTextContents(),['Year 0 · DV cost!M'+spec.row,'2019 · DV cost!M'+spec.row]);
      if(spec.row===9){
        await capture(page,'prototype-package-'+width);
        await coverage.last().click();
        await record.waitFor();
        assert.match(await record.innerText(),/DV cost!M9/);
        assert.equal(new URL(page.url()).searchParams.get('prototypeGroup'),null);
        await back.click();await details.waitFor();
        await details.getByRole('link',{name:'Europe rush samples',exact:true}).last().click();
        await record.waitFor();
        const contents=await record.innerText();
        assert.match(contents,/DV cost!U9/);
        assert.match(contents,/Forecast basis\s+1 quote package/);
        assert.match(contents,/Planned pieces\s+To collect/);
        assert.match(contents,/Converted forecast\s+8812\.36 CNY/);
        assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
        await page.reload();await record.waitFor();await noOverflow();
        await back.click();await details.waitFor();
        assert.equal(await details.locator('tbody tr').count(),4);
      }
      await back.click();await overview.waitFor();
      await page.waitForFunction(id=>document.activeElement?.id===id,'prototype-group-dv-'+spec.row);
    }
    await filter('period').selectOption('year-2019');
    await overview.waitFor();
    await verifyCards(totals(expected).map(value=>value/2));
    await filter('product').selectOption('outboard');
    await overview.waitFor();
    await verifyCards(totals(expected.slice(0,2)).map(value=>value/2));
    assert.equal(await overview.locator('tbody tr').count(),2);
    await page.locator('#fin-prototype-delivery').click();await delivery.waitFor();
    assert.equal(await delivery.locator('tbody tr').count(),2);
    assert((await delivery.locator('td').allTextContents()).every(value=>value==='To collect'));
    await capture(page,'prototype-delivery-'+width);
    await delivery.locator('#prototype-group-dv-9').click();await details.waitFor();
    assert.equal(await details.locator('tbody tr').count(),2);
    await back.click();await delivery.waitFor();
    await filter('period').selectOption('year-2020');
    await page.getByText('No prototype packages or batches are recorded for this scope.').waitFor();
    await page.locator('#fin-prototype-quotes').click();
    await page.getByText('No prototype forecast is recorded for this scope.',{exact:false}).waitFor();
    assert.deepEqual(await cards.allTextContents(),['—']);
    await page.goto(url+'&prototypeView=records&period=year-2019&displayCurrency=USD');
    await page.getByRole('heading',{name:'Prototype cost records & financials'}).waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
    assert.equal(await page.locator('#fin-development-new').count(),1);
    assert.equal(await page.locator('#fin-development-combine').count(),1);
    await normalPath(page);
    const direct=page.url();
    await page.goto(direct);await record.waitFor();
    await back.click();await details.waitFor();
    assert.equal(await details.locator('tbody tr').count(),2);
    await page.goto(finance+'/prototypes?version='+run.cash);
    await page.getByRole('heading',{name:'Prototype forecast unavailable'}).waitFor();
    await noOverflow();assert.deepEqual(errors,[]);
    await context.close();
    console.log(theme,width,'6 quote groups, 24 planned records, 12 DV coverage links, source/return, empty period and missing delivery evidence');
  }

  if(isolated){
    for(const [account,version] of [[run.reader,run.original],[admin,run.frozen]]){
      const context=await open(1440,'light',account),page=await context.newPage();
      await normalPath(page,version);
      if(version===run.frozen)assert.match(await page.locator('.fin-scope').innerText(),/Frozen version/);
      await page.goto(page.url().replace(/\/prototypes\/([^/?]+)/,'/prototypes/edit-$1'));
      await source(page).waitFor();
      assert.equal(await page.locator(statusSelector).count(),0);
      await context.close();
    }
    const context=await open(),page=await context.newPage(),record=source(page);
    await normalPath(page,run.original,'China samples / performance check & shipping');
    const testSave=async(revision,plannedDelta)=>{
      const candidate=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
      await page.getByRole('button',{name:'Preview Change',exact:true}).click();
      const response=await candidate;
      assert.equal(response.status(),200,await response.text());
      const preview=await response.json();
      assert.equal(preview.persisted,false);
      assert.equal(preview.revision,revision);
      if(plannedDelta!==null){
        const index=preview.candidate.periods.indexOf('year-2019');
        assert.equal(Number(preview.comparison.products.outboard.periodic[index].development_gross.delta.value),plannedDelta);
      }
      const write=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
      await page.getByRole('button',{name:'Save Draft',exact:true}).click();
      const saved=await write;
      assert.equal(saved.status(),200,await saved.text());
      assert.equal((await saved.json()).calculationSha256,preview.calculationSha256);
    };
    await page.locator('#fin-development-edit').click();
    const form=page.locator('#fin-impact-form');
    assert.equal(await form.getByLabel('Quote packages').inputValue(),'1');
    await form.locator('[name="component:processing"]').fill('5100');
    await testSave(127,100);
    await record.getByText('6100.00 CNY',{exact:true}).waitFor();
    await page.reload();await record.getByText('6100.00 CNY',{exact:true}).waitFor();
    await page.locator('#fin-development-actual').click();
    for(const [key,value] of Object.entries({'incurred-amount':'6100','incurred-date':'2019-11-01','incurred-reference':'Isolated sample cost',
      'payment-amount':'5800','payment-date':'2019-12-01','payment-reference':'Isolated sample payment'})){
      await form.locator('[name='+key+']').fill(value);
    }
    await testSave(128,null);
    await record.getByText('Isolated sample payment',{exact:true}).waitFor();
    await page.reload();await record.getByText('Isolated sample payment',{exact:true}).waitFor();
    assert.match(await record.innerText(),/Delivery \/ acceptance evidence\s+To collect[\s\S]+Payment evidence\s+Recorded/);
    await capture(page,'prototype-isolated-payment');
    await page.goto(url+'&prototypeView=delivery&period=year-2019&product=outboard');
    await page.getByRole('region',{name:'Prototype delivery and evidence'}).locator('tbody tr').first().getByText('Partial evidence').waitFor();
    await context.close();
    console.log('Isolated forecast and payment saves persist after refresh; delivery stays unconfirmed; reader and frozen records are read-only.');
  }
  console.log('Maximum absolute difference against unrounded workbook values:',maxDifference.toFixed(6));
}finally{await browser.close();}
