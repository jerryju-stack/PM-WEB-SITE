import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export default async function({fixture,page,base,root,version,product,products,period,payment,api,state,change,shot,fitment}){
  const fxSettings={currency:'CNY',snapshot:{base:'USD',date:'2026-11-27',period:null,rates:{CNY:'6.82'},source:'Isolated exchange quote',note:''}};
  const revision=(await state()).revision;
  const request={requestKey:randomUUID(),reason:'Verify original currency with independent settlement',revision,fxSettings};
  const checked=await fixture.call(base+root+'/fx-preview',request,fixture.cookie);
  assert.equal(checked.status,200);
  assert.deepEqual(checked.data.missingFx,[]);
  const savedFx=await fixture.call(base+root,{...request,requestKey:randomUUID(),candidateSha256:checked.data.candidateSha256},fixture.cookie,'PUT');
  assert.equal(savedFx.status,200);
  const caseData=await state(),snapshot=caseData.snapshot;
  for(const {key:periodKey,label} of snapshot.periods){
    const facts=[['other_cost','CNY'],['cash_adjustment','CNY']];
    if(periodKey!==period)facts.push(['unit_material','CNY/piece']);
    if(periodKey==='year-0')facts.push(['volume','pieces'],['unit_sales','CNY/piece']);
    for(const [metricKey,unit] of facts){
      const key='stage5-opening:'+periodKey+':'+metricKey,sourceKey=key+':source',currency=unit.startsWith('CNY')?'CNY':null;
      const valueKind=unit==='CNY'?'money':currency?'unit_price':'quantity';
      snapshot.sources.push({key:sourceKey,system:'Stage 5 synthetic model',externalKey:'Explicit zero '+metricKey+' for '+label,
        fingerprint:null,sheet:null,cell:null,owner:'returns',observation:'budget',mappingStatus:'mapped',originalCurrency:currency,
        originalUnit:unit,originalPeriod:periodKey,effectiveFrom:snapshot.asOf,effectiveTo:null,metadata:{}});
      snapshot.inputs.push({key,module:'returns',metricKey,productKey:product,marketKey:null,lineKey:null,periodKey,sourceKey,
        value:{coefficient:'0',scale:currency?2:0},valueKind,unit,currency,effectiveFrom:snapshot.asOf,effectiveTo:null,conversion:{}});
    }
  }
  const opening=await fixture.call(base+root,{requestKey:randomUUID(),reason:'Record explicit zero opening and residual operating assumptions',
    revision:caseData.revision,snapshot},fixture.cookie,'PUT');
  assert.equal(opening.status,200,JSON.stringify(opening.data));
  await change([{collection:'capital',record:{kind:'valuation',discount:'0.1',reference:'Isolated approved return assumptions'}}],'year-0',payment);

  const calculation=()=>api(root+'/calculation');
  const before=await calculation();
  const byPeriod=(report,key)=>report.calculation.products[product].periodic[report.calculation.periods.indexOf(key)];
  const metrics=(report,key)=>Object.fromEntries(['volume','material','labor','development_gross','development_cash','cash_flow'].map(metric=>
    [metric,byPeriod(report,key)[metric].displayValue]));
  const npv=report=>report.calculation.products[product].metrics.npv;
  const issues=report=>JSON.stringify(report.calculation.issues.filter(row=>row.outputId.startsWith(product+':')||
    row.outputId.startsWith('input:'+product+':')).slice(0,20));
  assert.equal(npv(before).status,'ok',issues(before));

  await page.reload();
  await page.locator('#module-validation').click();
  await page.getByRole('link',{name:'New independent PV fixture',exact:true}).click();
  const form=page.locator('#fin-impact-form'),field=name=>form.locator('[name="'+name+'"]');
  const button=name=>page.getByRole('button',{name,exact:true});
  await field('title').fill('Stage 5 supplier fixture');
  await field('reference').fill('USD supplier quote V2-5');
  await field('currency').selectOption('USD');
  await field('total-amount').fill('10000');
  for(const key of products)await field('product:'+key).fill(key===product?'1':'');
  const staged=async(partial)=>{
    await field('mode').selectOption('ratio');
    await field('percent:'+period).fill('70');
    await field('payment:'+period).selectOption(payment);
    if(!partial){
      await field('percent:'+payment).fill('30');
      await field('payment:'+payment).selectOption(payment);
    }
    const pending=page.waitForResponse(response=>response.url().endsWith('/preview?view=panel'));
    await button('Preview Change').click();
    const response=await pending;
    assert.equal(response.status(),200,await response.text());
    const candidate=await response.json();
    assert.equal(candidate.saveBlocked,false);
    assert.equal(candidate.fields[0].currency,'USD');
    const schedule=candidate.fields[0].commitment;
    assert.equal(schedule.pendingAmount,partial?'3000.00':'0.00');
    assert.equal(schedule.occurrenceIncomplete,partial);
    const saving=page.waitForResponse(response=>response.request().method()==='PUT'&&response.url().endsWith('/versions/'+version));
    await button('Save Draft').click();
    const saved=await saving;
    assert.equal(saved.status(),200,await saved.text());
    const receipt=await saved.json();
    assert.equal(receipt.calculationSha256,candidate.calculationSha256);
    await page.locator('#fin-development-commitment').waitFor();
    await form.waitFor({state:'detached'});
    await page.reload();
    await page.locator('#fin-development-commitment').waitFor();
    return {schedule,revision:receipt.revision,key:candidate.fields[0].key};
  };
  const pending=await staged(true);
  const deferred=await calculation();
  assert.equal(byPeriod(deferred,period).development_gross.status,'pending_finance');
  assert.equal(byPeriod(deferred,payment).development_cash.status,'pending_finance');
  await shot(page,'07-new-project-unallocated');
  await page.locator('#fin-development-edit-commitment').click();
  const complete=await staged(false);
  assert.equal(pending.key,complete.key);
  assert.deepEqual(complete.schedule.byPeriod.map(row=>[row.period,row.paymentPeriod,row.amount]),
    [[period,payment,'7000.00'],[payment,payment,'3000.00']]);
  const finished=await calculation(),saved=await state(),input=saved.snapshot.inputs.find(row=>row.key===complete.key);
  assert.equal(input.currency,'USD');
  assert.equal(input.conversion.commitment.reference,'USD supplier quote V2-5');
  assert.equal(byPeriod(finished,period).development_gross.displayValue,'48240.00');
  assert.equal(byPeriod(finished,payment).development_gross.displayValue,'20460.00');
  assert.equal(byPeriod(finished,payment).development_cash.displayValue,'-68700.00');
  assert.equal(byPeriod(finished,period).volume.displayValue,fitment.products.A.volume.value);
  assert.equal(byPeriod(finished,period).material.displayValue,fitment.products.A.material.value);
  assert.equal(byPeriod(finished,period).labor.displayValue,fitment.products.A.labor.value);
  assert.equal(npv(finished).status,'ok',issues(finished));
  assert.equal(byPeriod(finished,period).cash_flow.displayValue,'1758.00');
  assert.equal(byPeriod(finished,payment).cash_flow.displayValue,'-68700.00');
  assert.equal(npv(before).displayValue,'1184.96');
  assert.equal(npv(finished).displayValue,'-55178.68');
  const trace=await api(root+'/sources?'+new URLSearchParams({revision:String(saved.revision),
    output:byPeriod(finished,period).development_gross.id,context:'dashboard'}));
  assert(trace.inputs.some(item=>item.cell==='USD supplier quote V2-5'&&item.currency==='USD'&&Number(item.value)===7000));
  await page.locator('#module-returns').click();
  await page.locator('#fin-filter-product').selectOption(product);
  await page.getByRole('heading',{name:'Period Cash Flow',exact:true}).waitFor();
  await page.reload();
  await page.getByRole('heading',{name:'Period Cash Flow',exact:true}).waitFor();
  const reloaded=await calculation();
  assert.equal(reloaded.snapshotSha256,finished.snapshotSha256);
  assert.equal(reloaded.calculationSha256,finished.calculationSha256);
  await page.getByText('-55,178.68 CNY',{exact:true}).waitFor();
  await shot(page,'08-new-project-returns');
  return {scope:'Product A',reportingCurrency:finished.calculation.currency,originalCurrency:input.currency,source:input.conversion.commitment.reference,
    pending,complete,initialReturn:npv(before).displayValue,finalReturn:npv(finished).displayValue,
    before:{[period]:metrics(before,period),[payment]:metrics(before,payment)},after:{[period]:metrics(finished,period),[payment]:metrics(finished,payment)},
    sourceTraceVerified:true,reloaded:true};
}
