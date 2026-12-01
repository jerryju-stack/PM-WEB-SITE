import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir,readFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';

const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
const output=resolve('.deploy/finance-bom-v7');
await mkdir(output,{recursive:true});
const expected=['¥323.10','¥164,260.00','53.85%','¥0.00'];
const after=['¥318.90','¥164,260.00','53.15%','−¥84,000.00'];
const cards=page=>page.locator('[data-bom-metric] .fin-value').allTextContents();
const rows=page=>page.getByRole('region',{name:'Product BOM',exact:true}).locator('[data-bom-line]');
const line=(page,part)=>rows(page).locator('xpath=self::*[@data-part-number="'+part+'"]');
const edit=(page,part,field)=>line(page,part).locator('[data-bom-field="'+field+'"]');
const start=page=>page.getByRole('button',{name:'Edit project finance',exact:true}).click();
const save=page=>page.getByRole('button',{name:'Save Draft',exact:true}).click();
const review=async page=>{
  await page.getByRole('button',{name:'Preview Change',exact:true}).click();
  await page.getByRole('heading',{name:'Review BOM changes'}).waitFor();
};
const search=async(page,text)=>{
  await page.getByRole('searchbox',{name:'Search all project parts'}).fill(text);
  await page.getByRole('button',{name:'Find',exact:true}).click();
};
const product=(page,id)=>page.locator('[data-bom-product="'+id+'"]').click();
async function getPort(){
  const server=createServer();
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port>10000?port:getPort();
}
async function withCase(id,check){
  const port=await getPort(),manifest=join(output,'browser-'+id+'-run.json');
  const child=spawn(process.execPath,['--experimental-strip-types','scripts/finance-bom-preview.ts'],
    {env:{...process.env,PORT:String(port),BOM_REVIEW_RUN:manifest,COOKIE_SECURE:'0'},stdio:['ignore','pipe','inherit']});
  const contexts=[];
  try{
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('BOM preview server startup timeout')),15000);
      child.once('error',reject);
      child.once('exit',code=>{clearTimeout(timeout);reject(Error('BOM preview exited '+code));});
      child.stdout.on('data',bytes=>{if(String(bytes).includes('Local: http://')){clearTimeout(timeout);resolve();}});
    });
    const run=JSON.parse(await readFile(manifest,'utf8')),login=JSON.parse(await readFile(run.credentials,'utf8'));
    const base='http://127.0.0.1:'+port,route='/projects/'+run.project+'/finance',path=base+route;
    const draft=path+'/bom?version='+run.draft+'&product=fdm20';
    const approved=path+'/bom?version='+run.baseline+'&product=fdm20';
    const newPage=async(width=1440,theme='light')=>{
      const context=await browser.newContext({viewport:{width,height:950},colorScheme:theme});
      contexts.push(context);
      const loginResult=await context.request.post(base+'/api/login',{data:login});
      assert.equal(loginResult.status(),200);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      context.errors=errors;
      return page;
    };
    await check({run,base,path,draft,approved,newPage});
    for(const context of contexts)assert.deepEqual(context.errors,[]);
    console.log(id+' passed');
  }finally{
    await Promise.all(contexts.map(context=>context.close()));
    if(child.exitCode===null)await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
  }
}
async function load(page,url){
  await page.goto(url);
  await page.getByRole('heading',{name:'Project cost overview'}).waitFor();
  await page.getByRole('region',{name:'Product BOM',exact:true}).waitFor();
}
try{
  for(const width of [1440,390])await withCase('shared-materials-'+width,async({draft,approved,newPage})=>{
    const page=await newPage(width);await load(page,draft);await start(page);
    await page.getByRole('button',{name:'Review shared quote migration'}).click();
    await page.getByRole('heading',{name:'Review BOM changes'}).waitFor();await save(page);
    await page.getByText('Saved · Revision 1',{exact:true}).waitFor();await page.reload();
    await page.getByRole('button',{name:/By material/}).click();
    assert.equal(await page.locator('[data-material]').count(),32);
    const material=page.locator('[data-material]').filter({has:page.getByText('CLP-008',{exact:true})});
    assert.match(await material.innerText(),/64,000 pieces/);
    assert.match(await material.innerText(),/¥30,720.00/);
    assert.match(await material.innerText(),/¥32,000.00/);
    await material.locator('summary').click();
    await material.getByRole('button',{name:width===390?/Locate EC-20/:/Locate FDM-20/}).click();
    await page.locator('[data-bom-detail-row] [data-bom-field=price]').fill('0.58');await review(page);
    const impact=await page.getByRole('region',{name:'Product cost impact'}).innerText();
    for(const value of ['48,000','16,000','¥4,800.00','¥1,600.00'])assert.ok(impact.includes(value),impact);
    await page.getByText('Project material spend change · ¥6,400.00').waitFor();
    await save(page);await page.getByText('Saved · Revision 2',{exact:true}).waitFor();await page.reload();
    await page.getByRole('button',{name:/By material/}).click();
    assert.match(await material.innerText(),/¥37,120.00/);
    await material.locator('summary').click();
    await material.getByRole('button',{name:/Locate FDM-20/}).click();
    await page.getByRole('button',{name:'Add BOM line'}).click();
    const form=page.locator('#fin-bom-new-form');
    const selection=await form.locator('[name=selection] option').filter({hasText:'CLP-008'}).getAttribute('value');
    await form.locator('[name=selection]').selectOption(selection);
    for(const [name,value] of [['position','additional-bracket'],['quantity','1'],['adjustment','0.02']])
      await form.locator('[name='+name+']').fill(value);
    await form.getByRole('button',{name:'Stage BOM line'}).click();await review(page);await save(page);
    await page.getByText('Saved · Revision 3',{exact:true}).waitFor();await page.reload();
    await page.getByRole('button',{name:/By material/}).click();
    assert.match(await material.innerText(),/76,000 pieces/);
    await load(page,approved);assert.match(await line(page,'CLP-008').innerText(),/0.48 CNY/);
  });
  await withCase('shared-material-parent-usage',async({draft,newPage})=>{
    const page=await newPage();await load(page,draft);await start(page);
    await page.getByRole('button',{name:'Review shared quote migration'}).click();
    await page.getByRole('heading',{name:'Review BOM changes'}).waitFor();await save(page);
    await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
    await edit(page,'CLP-008','quantity').fill('5');await review(page);
    await page.getByText('Project material spend change · ¥6,000.00').waitFor();
    await save(page);await page.getByText('Saved · Revision 2',{exact:true}).waitFor();await page.reload();
    await page.getByRole('button',{name:/By material/}).click();
    const m=page.locator('[data-material]').filter({has:page.getByText('CLP-008',{exact:true})});
    assert.match(await m.innerText(),/76,000 pieces/);assert.match(await m.innerText(),/¥36,480.00/);
  });
  for(const [width,theme] of [[1440,'light'],[390,'dark'],[1440,'dark'],[390,'light']]){
    await withCase('A1-A2-A3-A10-'+width+'-'+theme,async({run,path,draft,approved,newPage})=>{
      const page=await newPage(width,theme);
      await page.goto(path+'?version='+run.draft+'&product=fdm20');
      await page.locator('#module-bom').click();
      await page.getByRole('heading',{name:'Project cost overview'}).waitFor();
      assert.equal(await page.locator('.fin-toolbar a').count(),0);
      assert.deepEqual(await cards(page),expected);
      await page.locator('#fin-bom-basis summary').click();
      assert.match(await page.getByRole('region',{name:'Project BOM calculation basis'}).innerText(),/¥6,462,080\.00/);
      assert.match(await page.getByRole('region',{name:'Project BOM calculation basis'}).innerText(),/¥12,000,000\.00/);
      let scopeRequests=0;
      page.on('request',request=>{if(request.url().includes('/finance/workspace?'))scopeRequests++;});
      await product(page,'ec20');assert.equal(await rows(page).count(),20);
      await product(page,'fdm20');assert.equal(await rows(page).count(),20);
      assert.equal(await rows(page).first().getAttribute('data-part-number'),'FDM-LCD');
      const headers=await page.getByRole('region',{name:'Product BOM',exact:true}).locator('thead th').allTextContents();
      assert.match(headers[1],/Direct BOM Cost/);assert.match(headers[4],/Supplier tooling cost/);
      for(const query of ['CLP008','clp-008','久川冲压','Q27-CLP-008','安装卡扣']){
        await search(page,query);
        assert.equal(await page.locator('#fin-bom-matches summary').filter({hasText:'CLP-008'}).count(),1);
      }
      await page.locator('#fin-bom-matches summary').filter({hasText:'CLP-008'}).click();
      assert.match(await page.locator('#fin-bom-matches details[open]').innerText(),/64,000 pieces/);
      const usage=page.getByRole('region',{name:'Where used CLP-008'});
      assert.match(await usage.innerText(),/48,000/);assert.match(await usage.innerText(),/16,000/);
      await usage.getByRole('button',{name:/Locate EC-20/}).click();
      assert.match(await page.locator('[data-bom-detail-row]').innerText(),/Q27-CLP-008/);
      assert.equal(await page.locator('[data-bom-detail-row] a[href*="/finance/bom/"]').count(),0);
      assert.equal(await page.locator('[data-bom-detail-row] input').count(),0);
      assert.deepEqual(await cards(page),expected);
      assert.equal(scopeRequests,0,'Product, search, and Where used reuse the loaded project workspace.');
      await product(page,'fdm20');await start(page);
      await line(page,'FDM-LCD').getByRole('button',{name:'Details'}).click();
      const detail=page.locator('[data-bom-detail-row]');
      await detail.locator('[data-bom-field=price]').fill('25.50');
      assert.equal(await edit(page,'FDM-LCD','price').inputValue(),'25.50');
      assert.equal(await line(page,'FDM-LCD').locator('[data-bom-cost]').textContent(),'¥181.50');
      assert.equal(await rows(page).first().getAttribute('data-part-number'),'FDM-LCD');
      await review(page);
      const impact=page.getByRole('region',{name:'Project BOM impact'});
      assert.deepEqual((await impact.locator('tr td:nth-child(3)').allTextContents()).slice(0,4),after);
      assert.match(await impact.innerText(),/¥6,378,080\.00/);
      assert.match(await page.getByRole('region',{name:'Product cost impact'}).innerText(),/¥444\.40/);
      assert.match(await page.getByRole('region',{name:'BOM line costs'}).innerText(),/¥188\.50\s+¥181\.50/);
      await page.screenshot({path:join(output,'review-'+width+'-'+theme+'.png')});
      await save(page);await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
      await load(page,draft);assert.deepEqual(await cards(page),after);
      assert.match(await line(page,'FDM-LCD').innerText(),/25\.50 USD/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      await page.screenshot({path:join(output,'saved-'+width+'-'+theme+'.png')});
      await page.locator('#fin-filter-version').selectOption(run.baseline);
      await page.getByRole('button',{name:'Edit project finance',exact:true}).waitFor();
      assert.deepEqual(await cards(page),[...expected.slice(0,3),'—']);
      assert.equal(await page.getByRole('button',{name:'Exit editing',exact:true}).count(),0);
      assert.match(await line(page,'FDM-LCD').innerText(),/26\.50 USD/);
      await page.getByRole('button',{name:'Edit project finance',exact:true}).click();
      await page.getByRole('button',{name:'Exit editing',exact:true}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('version'),run.draft);
      await load(page,approved);assert.deepEqual(await cards(page),[...expected.slice(0,3),'—']);
    });
  }
  await withCase('A4',async({draft,newPage})=>{
    const page=await newPage();await load(page,draft);await start(page);
    await edit(page,'CLP-008','tooling').fill('1400');
    await product(page,'ec20');assert.equal(await edit(page,'CLP-008','tooling').inputValue(),'1400');
    await review(page);
    assert.equal(await page.getByRole('region',{name:'Changed BOM inputs'}).locator('tbody tr').count(),1);
    assert.equal(await page.getByRole('region',{name:'Project BOM impact'}).locator('tr').filter({hasText:'Supplier tooling investment'}).locator('td').last().textContent(),'¥164,460.00');
    await save(page);await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
    await page.reload();await page.getByRole('region',{name:'Product BOM',exact:true}).waitFor();
    assert.equal(Number(await edit(page,'CLP-008','tooling').inputValue()),1400);
    await page.getByRole('button',{name:'Exit editing',exact:true}).click();
    assert.match(await line(page,'CLP-008').innerText(),/¥1,400\.00/);
    await product(page,'fdm20');assert.match(await line(page,'CLP-008').innerText(),/¥1,400\.00/);
    await search(page,'CLP008');await page.locator('#fin-bom-matches summary').click();
    assert.match(await page.locator('#fin-bom-matches details[open]').innerText(),/64,000 pieces/);
    assert.deepEqual(await cards(page),['¥323.10','¥164,460.00','53.85%','¥0.00']);
  });
  await withCase('A5',async({draft,newPage})=>{
    const page=await newPage();await load(page,draft);await start(page);
    await edit(page,'CLP-008','quantity').fill('5');
    await search(page,'CLP008');await page.locator('#fin-bom-matches summary').click();
    assert.match(await page.locator('#fin-bom-matches details[open]').innerText(),/76,000 pieces/);
    await review(page);
    assert.deepEqual((await page.getByRole('region',{name:'Project BOM impact'}).locator('tr td:nth-child(3)').allTextContents()).slice(0,4),
      ['¥323.40','¥164,260.00','53.90%','¥6,000.00']);
  });
  await withCase('inline-quote-and-adjustment',async({draft,newPage})=>{
    const page=await newPage();await load(page,draft);await start(page);
    await line(page,'FDM-LCD').getByRole('button',{name:'Details'}).click();
    const detail=page.locator('[data-bom-detail-row]'),formula=detail.locator('[data-bom-formula]');
    const url=page.url();
    await detail.locator('[data-bom-field=price]').fill('26');
    await detail.locator('[data-bom-currency]').selectOption('CNY');
    await detail.locator('[data-bom-field=adjustment]').fill('0.5');
    assert.match(await formula.innerText(),/26 CNY × 1 \+ 0.5 CNY/);
    await review(page);await save(page);await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
    assert.equal(page.url(),url);
    await page.reload();await formula.waitFor();
    assert.equal(Number(await detail.locator('[data-bom-field=price]').inputValue()),26);
    assert.equal(Number(await detail.locator('[data-bom-field=adjustment]').inputValue()),0.5);
    assert.equal(await detail.locator('[data-bom-currency]').inputValue(),'CNY');
    assert.match(await line(page,'FDM-LCD').locator('[data-bom-cost]').textContent(),/¥26\.50/);
  });
  await withCase('one-synchronized-quote',async({draft,newPage})=>{
    const page=await newPage(390);await load(page,draft);await start(page);
    await line(page,'FDM-LCD').getByRole('button',{name:'Details'}).click();
    const inline=edit(page,'FDM-LCD','price'),detail=page.locator('[data-bom-detail-row] [data-bom-field=price]');
    await inline.fill('25.75');assert.equal(await detail.inputValue(),'25.75');
    await detail.fill('26');assert.equal(await inline.inputValue(),'26');
    const submitted=page.waitForResponse(response=>response.url().includes('/preview?view=panel')&&response.request().method()==='POST');
    await review(page);
    const response=await submitted;
    assert.equal(response.status(),200);
    assert.equal(response.request().postDataJSON().changeSet.length,1);
    const changes=page.getByRole('region',{name:'Changed BOM inputs'});
    assert.equal(await changes.locator('tbody tr').count(),1);
    assert(await changes.evaluate(element=>element.scrollWidth>element.clientWidth));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await changes.evaluate(element=>{element.scrollLeft=element.scrollWidth;});
    await changes.screenshot({path:join(output,'one-synchronized-quote.png'),animations:'disabled'});
    await save(page);await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
    await page.reload();await detail.waitFor();
    assert.equal(await detail.inputValue(),'26');assert.equal(await inline.inputValue(),'26');
  });
  await withCase('A6',async({draft,newPage})=>{
    const page=await newPage();await load(page,draft);await start(page);
    const stage=async()=>{
      await page.getByRole('button',{name:'Add BOM line'}).click();
      const form=page.locator('#fin-bom-new-form');
      for(const [name,value] of Object.entries({partNumber:'TEST-NEW',partName:'New acceptance part',supplier:'Test supplier',
        reference:'Q27-NEW',quantity:'1',price:'2',adjustment:'0.1'}))await form.locator('[name='+name+']').fill(value);
      await form.locator('[name=existing]').selectOption('chk-CLP-008');
      await form.getByRole('button',{name:'Stage BOM line'}).click();
      await product(page,'ec20');await edit(page,'CLP-008','quantity').fill('3');
    };
    await stage();await review(page);
    assert.equal(await page.getByRole('region',{name:'Changed BOM inputs'}).locator('tbody tr').count(),4);
    await page.getByRole('button',{name:'Back to editing'}).click();
    await edit(page,'CLP-008','quantity').fill('4');
    assert.equal(await page.getByRole('button',{name:'Save Draft',exact:true}).count(),0);
    await page.getByRole('button',{name:'Undo changes'}).click();
    assert.equal(await edit(page,'CLP-008','quantity').inputValue(),'2');
    assert(await page.getByRole('button',{name:'Preview Change',exact:true}).isDisabled());
    await product(page,'fdm20');await stage();await review(page);await save(page);
    await page.getByText('Saved · Revision 1',{exact:true}).waitFor();await page.reload();
    await page.getByRole('button',{name:'Exit editing',exact:true}).click();
    await line(page,'CLP-008').waitFor();assert.match(await line(page,'CLP-008').innerText(),/3 pieces/);
    await product(page,'fdm20');assert.match(await line(page,'TEST-NEW').innerText(),/New acceptance part/);
  });
  await withCase('A7-conflict-and-lost-response',async({draft,newPage})=>{
    const a=await newPage(),b=await newPage();
    await Promise.all([load(a,draft),load(b,draft)]);
    await Promise.all([start(a),start(b)]);
    await edit(a,'FDM-LCD','price').fill('25.5');await edit(b,'FDM-LCD','price').fill('26');
    await Promise.all([review(a),review(b)]);
    let writes=0;
    await a.route('**/finance/versions/*',async route=>{
      if(route.request().method()!=='PUT')return route.continue();
      writes++;
      const response=await route.fetch();
      assert.equal(response.status(),200);
      await route.abort('failed');
    });
    await save(a);
    await a.getByRole('button',{name:'Check / retry Save Draft'}).click();
    await a.getByText('Saved · Revision 1',{exact:true}).waitFor();
    assert.equal(writes,1);
    await save(b);
    await b.getByRole('button',{name:'Reload latest draft'}).click();
    await b.getByText('Loaded revision 1',{exact:true}).waitFor();
    assert.deepEqual(await cards(b),after);
    assert.equal(await edit(b,'FDM-LCD','price').inputValue(),'25.5');
  });
  await withCase('A8',async({base,run,newPage})=>{
    const page=await newPage(),api=page.context().request;
    const {snapshot}=await (await api.get(base+'/api/projects/'+run.project+'/finance/versions/'+run.draft)).json();
    assert.equal(snapshot.name,'Case 2');
    for(const [label,modify,values,reason] of [
      ['Missing quote',s=>{s.inputs=s.inputs.filter(row=>row.metricKey!=='p08.part_price'||row.conversion.partNumber!=='FDM-LCD');},
        ['—','¥164,260.00','—','—'],'Missing supplier quote'],
      ['Missing FX',s=>{s.inputs=s.inputs.filter(row=>row.key!=='test-fx-USD');},['—','¥164,260.00','—','—'],'Missing quote FX'],
      ['Missing BOM',s=>{s.inputs=s.inputs.filter(row=>row.module!=='bom'||row.productKey!=='ec20');},
        ['—','—','—','—'],'Forecast scope has no itemized BOM'],
      ['Confirmed zero',s=>{for(const row of s.inputs)if(['p08.sales_price','p08.tooling'].includes(row.metricKey))row.value.coefficient='0';},
        ['¥323.10','¥0.00','—','—'],'Forecast sales are zero or unavailable']
    ]){
      const copy=structuredClone(snapshot);modify(copy);
      const project=await api.post(base+'/api/projects',{data:{title:'BOM A8 · '+label}});
      assert.equal(project.status(),200,await project.text());
      const {id}=await project.json(),route='/projects/'+id+'/finance';
      const created=await api.post(base+'/api'+route+'/shared-draft',{data:{requestKey:randomUUID(),reason:'Isolated BOM coverage check',snapshot:copy}});
      assert.equal(created.status(),201,await created.text());
      const version=(await created.json()).id;
      await load(page,base+route+'/bom?version='+version+'&product=fdm20');
      assert.deepEqual(await cards(page),values);
      const summary=await page.getByLabel('Project BOM cost summary').innerText();
      assert.ok(summary.includes(reason),summary);
      assert.ok(summary.includes('No comparable approved baseline'),summary);
      if(label==='Missing quote'){
        await page.locator('#fin-bom-unpriced').check();
        assert.equal(await rows(page).count(),1);
        assert.equal(await rows(page).first().getAttribute('data-part-number'),'FDM-LCD');
        await start(page);await page.getByRole('button',{name:'Review shared quote migration'}).click();
        await page.getByRole('heading',{name:'Review BOM changes'}).waitFor();await save(page);
        await page.getByText('Saved · Revision 1',{exact:true}).waitFor();
        await line(page,'FDM-LCD').getByRole('button',{name:'Details'}).click();
        const supplier=page.locator('[data-bom-supply]');
        await supplier.locator('[name=reference]').fill('Synthetic LCD quote');
        await supplier.locator('[name=amount]').fill('26500');await supplier.locator('[name=basis]').fill('1000');
        await supplier.locator('[name=currency]').selectOption('USD');
        await supplier.getByRole('button',{name:'Stage supplier quote'}).click();
        await review(page);await save(page);await page.getByText('Saved · Revision 2',{exact:true}).waitFor();
        await page.reload();await page.getByRole('heading',{name:'Project cost overview'}).waitFor();
        assert.equal((await cards(page))[0],'¥323.10');
      }
    }
  });
}finally{await browser.close();}
