import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';

const run=JSON.parse(await readFile(process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json','utf8'));
const admin=JSON.parse(await readFile(run.credentials,'utf8'));
const design=await readFile('docs/validation/project-finance/CASE-001/设计审核/财务工作台交互审核稿.html','utf8');
const expected=JSON.parse(design.match(/class="fr-data">([^<]+)<\/script>/)[1]);
const isolated=process.argv.includes('--write-check');
assert(!isolated||(run.isolated===true&&run.port!==18755&&run.reader&&run.frozen),
  'Write checks need an isolated project copy, a frozen forecast and a finance reader.');
const base='http://127.0.0.1:'+run.port,finance=base+'/projects/'+run.project+'/finance',url=finance+'/engineering?version='+run.original;
const sample=url+'&engineeringPackage=pm-2&product=outboard';
const evidence=process.env.FINANCE_ENGINEERING_EVIDENCE;
const modules=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(modules,'playwright/package.json'))('playwright');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--no-proxy-server']});
const capture=(page,file)=>evidence?page.screenshot({path:join(evidence,file+'.png'),animations:'disabled',
  fullPage:page.viewportSize().width===390}):undefined;
const number=text=>Number(text.replaceAll(',','').split(' ')[0]);
const numeric=(text,value)=>assert(Math.abs(number(text)-value)<0.005001,text+' versus '+value);
const open=async(width=1440,theme='light',account=admin)=>{
  const context=await browser.newContext({viewport:{width,height:963},colorScheme:theme});
  const auth=await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(auth.status(),200);
  return context;
};

try{
 if(evidence)await mkdir(evidence,{recursive:true});
 for(const [width,theme] of [[1440,'light'],[390,'dark']]){
  const context=await open(width,theme),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const summary=page.getByLabel('Engineering summary');
  const overview=page.getByRole('region',{name:'Engineering work packages',exact:true});
  const details=page.getByRole('region',{name:'Work package period records',exact:true});
  const hours=page.getByRole('region',{name:'Validation hours by specification',exact:true});
  const roles=page.getByRole('region',{name:'Validation roles and source cells',exact:true});
  const record=page.locator('#fin-development-source');
  const back=page.locator('.fin-back');
  const input=key=>page.locator('#fin-filter-'+key);
  const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  await page.goto(finance+'?version='+run.original);
  await page.locator('#module-engineering').click();await overview.waitFor();
  assert.deepEqual(await summary.locator('.fin-value').allTextContents(),['1,100','220,000.00','117,380.00','337,380.00']);
  assert.equal(await page.locator('#fin-development-new').count(),0);
  await noOverflow();await capture(page,'engineering-overview-'+width);
  for(const item of expected.pm){
    const link=overview.locator('#engineering-package-pm-'+item.row);
    assert.equal(await link.innerText(),item.spec.trim().replace(/\s+/g,' '));
    const cells=await link.locator('xpath=ancestor::tr').locator('td').allTextContents();
    assert.equal(number(cells[0]),item.hours);
    assert.deepEqual(cells.slice(1,2),['200.00 CNY']);
    [item.labor,item.travel,item.total].forEach((value,i)=>numeric(cells[i+2],value));
    assert.equal(cells[5],'Awaiting actuals');
    await link.click();await details.waitFor();
    const rows=await details.locator('tbody tr').evaluateAll(nodes=>nodes.map(row=>[...row.cells].map(cell=>cell.innerText)));
    assert.deepEqual(await details.locator('tbody a').evaluateAll(links=>links.map(link=>
      new URL(link.href).searchParams.get('period'))),['year-0','year-2019']);
    for(const row of rows){
      assert.equal(number(row[1]),item.hours/2);
      [200,item.labor/2,item.travel/2,item.total/2].forEach((value,i)=>numeric(row[i+2],value));
      assert.match(row[6],/evidence to collect/);
    }
    if(item.row===2){
      await details.getByRole('link',{name:'2019',exact:true}).click();await record.waitFor();
      assert.match(await record.innerText(),/PM!D2:G2.*100 h.*200 CNY\/h/s);
      assert.match(await record.innerText(),/Occurrence evidence\s+To collect/);
      assert.equal(new URL(page.url()).searchParams.get('version'),run.original);
      assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
      await page.reload();await record.waitFor();await noOverflow();
      await back.click();await details.waitFor();
      assert.equal(await details.locator('tbody tr').count(),2);
    }
    await back.click();await overview.waitFor();
    await page.waitForFunction(id=>document.activeElement?.id===id,'engineering-package-pm-'+item.row);
  }
  await input('period').selectOption('year-2019');await overview.waitFor();
  assert.deepEqual(await summary.locator('.fin-value').allTextContents(),['550','110,000.00','58,690.00','168,690.00']);
  await input('product').selectOption('outboard');await overview.waitFor();
  assert.equal(await overview.locator('tbody tr').count(),2);
  assert.equal(await summary.locator('.fin-value').first().innerText(),'200');
  await input('product').selectOption('');
  await page.locator('#fin-eng-validation-hours').click();await hours.waitFor();
  assert.equal(await hours.locator('tbody tr').count(),6);
  await capture(page,'engineering-validation-'+width);
  for(const item of expected.tests){
    const link=hours.locator('#engineering-spec-'+item.row),cells=await link.locator('xpath=ancestor::tr').locator('td').allTextContents();
    const sum=values=>values.reduce((a,b)=>a+b,0);
    const totals=[item.euHours,sum(item.cnDVRoles),item.pvHours];
    for(const [i,value] of totals.entries()){
      if(item.row===14&&i===2)assert.match(cells[i],/Incomplete/);
      else assert.equal(number(cells[i]),value);
    }
    await link.click();await roles.waitFor();
    const values=await roles.locator('tbody tr').evaluateAll(list=>list.map(row=>[row.cells[2].innerText,row.cells[3].innerText]));
    const expectedHours=[...item.euRoles,...item.cnDVRoles,...item.cnPVRoles];
    const refs=['N','O','P','Q','R','S','Z','AA'].map(col=>'DV cost!'+col+item.row)
      .concat(['P','Q','R'].map(col=>'PV cost!'+col+item.row));
    assert.equal(values.length,11);
    for(let index=0;index<values.length;index++){
      assert.equal(values[index][1],refs[index]);
      if(item.row===14&&index===8)assert.equal(values[index][0],'Not recorded');
      else assert.equal(number(values[index][0]),expectedHours[index]);
      if(item.row===14&&index>8)assert.match(values[index][0],/Formula result/);
    }
    if(item.row===14){
      await capture(page,'engineering-missing-hours-'+width);
      await page.locator('#engineering-validation-cost-china-pv').click();
      await record.waitFor();
      assert.match(await record.innerText(),/PV cost!.*14/);
      await back.click();await roles.waitFor();
    }
    await back.click();await hours.waitFor();
  }
  await page.goto(url+'&engineeringView=records&period=year-2019&displayCurrency=USD');
  await page.getByRole('heading',{name:'Engineering cost records & financials'}).waitFor();
  assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
  assert.equal(await page.locator('#fin-development-combine').count(),1);
  await page.goto(finance+'/engineering?version='+run.cash);
  await page.getByRole('heading',{name:'Engineering forecast unavailable'}).waitFor();
  await noOverflow();assert.deepEqual(errors,[]);
  console.log(theme,width,'6 PM packages, 12 period records, 66 validation role cells, 1 blank AE, 2 cached zeros, cross-module links and filters');
  await context.close();
 }

 if(isolated){
  const frozenContext=await open(),frozenPage=await frozenContext.newPage();
  await frozenPage.goto(sample.replace(run.original,run.frozen));
  await frozenPage.getByRole('region',{name:'Work package period records'}).getByRole('link',{name:'2019',exact:true}).click();
  await frozenPage.locator('#fin-development-source').waitFor();
  assert.match(await frozenPage.locator('.fin-scope').innerText(),/2019 · CNY · Frozen version/);
  await frozenPage.goto(frozenPage.url().replace(/\/engineering\/([^/?]+)/,'/engineering/edit-$1'));
  await frozenPage.locator('#fin-development-source').waitFor();
  assert.equal(await frozenPage.locator('#fin-development-edit,#fin-development-actual,#fin-impact-form').count(),0);
  await frozenContext.close();
  for(const account of [run.reader,admin]){
    const context=await open(1440,'light',account),page=await context.newPage();
    await page.goto(sample);
    await page.getByRole('region',{name:'Work package period records'}).getByRole('link',{name:'2019',exact:true}).click();
    const record=page.locator('#fin-development-source');
    await record.waitFor();
    if(account===run.reader){
      assert.equal(await page.locator('#fin-development-edit,#fin-development-actual,#fin-impact-form').count(),0);
      await page.goto(url+'&engineeringView=validation-hours');
      await page.getByText('No verified workbook hours are available',{exact:false}).waitFor();
    }else{
      const testSave=async(expectedDelta,revision)=>{
        const candidate=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
        await page.getByRole('button',{name:'Preview Change',exact:true}).click();
        const response=await candidate;
        assert.equal(response.status(),200,await response.text());
        const preview=await response.json();
        assert.equal(preview.persisted,false);
        assert.equal(preview.revision,revision);
        if(expectedDelta!==null){
          const index=preview.candidate.periods.indexOf('year-2019');
          assert.equal(Number(preview.comparison.products.outboard.periodic[index].development_gross.delta.value),expectedDelta);
        }
        const write=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
        await page.getByRole('button',{name:'Save Draft',exact:true}).click();
        const saved=await write;
        assert.equal(saved.status(),200,await saved.text());
      };
      await page.locator('#fin-development-edit').click();
      await page.locator('#fin-impact-form [name=quantity]').fill('110');
      await testSave(2000,127);
      await record.getByText('110 h',{exact:true}).waitFor();
      await page.reload();await record.getByText('110 h',{exact:true}).waitFor();
      assert.match(await record.innerText(),/Expected payable\s+31781\.67 CNY/);
      await page.locator('#fin-development-actual').click();
      for(const [key,value] of Object.entries({'incurred-amount':'25000','incurred-date':'2019-06-01','incurred-reference':'CASE-001 isolated occurrence evidence'})){
        await page.locator('#fin-impact-form [name='+key+']').fill(value);
      }
      await testSave(null,128);
      await record.getByText('CASE-001 isolated occurrence evidence',{exact:true}).waitFor();
      await page.reload();await record.getByText('CASE-001 isolated occurrence evidence',{exact:true}).waitFor();
      assert.match(await record.innerText(),/25000(?:\.00)? CNY/);
      assert.match(await record.innerText(),/Payment evidence\s+To collect/);
      await capture(page,'engineering-isolated-actual');
    }
    await context.close();
  }
  console.log('Isolated engineering forecast and execution evidence saves verified; finance reader and frozen forecast have no edit controls.');
 }
}finally{await browser.close();}
