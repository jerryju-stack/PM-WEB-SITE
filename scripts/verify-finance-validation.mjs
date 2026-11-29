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
const url=finance+'/validation?version='+run.original;
const workbook=new CqaWorkbook(await readFile(process.env.FINANCE_VALIDATION_WORKBOOK??
  join(homedir(),'Downloads','财务模块验证模板_001_后排安全带.xlsx')));
const cell=(sheet,address)=>workbook.cell(sheet,address);
const numeric=(sheet,address)=>{
  const entry=cell(sheet,address);
  assert(['number','blank'].includes(entry.state),sheet+'!'+address);
  return entry.state==='number'?Number(entry.value):null;
};
const divisor=Number(cell('PM','I4').formula.match(/\/([\d.]+)$/)[1]),rate=numeric('Input','C9');
const phases=['europe-dv','china-dv','china-pv'];
const expected=Array.from({length:6},(_,index)=>{
  const row=index+9,dv=col=>numeric('DV cost',col+row),pv=col=>numeric('PV cost',col+row);
  const amounts=[dv('X')-dv('U'),dv('AE')-dv('Y')-dv('AD'),pv('Y')];
  const costs={
    'europe-dv':Object.fromEntries(['M','T','V','W'].filter(col=>dv(col)!==null).map(col=>['DV cost!'+col+row,dv(col)/divisor/2])),
    'china-dv':{['DV cost!AB'+row+':AC'+row]:(dv('AB')+dv('AC'))/2},
    'china-pv':{['PV cost!O'+row]:pv('O')/2,['PV cost!Y'+row+' - O'+row]:(pv('Y')-pv('O'))/2}
  };
  const certifications=[...['V','W','X','U'].map(col=>[pv(col),'PV cost!'+col+row]),[dv('W'),'DV cost!W'+row]];
  assert(!/\b[VWX]\$?\d+/.test(cell('PV cost','Y'+row).formula));
  return {row,spec:cell('DV cost','J'+row).value,amounts,total:amounts[0]/divisor*rate+amounts[1]+amounts[2],costs,certifications,pvTravel:pv('T')};
});
const totals=items=>[items.reduce((sum,item)=>sum+item.total,0),...phases.map((_,i)=>items.reduce((sum,item)=>sum+item.amounts[i],0))];
const amount=text=>Number(text.trim().split(' ')[0].replaceAll(',',''));
let maxDifference=0;
function equalsMoney(text,wanted){
  const difference=Math.abs(amount(text)-wanted);
  assert(difference<0.005001,text+' versus '+wanted);
  maxDifference=Math.max(maxDifference,difference);
}
const evidence=process.env.FINANCE_VALIDATION_EVIDENCE;
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--no-proxy-server']});
const capture=(page,name)=>evidence?page.screenshot({path:join(evidence,name+'.png'),animations:'disabled',fullPage:page.viewportSize().width===390}):undefined;
async function open(width=1440,theme='light',account=admin){
  const context=await browser.newContext({viewport:{width,height:963},colorScheme:theme,hasTouch:width===390});
  const auth=await context.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(auth.status(),200);
  return context;
}
const tabular=(page,name)=>page.getByRole('region',{name,exact:true});
const source=page=>page.locator('#fin-development-source');
async function fixturePath(page,version=run.original){
  await page.goto(url.replace(run.original,version)+'&validationGroup=dv-9&validationPhase=china-pv&period=year-2019&product=outboard');
  await tabular(page,'Validation period cost records').getByRole('link',{name:'PV test fixture',exact:true}).click();
  await source(page).waitFor();
}

try{
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']]){
    const context=await open(width,theme),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const overview=tabular(page,'Validation test packages'),details=tabular(page,'Validation period cost records');
    const coverage=tabular(page,'Certification coverage by specification'),certs=tabular(page,'Certification quote sources');
    const record=source(page),back=page.locator('.fin-back'),filter=key=>page.locator('#fin-filter-'+key);
    const cards=page.getByLabel('Validation summary').locator('.fin-value');
    const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    async function verifyCards(wanted){
      const values=await cards.allTextContents();
      assert.equal(values.length,wanted.length);
      wanted.forEach((value,i)=>equalsMoney(values[i],value));
    }

    await page.goto(finance+'?version='+run.original);
    await page.locator('#module-validation').click();
    await overview.waitFor();
    await verifyCards(totals(expected));
    assert.equal(await overview.locator('tbody tr').count(),6);
    assert.equal(await page.locator('#fin-development-new').count(),0);
    assert.equal(await filter('version').isVisible(),false);
    await noOverflow();await capture(page,'validation-overview-'+width);
    if(width===390){
      assert(await overview.evaluate(node=>{node.scrollLeft=250;return node.scrollLeft;})>0);
      await overview.evaluate(node=>node.scrollLeft=0);
    }
    for(const spec of expected){
      const groupLink=overview.locator('#validation-package-dv-'+spec.row);
      assert.equal(await groupLink.innerText(),spec.spec);
      const cells=await groupLink.locator('xpath=ancestor::tr').locator('td').allTextContents();
      [...spec.amounts,spec.total].forEach((value,i)=>equalsMoney(cells[i],value));
      assert.equal(cells[4],'To collect');
      for(const phase of phases){
        const phaseLink=overview.locator('#validation-phase-dv-'+spec.row+'-'+phase);
        await phaseLink.click();await details.waitFor();
        const rows=await details.locator('tbody tr').evaluateAll(nodes=>nodes.map(row=>({
          period:new URL(row.querySelector('a').href).searchParams.get('period'),values:[...row.cells].map(cell=>cell.innerText)
        })));
        const expectedParts=spec.costs[phase],count=Object.keys(expectedParts).length;
        assert.equal(rows.length,2*count);
        for(const [index,key] of ['year-0','year-2019'].entries()){
          const scope=rows.slice(index*count,(index+1)*count);
          assert.equal(new Set(scope.map(row=>row.period)).size,1);
          assert.equal(scope[0].period,key);
          assert.deepEqual(scope.map(row=>row.values[3].split('；')[0]).sort(),Object.keys(expectedParts).sort());
          for(const {values} of scope){
            equalsMoney(values[4],expectedParts[values[3].split('；')[0]]);
            assert(values[4].endsWith(phase==='europe-dv'?' EUR':' CNY'));
            assert.equal(values[5],'To collect');
          }
        }
        if(spec.row===9&&phase==='europe-dv'){
          await capture(page,'validation-phase-'+width);
          await details.getByRole('link',{name:'DV testing package with samples & fixtures',exact:true}).last().click();
          await record.waitFor();
          assert.match(await record.innerText(),/DV cost!M9/);
          assert.match(await record.innerText(),/Converted forecast\s+202684\.27 CNY/);
          assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
          await page.reload();await record.waitFor();await noOverflow();
          await back.click();await details.waitFor();
          assert.equal(await details.locator('tbody tr').count(),8);
        }
        if(spec.row===10&&phase==='china-pv'){
          await page.getByText(/PV cost!T10 · Not quoted/).waitFor();
          await page.getByRole('link',{name:'Separately quoted samples'}).click();
          await tabular(page,'Prototype period cost records').waitFor();
          assert.equal(new URL(page.url()).searchParams.get('validationGroup'),null);
          await back.click();await details.waitFor();
        }
        await back.click();await overview.waitFor();
        await page.waitForFunction(id=>document.activeElement?.id===id,'validation-phase-dv-'+spec.row+'-'+phase);
      }
    }
    await filter('period').selectOption('year-2019');
    await overview.waitFor();await verifyCards(totals(expected).map(value=>value/2));
    await filter('product').selectOption('outboard');
    await overview.waitFor();await verifyCards(totals(expected.slice(0,2)).map(value=>value/2));
    assert.equal(await overview.locator('tbody tr').count(),2);
    await filter('product').selectOption('');
    await page.locator('#fin-validation-coverage').click();await coverage.waitFor();
    assert.equal(await filter('period').count(),0);
    assert.match(await page.locator('.fin-scope').innerText(),/Full workbook quote/);
    assert.equal(await coverage.locator('tbody tr').count(),6);
    await capture(page,'validation-coverage-'+width);
    for(const spec of expected){
      const link=coverage.locator('#validation-cert-dv-'+spec.row);
      const values=await link.locator('xpath=ancestor::tr').locator('td').allTextContents();
      spec.certifications.slice(0,3).forEach(([value],index)=>equalsMoney(values[index],value));
      await link.click();await certs.waitFor();
      const rows=await certs.locator('tbody tr').evaluateAll(nodes=>nodes.map(row=>[...row.cells].map(cell=>cell.innerText)));
      assert.equal(rows.length,5);
      for(const [index,[value,reference]] of spec.certifications.entries()){
        assert.equal(rows[index][2],reference);
        if(value===null)assert.equal(rows[index][1],'Not quoted');
        else equalsMoney(rows[index][1],value);
        assert.equal(rows[index][4],'To collect');
      }
      if(spec.row===14)await capture(page,'validation-certificate-detail-'+width);
      if(spec.row===9){
        await page.getByRole('link',{name:'China PV cost records'}).click();await details.waitFor();
        assert.equal(await details.locator('tbody tr').count(),2);
        await back.click();await certs.waitFor();
      }
      await back.click();await coverage.waitFor();
    }
    await page.locator('#fin-validation-packages').click();await overview.waitFor();
    await filter('period').selectOption('year-2020');
    await page.getByText('No validation forecast is recorded for this scope.',{exact:false}).waitFor();
    assert((await cards.allTextContents()).every(value=>value==='—'));
    await page.goto(url+'&validationView=records&period=year-2019&displayCurrency=USD');
    await page.getByRole('heading',{name:'Validation cost records & financials'}).waitFor();
    assert.match(await page.locator('.fin-scope').innerText(),/2019 · CNY · Draft forecast/);
    assert.equal(await page.locator('#fin-development-new').count(),1);
    assert.equal(await page.locator('#fin-development-combine').count(),1);
    await fixturePath(page);
    await page.goto(page.url());await record.waitFor();
    await back.click();await details.waitFor();
    assert.equal(await details.locator('tbody tr').count(),2);
    await page.goto(finance+'/validation?version='+run.cash);
    await page.getByRole('heading',{name:'Validation forecast unavailable'}).waitFor();
    await noOverflow();assert.deepEqual(errors,[]);
    await context.close();
    console.log(theme,width,'18 phase totals, 6 converted totals, 80 cost records, 30 certificate amounts, coverage and source workflows');
  }

  if(isolated){
    for(const [account,version] of [[run.reader,run.original],[admin,run.frozen]]){
      const context=await open(1440,'light',account),page=await context.newPage();
      await fixturePath(page,version);
      if(version===run.frozen)assert.match(await page.locator('.fin-scope').innerText(),/Frozen version/);
      await page.goto(page.url().replace(/\/validation\/([^/?]+)/,'/validation/edit-$1'));
      await source(page).waitFor();
      assert.equal(await page.locator('#fin-development-edit,#fin-development-actual,#fin-impact-form').count(),0);
      if(account===run.reader){
        await page.goto(url+'&validationView=coverage');
        await page.getByText('No verified workbook coverage is available for this scope.',{exact:false}).waitFor();
      }
      await context.close();
    }
    const context=await open(),page=await context.newPage(),record=source(page);
    await fixturePath(page);
    async function save(revision,wantedDelta){
      const candidate=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
      await page.getByRole('button',{name:'Preview Change',exact:true}).click();
      const response=await candidate;
      assert.equal(response.status(),200,await response.text());
      const preview=await response.json();
      assert.equal(preview.persisted,false);
      assert.equal(preview.revision,revision);
      if(wantedDelta!==null){
        const index=preview.candidate.periods.indexOf('year-2019');
        assert.equal(Number(preview.comparison.products.outboard.periodic[index].development_gross.delta.value),wantedDelta);
      }
      const write=page.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
      await page.getByRole('button',{name:'Save Draft',exact:true}).click();
      const saved=await write;
      assert.equal(saved.status(),200,await saved.text());
      assert.equal((await saved.json()).calculationSha256,preview.calculationSha256);
    }
    await page.locator('#fin-development-edit').click();
    const form=page.locator('#fin-impact-form');
    await form.locator('[name="component:rate"]').fill('5100');
    await save(127,100);
    await record.getByText('5100.00 CNY',{exact:true}).waitFor();
    await page.reload();await record.getByText('5100.00 CNY',{exact:true}).waitFor();
    await page.locator('#fin-development-actual').click();
    for(const [key,value] of Object.entries({'incurred-amount':'5100','incurred-date':'2019-10-01','incurred-reference':'Isolated PV fixture cost',
      'payment-amount':'4500','payment-date':'2019-12-01','payment-reference':'Isolated PV fixture payment'})){
      await form.locator('[name='+key+']').fill(value);
    }
    await save(128,null);
    await record.getByText('Isolated PV fixture payment',{exact:true}).waitFor();
    await page.reload();await record.getByText('Isolated PV fixture payment',{exact:true}).waitFor();
    assert.match(await record.innerText(),/Test report reference and completion date\s+To collect[\s\S]+Payment evidence\s+Recorded/);
    await capture(page,'validation-isolated-payment');
    await context.close();
    console.log('Isolated PV fixture forecast and payment saved; test evidence remains pending; read-only versions and workbook permissions verified.');
  }
  console.log('Maximum absolute amount difference:',maxDifference.toFixed(6));
}finally{await browser.close();}
