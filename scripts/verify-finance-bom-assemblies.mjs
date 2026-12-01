import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
const packages=process.env.PLAYWRIGHT_MODULES??join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
const {chromium}=createRequire(join(packages,'playwright/package.json'))('playwright');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-proxy-server']});
async function verify(width,wide=false){
  const directory=await mkdtemp(resolve('.deploy/assembly-browser-')),manifest=join(directory,'run.json');
  const server=spawn(process.execPath,['scripts/finance-bom-preview.ts',wide?'--wide-assemblies':'--flat-assemblies'],{stdio:['ignore','pipe','inherit'],
    env:{...process.env,PORT:'0',COOKIE_SECURE:'0',BOM_REVIEW_RUN:manifest}});
  const context=await browser.newContext({viewport:{width,height:940}});
  try{
    const port=await new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>fail(Error('Local server startup timeout')),20000);
      server.stdout.on('data',b=>{const m=/Local: http:\/\/127\.0\.0\.1:(\d+)/.exec(String(b));if(m){clearTimeout(timeout);ok(m[1]);}});
      server.once('exit',code=>{clearTimeout(timeout);fail(Error('Local fixture exited '+code));});
    });
    const run=JSON.parse(await readFile(manifest,'utf8')),base='http://127.0.0.1:'+port;
    const login=JSON.parse(await readFile(run.credentials,'utf8'));assert.equal((await context.request.post(base+'/api/login',{data:login})).status(),200);
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
    await page.goto(base+'/projects/'+run.project+'/finance/bom?version='+run.draft+'&product=fdm20');
    if(wide){
      const tree=page.locator('#fin-assembly-tree');await tree.locator('summary').first().click();
      await tree.locator('[data-branch] summary').filter({hasText:'BRACKET'}).click();
      const positions=tree.locator('[data-branch] > ul');
      await positions.getByRole('button',{name:/Show next positions/}).waitFor();
      assert.equal(await positions.locator(':scope > li').count(),26);
      await tree.getByRole('button',{name:/Show next positions/}).click();
      assert.equal(await positions.locator(':scope > li').count(),41);
      await page.getByRole('button',{name:/By material/}).click();
      const screw=page.locator('[data-material]').filter({has:page.getByRole('button',{name:'SCREW',exact:true})});
      assert.deepEqual((await screw.locator('td').allTextContents()).slice(0,2),['1250','1250']);
      await screw.getByRole('button').click();
      const paths=page.getByRole('region',{name:'Assembly paths',exact:true}).locator('tbody tr');
      const counts=[];
      for(let i=0;i<4;i++){if(i)await page.getByRole('button',{name:'Next paths'}).click();counts.push(await paths.count());}
      assert.deepEqual(counts,[25,25,25,7]);assert.match(await screw.innerText(),/1,250|1250/);
      assert.deepEqual(errors,[]);console.log('82 screw paths · pages '+counts.join('/')+' · 1,250 screws, shared branch reveals 25 then 41 positions');
      return;
    }
    const edit=()=>page.getByRole('button',{name:'Edit project finance',exact:true}).click();
    async function bracket(){await page.locator('[data-part-number="BRACKET"] button[data-bom-details]').click();}
    const form=action=>page.locator('form[data-assembly-action="'+action+'"]');
    async function save(revision,total){
      await page.getByRole('button',{name:'Preview Change',exact:true}).click();
      const review=page.locator('#fin-bom-review');await review.waitFor();
      const direct=review.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Direct material spend',exact:true})});
      assert.equal(await direct.locator('td').last().textContent(),total);
      await review.getByRole('button',{name:'Save Draft',exact:true}).click();
      await page.getByText('Saved · Revision '+revision,{exact:true}).waitFor();
    }
    await edit();await bracket();
    await page.getByText('Create assembly revision',{exact:true}).click();
    await form('create').getByLabel('New revision ID').fill('bracket-r1');
    await form('create').getByLabel(/Base yield/).fill('100');
    await form('create').getByLabel('Sourcing').selectOption('make');
    await form('create').getByLabel(/BLANK/).check();
    await form('create').getByRole('button').click();await save(2,'¥865.00');
    await page.getByText('Add assembly position',{exact:true}).click();
    const position=form('position').filter({has:page.locator('input[name="key"][value=""]')});
    await position.getByLabel('Position ID').fill('S10');
    const choices=position.getByLabel('Material / purchase condition');
    const selection=await choices.locator('option').filter({hasText:/^SCREW · \[/}).getAttribute('value');
    await choices.selectOption(selection);await position.getByLabel('Quantity per batch').fill('300');
    await position.getByLabel('Landed adjustment per base unit').fill('0.02');
    await position.getByRole('button').click();await save(3,'¥1,177.00');
    await page.locator('[data-bom-product="ec20"]').click();await bracket();
    await form('bind').getByLabel('Assembly revision').selectOption('bracket-r1');await form('bind').getByLabel('Sourcing').selectOption('make');
    await form('bind').getByRole('button').click();await save(4,'¥1,150.00');
    await form('bind').getByLabel('Sourcing').selectOption('buy');await form('bind').getByRole('button').click();await save(5,'¥1,177.00');
    await page.reload();await page.getByRole('button',{name:/By material/}).click();
    const screw=page.locator('[data-material]').filter({has:page.getByRole('button',{name:'SCREW',exact:true})});
    assert.deepEqual((await screw.locator('td').allTextContents()).slice(0,2),['1250','1100']);await screw.getByRole('button').click();
    const path=page.getByRole('region',{name:'Assembly paths',exact:true}).getByRole('row').filter({hasText:'EC-20'}).filter({hasText:'S10'});
    assert.match(await path.innerText(),/150/);await path.getByRole('button',{name:'Locate position'}).click();
    await page.locator('[data-part-number="BRACKET"] + [data-bom-detail-row]').waitFor();
    if(await page.getByRole('button',{name:'Edit project finance',exact:true}).isVisible())await edit();
    await page.locator('details[data-position][open]').filter({hasText:'S10'}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.getByRole('button',{name:/By material/}).click();await screw.getByRole('button').click();
    await page.locator('form[data-child-quote] input[name="amount"]').fill('0.60');
    await page.getByRole('button',{name:'Stage shared price'}).click();await save(6,'¥1,287.00');
    await page.reload();await page.getByRole('button',{name:/By material/}).click();
    assert.match(await screw.innerText(),/¥660.00/);
    assert.deepEqual(errors,[]);console.log(width+' px · create, convert, reuse, make/buy, detail, preview, save and refresh passed');
  }finally{await context.close();server.kill();}
}
try{for(const width of [1440,390])await verify(width);await verify(390,true);}finally{await browser.close();}
