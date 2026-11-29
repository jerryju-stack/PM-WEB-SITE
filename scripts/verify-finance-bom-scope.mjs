import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
const base='http://127.0.0.1:'+run.port,route=base+'/projects/'+run.project+'/finance';
const evidence=process.env.FINANCE_BOM_EVIDENCE;
const isolated=process.argv.includes('--preview');
assert(!isolated||(process.env.FINANCE_REVIEW_CASE&&run.isolated===true&&run.port!==18755),'Run quote previews against the isolated CASE-001 copy.');
// Independent counts of positive-use source components and individually priced parts.
const counts={out_eu:[47,47],out_chn:[49,48],out_na:[49,49],ctr_eu:[47,47],ctr_chn:[47,47],ctr_na:[47,47],dbl_all:[59,25],sgl_all:[35,16]};
const numeric=text=>Number(text.split(' ')[0].replaceAll(',',''));

try{
 if(evidence)await mkdir(evidence,{recursive:true});
 if(isolated){
  const session=await browser.newContext();
  try{
   assert.equal((await session.request.post(base+'/api/login',{data:account})).status(),200);
   const api=base+'/api/projects/'+run.project+'/finance';
   const versions=await (await session.request.get(api)).json();
   const original=versions.sharedDraft.candidates.find(candidate=>candidate.id===run.original);
   if(original){
    const resolved=await session.request.post(api+'/shared-draft/resolve',{data:{versionId:original.id,revision:original.revision,
      stateRevision:versions.stateRevision,requestKey:randomUUID(),reason:'Resolve the isolated CASE-001 quote review draft'}});
    assert.equal(resolved.status(),200,await resolved.text());
   }else assert.equal(versions.sharedDraft.version?.id,run.original);
  }finally{await session.close();}
 }
 for(const theme of ['light','dark'])for(const width of [1440,390]){
  const ctx=await browser.newContext({viewport:{width,height:950},colorScheme:theme});
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const login=await ctx.request.post(base+'/api/login',{data:{id:account.id,password:account.password}});
  assert.equal(login.status(),200);
  const markets=page.getByRole('region',{name:'Market BOM summary',exact:true});
  const quotes=page.getByRole('region',{name:'BOM component and quote details',exact:true});
  const curve=page.getByRole('region',{name:'Annual material costs',exact:true});
  const summary=page.getByLabel('Purchasing summary');
  const search=page.locator('#fin-business-search');
  const back=page.locator('.fin-back');
  const input=key=>page.locator('#fin-filter-'+key);
  const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  const archiveMarkets=async()=>{
    await page.locator('#module-bom').click();
    await page.getByRole('heading',{name:'Project cost overview'}).waitFor();
    await page.locator('#fin-bom-evidence summary').click();
    await page.getByRole('link',{name:'Archived market BOMs and source totals'}).click();
    await markets.waitFor();
  };

  await page.goto(route+'?version='+run.original);
  await page.locator('#metric-npv').waitFor();
  assert.match(await page.locator('.fin-overview-metrics').innerText(),/151,178\.46K/);
  await page.locator('#module-bom').click();
  await page.getByRole('heading',{name:'Project cost overview'}).waitFor();
  const projectCards=page.getByLabel('Project BOM cost summary');
  assert.deepEqual(await projectCards.locator('.fin-metric-label').allTextContents(),[
    'Weighted direct material cost','Supplier tooling investment','Direct BOM cost / forecast sales','Material spend vs approved baseline']);
  assert.equal(await page.getByRole('searchbox',{name:'Search all project parts'}).count(),1);
  assert.equal(await projectCards.locator('[data-bom-metric="piece"] .fin-value').textContent(),'—');
  assert.match(await projectCards.innerText(),/Forecast scope has no itemized BOM/);
  await noOverflow();
  await page.locator('#fin-bom-evidence summary').click();
  await page.getByRole('link',{name:'Archived market BOMs and source totals'}).click();
  await markets.waitFor();await noOverflow();
  assert.equal(await quotes.count(),0);
  assert.equal(await search.count(),0);
  assert.equal(await page.locator('#fin-add-business').count(),0);
  assert.equal(await markets.locator('tbody tr').count(),8);
  const cards=await summary.locator('.fin-value').allTextContents();
  assert.equal(numeric(cards[0]),Number(reference.products.reduce((sum,p)=>sum+p.a.reduce((total,y)=>total+y.mat,0),0).toFixed(2)));
  assert.deepEqual(cards.slice(1),['8','49','2,247,000.00']);
  if(evidence)await page.screenshot({path:join(evidence,'bom-summary-'+theme+'-'+width+'.png')});
  let largestCostDifference=0;
  for(const item of reference.markets){
    const summaryRow=markets.locator('#bom-summary-'+item.id);
    const cells=await summaryRow.locator('td').allTextContents();
    const difference=Math.abs(numeric(cells[1])-item.land);
    largestCostDifference=Math.max(largestCostDifference,difference);
    assert(difference<0.000001,item.id+' landed expected '+item.land+', actual '+cells[1]);
    assert.equal(numeric(cells[2]),item.tools,item.id+' tooling');
    assert.match(cells[3],new RegExp(item.landCell));
    await summaryRow.getByRole('link',{name:'View parts'}).click();await quotes.waitFor();
    assert.equal(await input('product').inputValue(),item.p);
    assert.equal(await input('market').inputValue(),item.id);
    const rows=await quotes.locator('tbody tr').evaluateAll(nodes=>nodes.map(r=>[...r.cells].map(c=>c.innerText)));
    const [sourceCount,quoteCount]=counts[item.id];
    assert.equal(rows.length,sourceCount,item.id+' physical BOM rows');
    assert.equal(rows.filter(row=>row[3]!=='No separate quote').length,quoteCount);
    const landed=rows.map(row=>row[5]).filter(value=>value!=='—').map(numeric);
    assert.deepEqual(landed,landed.toSorted((a,b)=>b-a));
    await noOverflow();
    await back.click();await markets.waitFor();
  }
  await page.locator('#bom-market-double_buckle-dbl_all').click();await quotes.waitFor();
  await search.locator('input').fill('SUP_02');await search.getByRole('button').click();
  const referenceLines=page.getByRole('region',{name:'Other purchasing records',exact:true});
  await referenceLines.waitFor();
  assert.match(await referenceLines.innerText(),/SUP_02/);
  assert((await referenceLines.locator('tbody td:nth-child(3)').allTextContents()).every(text=>numeric(text)===0));
  await archiveMarkets();
  await input('product').selectOption('');
  await page.locator('#bom-market-outboard-out_eu').waitFor();
  await page.locator('#bom-market-outboard-out_eu').click();await quotes.waitFor();
  await search.locator('input').fill('SUP_48');await search.getByRole('button').click();
  await page.waitForFunction(()=>location.search.includes('part=SUP_48')&&document.querySelector('.fin-bom-table tbody'));
  const suppliers=await quotes.locator('tbody td:nth-child(2)').allTextContents();
  assert(suppliers.length>0&&suppliers.every(text=>text.includes('SUP_48')));
  const detailRow=quotes.locator('tr').filter({hasText:'SUP_48'}).first();
  assert.match(await detailRow.innerText(),/34197299A/);
  const detail=detailRow.locator('th a');
  const detailURL=await detail.getAttribute('href');
  await detail.click();await page.locator('#fin-impact-mount summary').waitFor();
  assert.equal(await quotes.count(),0);
  await page.reload();await page.locator('#fin-impact-mount summary').waitFor();
  assert.equal(await input('market').inputValue(),'out_eu');
  if(isolated&&theme==='light'&&width===1440){
    const value=page.locator('#fin-impact-form [name=value]');
    const initial=Number(await value.inputValue());
    await value.fill(String(Math.round((initial+1)*1e10)/1e10));
    const pending=page.waitForResponse(res=>res.url().includes('/preview?view=panel'));
    await page.getByRole('button',{name:'Preview Change',exact:true}).click();
    const response=await pending;
    assert.equal(response.status(),200,await response.text());
    const preview=await response.json();
    assert.equal(preview.persisted,false);
    assert.equal(preview.revision,127);
    const fixed=amount=>Number(amount.coefficient)/10**amount.scale;
    assert(Math.abs(fixed(preview.fields[0].after)-fixed(preview.fields[0].before)-1)<1e-10);
    const period=preview.candidate.periods.indexOf('year-2019');
    assert.equal(Number(preview.comparison.products.outboard.periodic[period].market_material_out_eu.delta.value),1);
    await page.locator('#fin-impact-result').getByText(/Material/i).first().waitFor();
    console.log('isolated quote',fixed(preview.fields[0].before),'→',fixed(preview.fields[0].after),
      'affected years',preview.affectedPeriods,'revision',preview.revision);
    page.once('dialog',dialog=>dialog.accept());
  }
  await back.click();await quotes.waitFor();
  await page.waitForFunction(()=>document.activeElement?.id?.startsWith('procurement-'));
  await page.goto(base+detailURL);await page.locator('#fin-impact-mount summary').waitFor();
  await back.click();await quotes.waitFor();assert.equal(await input('market').inputValue(),'out_eu');

  await archiveMarkets();
  await page.locator('#bom-market-outboard-out_chn').click();await quotes.waitFor();
  const tools=page.locator('a[id^=bom-tooling-]').filter({hasText:'120,000.00'});
  if(!await tools.isVisible())await page.getByText(/Allocations, separate tooling and reference lines/).click();
  const toolLink=await tools.getAttribute('id');
  await tools.click();
  await page.locator('#fin-tooling-bom').waitFor();
  await page.locator('#fin-tooling-bom').click();
  await page.locator('#fin-open-quoted-tooling').waitFor();
  await back.click();await page.locator('#fin-tooling-bom').waitFor();
  await back.click();await quotes.waitFor();
  await page.waitForFunction(id=>document.activeElement?.id===id,toolLink);

  await archiveMarkets();
  await input('product').selectOption('');
  await page.waitForFunction(()=>document.querySelectorAll('[id^=bom-summary-]').length===8);
  await page.locator('#fin-bom-annual').click();await curve.waitFor();
  for(const item of reference.products){
    const row=curve.locator('tbody tr').filter({hasText:item.label});
    const values=await row.locator('td').allTextContents();
    assert.equal(values.length,8);
    for(let index=0;index<8;index++){
      const actual=Number(/^-?[\d,.]+/.exec(values[index])[0].replaceAll(',',''));
      assert(Math.abs(actual-item.a[index+1].unitmat)<0.000051,item.id+' year '+index+' actual '+actual+' expected '+item.a[index+1].unitmat);
      assert.equal(values[index].includes('Annual curve only'),index>0);
    }
  }
  await page.locator('#bom-year-outboard-year-2019').click();await quotes.waitFor();
  await input('market').selectOption('out_eu');
  await input('product').selectOption('center');
  await page.waitForFunction(()=>document.querySelector('#fin-filter-market')?.value==='');
  await input('period').selectOption('year-2020');
  await page.getByText(/No itemized BOM is recorded/).waitFor();
  assert.equal(await quotes.count(),0);
  await page.goto(route+'/bom?version='+run.cash);
  await page.getByRole('heading',{name:'Purchasing forecast unavailable'}).waitFor();
  assert.equal(await summary.count(),0);
  await noOverflow();
  assert.deepEqual(errors,[]);
  console.log(theme,width,'8 BOM totals; 380 components; 326 priced records; 32 annual costs; tooling, history, no quotes and cash-only; max CNY/pc discrepancy',largestCostDifference);
  await ctx.close();
 }
 if(isolated){
  const admin=await browser.newContext(),reader=await browser.newContext();
  const quoteView=route+'/bom?version='+run.original+'&product=outboard&market=out_eu&period=year-2019';
  for(const [context,login] of [[reader,run.reader],[admin,account]]){
    const response=await context.request.post(base+'/api/login',{data:login});
    assert.equal(response.status(),200);
  }
  async function openQuote(context){
    const page=await context.newPage();
    await page.goto(quoteView);
    await page.getByRole('region',{name:'BOM component and quote details'}).locator('tr')
      .filter({hasText:'34197299A'}).getByRole('link').first().click();
    await page.locator('#fin-impact-mount summary').waitFor();
    return page;
  }
  const readerPage=await openQuote(reader);
  await readerPage.getByText(/Read-only source/).waitFor();
  assert.equal(await readerPage.locator('#fin-impact-form, #fin-save').count(),0);
  await reader.close();
  const editor=await openQuote(admin),value=editor.locator('#fin-impact-form [name=value]');
  assert.equal(await value.inputValue(),'1.55');
  await value.fill('2.55');
  const previewResponse=editor.waitForResponse(res=>res.url().includes('/preview?view=panel'));
  await editor.getByRole('button',{name:'Preview Change',exact:true}).click();
  assert.equal((await previewResponse).status(),200);
  const saved=editor.waitForResponse(res=>res.request().method()==='PUT'&&res.url().includes('/finance/versions/'));
  await editor.locator('#fin-save').click();
  const response=await saved;
  assert.equal(response.status(),200,await response.text());
  await editor.reload();await value.waitFor();assert.equal(await value.inputValue(),'2.55');
  await admin.close();
  console.log('Isolated reader sees a read-only quote; authorized editor saved 2.55 CNY on the resolved shared draft and confirmed it after reload.');
 }
}finally{await browser.close();}
