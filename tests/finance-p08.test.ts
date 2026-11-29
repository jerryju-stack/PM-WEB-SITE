import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {calculateFinance,compareCalculations} from '../lib/finance-calculation.ts';
import {addBusinessRecord,businessInputs} from '../lib/finance-business.ts';
import {commercialWorkspace,factoryCostWorkspace} from '../lib/finance-commercial-workspace.ts';
import {salesForecastPeriods} from '../lib/finance-commercial-years.ts';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {openStore} from '../lib/database.ts';
import {financeService} from '../lib/finance.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
import {fixedValue,p08Scenario} from './fixtures/finance-p08.ts';
import {addInput} from './fixtures/finance-p06.ts';

const period={from:'year-1',to:'year-1'};

test('Sales horizon starts empty, reuses financial years and closes every market without erasing its demand assumptions',()=>{
  const initial=p08Scenario();
  initial.periods[1].metadata.calendarYear=2027;
  const empty={...initial,inputs:[],periods:[initial.periods.find(p=>p.key===initial.policy.cashFlowOriginPeriod)!]};
  const append=(calendarYear:number)=>({collection:'commercialYear',action:'append',calendarYear});
  const remove=(periodKey:string)=>({collection:'commercialYear',action:'remove',periodKey});
  const origin={from:empty.policy.cashFlowOriginPeriod,to:empty.policy.cashFlowOriginPeriod};
  assert.equal(salesForecastPeriods(empty).length,0);
  const started=applyFinanceChanges(empty,[append(2030)],origin).candidate;
  assert.deepEqual(salesForecastPeriods(started).map(p=>p.label),['2030']);
  assert.throws(()=>applyFinanceChanges(started,[append(2032)],origin),/immediately after 2030/);
  const ended=applyFinanceChanges(started,[remove('operating-2030')],origin).candidate;
  assert.equal(salesForecastPeriods(ended).length,0);
  assert.deepEqual(applyFinanceChanges(ended,[append(2030)],origin).candidate.periods.map(p=>p.key),started.periods.map(p=>p.key));

  const closed=applyFinanceChanges(initial,[remove('year-1')],period).candidate;
  const reopened=applyFinanceChanges(closed,[append(2027)],period).candidate;
  for(const previous of initial.inputs.filter(row=>row.metricKey==='p08.vehicles')){
    assert.deepEqual(reopened.inputs.find(row=>row.key===previous.key),previous);
    const quantity=reopened.inputs.find(row=>row.metricKey==='p08.planned_volume'&&row.productKey===previous.productKey&&
      row.periodKey===previous.periodKey&&row.marketKey===previous.marketKey);
    assert.equal(quantity?.value.coefficient,'0');
  }
  assert.equal(commercialWorkspace(reopened,calculateFinance(reopened),businessInputs(reopened)).yearImpact[0].volume,'0');
});

test('Shared demand uses an explicit reference and re-opening the sales year does not restore closed sales',()=>{
  const before=p08Scenario();
  before.periods[1].metadata.calendarYear=2027;
  before.markets[0].metadata={};
  before.products.push({key:'product-b',label:'Another product',metadata:{active:true}});
  const values={vehicles:fixedValue(1000),configuration:fixedValue(1),units_per_vehicle:fixedValue(1),sales_price:fixedValue(20)};
  const fields={marketKey:'eu',reference:'Sales quote EU-1',currency:'CNY'};
  addBusinessRecord(before,{collection:'business',recordType:'commercial',productKey:'product-b',...fields,values},['year-1']);
  const demand={collection:'commercialDemand',key:'demand-explicit',vehicle:'Programme A',marketKey:'eu',
    periodKey:'year-1',reference:'Sales quote EU-1',value:fixedValue(1000)};
  const created=applyFinanceChanges(before,[demand],period).candidate;
  const {vehicles,...fitment}=values;
  const linked=applyFinanceChanges(created,[{collection:'commercial',action:'update',productKey:'product-a',periodKey:'year-1',
    ...fields,values:fitment,forecastInput:true,sharedDemandKey:demand.key}],period).candidate;
  const changed=applyFinanceChanges(linked,[{...demand,value:fixedValue(1002)}],period).candidate;
  const report=calculateFinance(changed);
  assert.equal(report.products['product-a'].periodic[1].volume.displayValue,'1002');
  assert.equal(report.products['product-b'].periodic[1].volume.displayValue,'1000');
  assert.equal(changed.inputs.find(row=>row.productKey==='product-b'&&row.metricKey==='p08.vehicles')?.value.coefficient,'1000000000000000');
  const closed=applyFinanceChanges(changed,[{collection:'commercialYear',action:'remove',periodKey:'year-1'}],period).candidate;
  const open=applyFinanceChanges(closed,[{collection:'commercialYear',action:'append',calendarYear:2027}],period).candidate;
  assert.equal(calculateFinance(open).products['product-a'].periodic[1].volume.displayValue,'0');
  assert.equal(open.inputs.find(row=>row.key===demand.key)?.value.coefficient,'1002');
});

test('Operating year changes and partial forecasts share one revision with approval and reference checks',()=>{
  process.env.ADMIN_PASSWORD='Synthetic-P08-Commercial-Years';
  const store=openStore(mkdtempSync(join(tmpdir(),'finance-p08-years-')));
  const service=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'p08-commercial-years'};
  try{
    store.put('projects',{id:'demo',title:'Commercial years'});
    const initial=p08Scenario();
    initial.periods[1].metadata.calendarYear=2027;
    const draft=service.create(admin,'demo',{requestKey:'create',reason:'Seed approved Case',snapshot:initial},context);
    service.freeze(admin,'demo',draft.id,{requestKey:'approve',reason:'Approve parent',revision:0,stateRevision:service.project(admin,'demo').stateRevision},context);
    const child=service.openSharedDraft(admin,'demo',{requestKey:'open',reason:'Open shared draft'},context);
    const seller=accountService(store).create(admin,{id:'p08seller',password:'P08-Editor-Verification',role:'editor'},context)!;
    policy(store).setMember(admin,'demo',seller.id,'finance-commercial',context);
    const effectivePeriod={from:'year-1',to:'operating-2028'};
    const append={collection:'commercialYear',action:'append',calendarYear:2028};
    const quote={collection:'commercial',productKey:'product-a',marketKey:'eu',periodKey:'year-1',action:'update',currency:'CNY',forecastInput:true,
      reference:'New quotation',values:{vehicles:fixedValue(500),configuration:fixedValue(80,2),units_per_vehicle:fixedValue(2),
        sales_price:fixedValue(42),future_annual_reduction:fixedValue(2,2)}};
    const production={...quote,periodKey:'operating-2028',action:'add',reference:'',values:{planned_volume:fixedValue(810)}};
    const body={revision:0,requestKey:'preview-1',reason:'Append a year and change pricing',effectivePeriod,changeSet:[append,quote]};
    assert.throws(()=>service.panelPreview(store.get('users','p08seller'),'demo',child.id,body),(error:any)=>error.status===403);
    const preview=service.panelPreview(admin,'demo',child.id,body);
    assert.equal(preview.saveBlocked,false);
    assert.equal(preview.commercial?.after.markets.find(row=>row.period==='operating-2028')?.unitPrice,'41.16');
    const save={...body,requestKey:'save-1',candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion};
    const receipt=service.save(admin,'demo',child.id,save,context);
    assert.deepEqual(service.save(admin,'demo',child.id,save,context),receipt);
    assert.equal(service.get(admin,'demo',draft.id).snapshot.periods.length,2);
    const approval=()=>({requestKey:'approve-child',reason:'Approve forecast',revision:service.get(admin,'demo',child.id).revision,
      stateRevision:service.project(admin,'demo').stateRevision});
    assert.throws(()=>service.freeze(admin,'demo',child.id,approval(),context),/2028.*forecast before approval/);
    const submit=(revision:number,changeSet:unknown[],to='operating-2028')=>{
      const body={revision,requestKey:'preview-'+(revision+1),reason:'Review forecast',effectivePeriod:{from:'year-1',to},changeSet};
      const result=service.panelPreview(admin,'demo',child.id,body);
      assert.equal(result.saveBlocked,false);
      service.save(admin,'demo',child.id,{...body,requestKey:'save-'+(revision+1),
        candidateSha256:result.candidateSha256,previewCalculationVersion:result.calculationVersion},context);
      return result;
    };
    assert.equal(submit(1,[production]).commercial?.after.markets.find(row=>row.period==='operating-2028')?.revenue,'33339.60');
    assert.throws(()=>service.freeze(admin,'demo',child.id,approval(),context),/2028.*source reference/);
    const {future_annual_reduction,...quoteOnly}=quote.values;
    assert.equal(submit(2,[{...quote,values:quoteOnly}]).commercial?.after.markets.find(row=>row.period==='operating-2028')?.unitPrice,null);
    const direct={...production,action:'update',reference:'2028 RFQ',values:{planned_volume:fixedValue(810),sales_price:fixedValue(45)}};
    assert.equal(submit(3,[direct]).commercial?.after.markets.find(row=>row.period==='operating-2028')?.revenue,'36450.00');
    const remove={collection:'commercialYear',action:'remove',periodKey:'operating-2028'};
    const snapshot=service.get(admin,'demo',child.id).snapshot;
    const samePrice={...quote,values:{...quoteOnly,future_annual_reduction:fixedValue(0)}};
    const fixedNext=applyFinanceChanges(snapshot,[samePrice],period).candidate;
    const years=calculateFinance(fixedNext).products['product-a'].periodic;
    assert.equal(years[2].market_price_eu.displayValue,'45.0000','an independent quote terminates the preceding rule');
    const inherited={...production,action:'update',reference:direct.reference};
    const carry=applyFinanceChanges(fixedNext,[inherited],{from:'operating-2028',to:'operating-2028'}).candidate;
    assert.equal(calculateFinance(carry).products['product-a'].periodic[2].market_price_eu.displayValue,'42.0000','zero percent is an explicit carry rule');
    const {forecastInput,...legacyQuote}=quote;
    const legacy={...legacyQuote,values:{...quoteOnly,sales_price:fixedValue(43)}};
    const legacyEdit=applyFinanceChanges(carry,[legacy],period).candidate;
    assert.equal(calculateFinance(legacyEdit).products['product-a'].periodic[2].market_price_eu.displayValue,'43.0000',
      'legacy quote updates preserve an already saved future rule');
    const copy=structuredClone(snapshot);
    addInput(copy,'noncommercial-input','unit_material','8','operating-2028','product-a','CNY/piece');
    const closed=applyFinanceChanges(copy,[remove],period).candidate;
    assert.equal(closed.periods.length,copy.periods.length);
    assert.equal(closed.periods.find(p=>p.key===remove.periodKey)?.metadata.salesForecastClosed,true);
    assert.deepEqual(closed.inputs.find(row=>row.key==='noncommercial-input'),copy.inputs.find(row=>row.key==='noncommercial-input'));
    assert.deepEqual(closed.sources,copy.sources);
    for(const product of Object.values(calculateFinance(closed).products)){
      assert.equal(Number(product.periodic[2].volume.value),0);
      assert.equal(product.periodic[2].revenue.status,'ok');assert.equal(Number(product.periodic[2].revenue.value),0);
    }
    assert.throws(()=>applyFinanceChanges(snapshot,[{...remove,periodKey:'year-0'}],period),/last sales forecast year/);
    assert.throws(()=>applyFinanceChanges(closed,[direct],effectivePeriod),/Reopen the sales forecast year/);
    const reopened=applyFinanceChanges(closed,[append],effectivePeriod).candidate;
    assert.equal(reopened.periods.length,closed.periods.length);
    assert.equal(reopened.inputs.find(row=>row.metricKey==='p08.planned_volume'&&row.periodKey===remove.periodKey)?.value.coefficient,'0');
    service.freeze(admin,'demo',child.id,approval(),context);
    const next=service.openSharedDraft(admin,'demo',{requestKey:'open-next',reason:'Open next shared draft'},context);
    assert.ok(service.get(admin,'demo',next.id).snapshot.periods.some(row=>row.key==='operating-2028'&&row.metadata.ordinal===2));
  }finally{store.db.close();}
});
const sales=(year:number,action:'add'|'update',vehicles:number,price:{sales_price:ReturnType<typeof fixedValue>}|{annual_reduction:ReturnType<typeof fixedValue>},reference='Customer forecast')=>({
  collection:'commercial',productKey:'product-a',marketKey:'eu',periodKey:'year-'+year,action,reference,currency:'CNY',
  values:{vehicles:fixedValue(vehicles),configuration:fixedValue(8,1),units_per_vehicle:fixedValue(2),...price}
});

test('Annual forecast applies distinct years in sequence, carries discounts and preserves revised source history',()=>{
  const base=p08Scenario();
  for(const ordinal of [2,3])base.periods.push({key:'year-'+ordinal,label:String(2026+ordinal),metadata:{ordinal,calendarYear:2026+ordinal}});
  const range={from:'year-1',to:'year-3'};
  const initial=sales(1,'update',10000,{sales_price:fixedValue(100)});
  const second=sales(2,'add',12000,{annual_reduction:fixedValue(2,2)});
  const third=sales(3,'add',14000,{annual_reduction:fixedValue(2,2)});
  const setup=applyFinanceChanges(base,[second,initial],range).candidate;
  const quote={...initial,reference:'Customer quote V2',values:{...initial.values,sales_price:fixedValue(101)}};
  const changed=applyFinanceChanges(setup,[third,quote],range);
  assert.deepEqual([...new Set(changed.fields.map(field=>field.period))],['year-1','year-3']);
  const after=calculateFinance(changed.candidate).products['product-a'].periodic;
  assert.deepEqual(after.slice(1).map(row=>Number(row.market_revenue_eu.value)),[1616000,1900416,2172808.96]);
  assert.equal(after.slice(1).reduce((sum,row)=>sum+Number(row.market_revenue_eu.value),0).toFixed(2),'5689224.96');
  const source=changed.candidate.sources.find(source=>source.externalKey==='Customer quote V2')!;
  assert.equal(changed.fields.find(field=>field.metricKey==='p08.sales_price').referenceBefore,'Customer forecast');
  assert(changed.candidate.sources.some(previous=>(source.metadata.previousSourceKeys as string[]).includes(previous.key)&&previous.externalKey==='Customer forecast'));
  const fixed=sales(2,'update',12000,{sales_price:fixedValue(98)});
  const switched=applyFinanceChanges(changed.candidate,[fixed],range);
  assert(switched.fields.some(field=>field.metricKey==='p08.annual_reduction'&&field.after===null));
  const back=applyFinanceChanges(switched.candidate,[{...second,action:'update'}],range);
  assert(back.fields.some(field=>field.metricKey==='p08.sales_price'&&field.after===null));
  const secondQuote=applyFinanceChanges(setup,[quote,fixed],range).candidate;
  assert.equal(Number(calculateFinance(secondQuote).products['product-a'].periodic[2].market_revenue_eu.value),1881600);
  assert.throws(()=>applyFinanceChanges(setup,[quote,quote],range),/Duplicate/);
  assert.throws(()=>applyFinanceChanges(base,[third],range),/previous period/);
  assert.throws(()=>applyFinanceChanges(setup,[third,{...quote,currency:'USD'}],range),/Missing approved FX/);
  assert.equal(Number(calculateFinance(setup).products['product-a'].periodic[1].market_price_eu.value),100);
  assert.throws(()=>applyFinanceChanges(setup,[initial],range),/already match/);
  const referenceOnly=applyFinanceChanges(setup,[{...initial,reference:'Same values, new document'}],range);
  assert.equal(referenceOnly.fields.length,4);
});

test('Annual forecast preserves period-specific FX and a priced zero-volume market',()=>{
  const base=p08Scenario();
  base.periods.push({key:'year-2',label:'2028',metadata:{ordinal:2,calendarYear:2028}});
  for(const [period,rate] of [['year-1','7'],['year-2','8']]){
    const fx=addInput(base,'commercial-usd-'+period,'fx_to_base',rate,period,'product-a','CNY/USD');
    fx.productKey=null;fx.currency=null;fx.valueKind='rate';
  }
  const range={from:'year-1',to:'year-2'};
  const usd={...sales(1,'update',1000,{sales_price:fixedValue(15)}),currency:'USD'};
  const cut={...sales(2,'add',1200,{annual_reduction:fixedValue(2,2)}),currency:'USD'};
  const inherited=applyFinanceChanges(base,[cut,usd],range).candidate;
  const prices=(snapshot:ReturnType<typeof p08Scenario>)=>calculateFinance(snapshot).products['product-a'].periodic
    .slice(1).map(row=>Number(row.market_price_eu.value));
  assert.deepEqual(prices(inherited),[105,102.9]);
  const quote={...sales(2,'update',0,{sales_price:fixedValue(15)}),currency:'USD'};
  const zero=applyFinanceChanges(inherited,[quote],range).candidate;
  assert.deepEqual(prices(zero),[105,120]);
  const second=calculateFinance(zero).products['product-a'].periodic[2];
  assert.equal(Number(second.market_volume_eu.value),0);
  assert.equal(Number(second.market_revenue_eu.value),0);
  assert.throws(()=>applyFinanceChanges(inherited,[{...cut,action:'update',currency:'CNY'}],range),/quote currency/);
});
const row=(snapshot:ReturnType<typeof p08Scenario>,field:string,year='year-1')=>businessInputs(snapshot)
  .find(input=>input.metricKey==='p08.'+field&&input.periodKey===year)!;
const change=(snapshot:ReturnType<typeof p08Scenario>,field:string,value:number,scale=0)=>({collection:'inputs',key:row(snapshot,field).key,value:fixedValue(value,scale)});
const scenario=()=>p08Scenario();

test('Entered market pieces drive revenue, survive price-only edits, and can revert to vehicle assumptions',()=>{
  const command=sales(1,'update',500,{sales_price:fixedValue(40)});
  const enter=(pieces:number,scale=0)=>({...command,values:{...command.values,planned_volume:fixedValue(pieces,scale)}});
  const initial=applyFinanceChanges(scenario(),[enter(801)],period).candidate;
  const report=(snapshot:typeof initial)=>calculateFinance(snapshot).products['product-a'].periodic[1];
  assert.equal(Number(report(initial).volume.value),801);
  assert.equal(Number(report(initial).market_revenue_eu.value),32040);
  const repriced=applyFinanceChanges(initial,[sales(1,'update',500,{sales_price:fixedValue(41)})],period).candidate;
  assert.equal(Number(report(repriced).market_revenue_eu.value),32841);
  const zero=applyFinanceChanges(initial,[enter(0)],period).candidate;
  assert.equal(Number(report(zero).volume.value),0);
  assert.equal(Number(report(zero).market_revenue_eu.value),0);
  const reset=applyFinanceChanges(initial,[{...command,useCalculatedVolume:true}],period);
  assert(reset.fields.some(field=>field.metricKey==='p08.planned_volume'&&field.after===null));
  assert.equal(Number(report(reset.candidate).volume.value),800);
  const changed=applyFinanceChanges(initial,[sales(1,'update',550,{sales_price:fixedValue(40)})],period);
  assert.equal(Number(report(changed.candidate).volume.value),880);
  assert.throws(()=>applyFinanceChanges(initial,[enter(8015,1)],period),/whole number/);
  assert.throws(()=>applyFinanceChanges(initial,[enter(-1)],period),/nonnegative/);
});

test('Factory view distinguishes a recorded zero from a category with no forecast input',()=>{
  const snapshot=scenario();
  snapshot.inputs=snapshot.inputs.filter(input=>input.metricKey!=='p08.warranty');
  const report=calculateFinance(snapshot);
  const costs=factoryCostWorkspace(snapshot,report,businessInputs(snapshot),'year-1',null);
  assert.equal(report.products['product-a'].periodic[1].factory_warranty.displayValue,'0.00');
  assert.equal(costs.find(row=>row.field==='warranty')?.total,null);
  assert.equal(costs.find(row=>row.field==='warranty')?.unit,null);
  assert.equal(costs.find(row=>row.field==='packaging')?.total,'0.00');
  assert.equal(costs.find(row=>row.field==='packaging')?.unit,'0.0000');
});

test('Read-only commercial grid extends beyond production only above eight active forecast years',()=>{
  const snapshot=p08Scenario();
  const workspace=()=>commercialWorkspace(snapshot,calculateFinance(snapshot),businessInputs(snapshot));
  for(let ordinal=2;ordinal<=8;ordinal++){
    snapshot.periods.push({key:'year-'+ordinal,label:String(2026+ordinal),metadata:{ordinal}});
  }
  const short=workspace();
  assert.equal(short.extendedOverview,null);
  snapshot.periods.push({key:'year-9',label:'2035',metadata:{ordinal:9}});
  const long=workspace();
  assert.deepEqual(long.periods,short.periods);
  assert.deepEqual(long.products,short.products);
  assert(long.extendedOverview?.productYears.some(row=>row.product==='product-a'&&row.period==='year-9'&&row.unitPrice===null));
  snapshot.periods.at(-1)!.metadata.salesForecastClosed=true;
  assert.equal(workspace().extendedOverview,null);
});

test('Commercial schedule uses configured periods and preserves price evidence for a zero-volume market',()=>{
  const snapshot=scenario();
  addBusinessRecord(snapshot,{collection:'business',recordType:'commercial',productKey:'product-a',marketKey:'na',
    reference:'Zero-volume quote',currency:'CNY',values:{vehicles:fixedValue(0),units_per_vehicle:fixedValue(2),
      configuration:fixedValue(1),sales_price:fixedValue(33)}},['year-1']);
  const report=calculateFinance(snapshot),workspace=commercialWorkspace(snapshot,report,businessInputs(snapshot));
  assert.deepEqual(workspace.periods.map(item=>item.key),['year-1']);
  assert.equal(workspace.products[0].years[0].volume,'1000');
  assert.equal(workspace.products[0].years[0].unitPrice,'20.00');
  const market=workspace.markets.find(item=>item.market==='na');
  assert.equal(market?.volume,'0');
  assert.equal(market?.unitPrice,'33.00');
  assert.equal(market?.revenue,'0');
  assert.equal(report.products['product-a'].periodic[1].market_revenue_na.displayValue,'0.00');
});

test('P08 T3 applies quantity once, separates tooling and retains part price, period and source',()=>{
  const before=scenario(),part=row(before,'part_price');
  const edit=applyFinanceChanges(before,[change(before,'part_price',5)],period),after=edit.candidate;
  const original=calculateFinance(before),revised=calculateFinance(after),diff=compareCalculations(original,revised);
  const product=diff.products['product-a'].periodic[1];
  assert.equal(product.unit_material.delta.displayValue,'2.0000');
  assert.equal(product.material.delta.displayValue,'2000.00');
  assert.equal(diff.metrics.operating_profit.delta.displayValue,'-2000.00');
  assert.equal(diff.periodic[1].cash_flow.delta.displayValue,'-2000.00');
  assert.equal(diff.metrics.npv.delta.displayValue,'-1818.18');
  assert.equal(edit.fields[0].sourceKey,part.sourceKey);
  assert.equal(edit.fields[0].period,'year-1');
  assert.equal(part.conversion.partNumber,'T3-CLIP');
  assert.equal(row(after,'tooling').conversion.assetKey,'tool:T3-CLIP:01');
  assert.equal(original.periodic[1].cash_flow.displayValue,'9900.00','tooling and allocation are excluded from operating cash');
  assert.equal(original.metrics.operating_profit.displayValue,'9850.00');
});

test('P08 market demand, configuration, unit count and weighted selling price feed project totals',()=>{
  const before=scenario();
  addBusinessRecord(before,{collection:'business',recordType:'commercial',productKey:'product-a',marketKey:'na',reference:'North America quote',
    currency:'CNY',values:{vehicles:fixedValue(400),configuration:fixedValue(5,1),units_per_vehicle:fixedValue(2),sales_price:fixedValue(25)}},['year-1']);
  addBusinessRecord(before,{collection:'business',recordType:'bom',productKey:'product-a',marketKey:'na',reference:'North America material',partNumber:'NA-002',
    currency:'CNY',values:{part_quantity:fixedValue(1),part_price:fixedValue(10),landed_adjustment:fixedValue(0)}},['year-1']);
  const report=calculateFinance(before);
  assert.equal(report.products['product-a'].periodic[1].volume.displayValue,'1400');
  assert.equal(report.metrics.revenue.displayValue,'30000.00');
  assert.equal(report.products['product-a'].periodic[1].material.displayValue,'12000.00');
  const after=applyFinanceChanges(before,[change(before,'sales_price',22)],period).candidate;
  assert.equal(compareCalculations(report,calculateFinance(after)).metrics.revenue.delta.displayValue,'2000.00');
  const costs=applyFinanceChanges(before,[change(before,'variable',125,2)],period).candidate;
  assert.equal(compareCalculations(report,calculateFinance(costs)).metrics.operating_profit.delta.displayValue,'-350.00');
  const allocation=applyFinanceChanges(before,[change(before,'allocation',7500,2)],period).candidate;
  assert.equal(compareCalculations(report,calculateFinance(allocation)).metrics.operating_profit.delta.displayValue,'-25.00');
  assert.equal(compareCalculations(report,calculateFinance(allocation)).metrics.npv.delta.displayValue,'0.00');
});

test('P08 quote FX is period-specific, rejects missing rates and does not count the same tooling twice',()=>{
  const s=scenario(),price=row(s,'part_price');
  const quote={...change(s,'part_price',2),currency:'USD'};
  assert.throws(()=>applyFinanceChanges(s,[quote],period),/Missing approved FX/);
  addInput(s,'usd-1','fx_to_base','3','year-1','product-a','CNY/USD');
  const fx=s.inputs.at(-1)!;fx.productKey=null;fx.currency=null;fx.valueKind='rate';
  const revised=applyFinanceChanges(s,[quote],period);
  assert.equal(row(revised.candidate,'part_price').currency,'USD');
  assert.equal(revised.fields[0].beforeCurrency,price.currency);
  assert.equal(compareCalculations(calculateFinance(s),calculateFinance(revised.candidate)).products['product-a'].periodic[1].unit_material.delta.displayValue,'4.0000');
  assert.throws(()=>addBusinessRecord(s,{collection:'business',recordType:'bom',productKey:'product-a',marketKey:'eu',reference:'Duplicate tool',
    currency:'CNY',partNumber:'SECOND',assetKey:'tool:T3-CLIP:01',values:{part_quantity:fixedValue(1),part_price:fixedValue(2),landed_adjustment:fixedValue(0),tooling:fixedValue(700)}},['year-1']),/unique asset reference/);
  assert.throws(()=>addBusinessRecord(s,{collection:'business',recordType:'bom',productKey:'product-a',marketKey:null,reference:'Duplicate shared part',
    currency:'CNY',partNumber:'T3-CLIP',values:{part_quantity:fixedValue(1),part_price:fixedValue(2),landed_adjustment:fixedValue(0)}},['year-1']),/overlapping shared market/);
  assert.throws(()=>applyFinanceChanges(s,[change(s,'part_quantity',-1)],period),/nonnegative/);
  assert.throws(()=>applyFinanceChanges(s,[change(s,'part_quantity',1)],{from:'year-0',to:'year-1'}),/every selected period/);
});

test('P08 annual reduction carries from the previous quote with no retroactive change',()=>{
  const s=scenario();
  for(let ordinal=2;ordinal<=3;ordinal++){
    const periodKey='year-'+ordinal;
    s.periods.push({key:periodKey,label:String(2026+ordinal),metadata:{ordinal,calendarYear:2026+ordinal}});
    s.inputs.push(...s.inputs.filter(input=>input.periodKey==='year-1'&&!input.metricKey.startsWith('p08.')).map(input=>({...input,key:input.key+':'+ordinal,periodKey})));
    addBusinessRecord(s,{collection:'business',recordType:'commercial',productKey:'product-a',marketKey:'eu',reference:'Annual sales plan',
      currency:'CNY',values:{vehicles:fixedValue(1000),configuration:fixedValue(1),units_per_vehicle:fixedValue(1),annual_reduction:fixedValue(5,2)}},[periodKey]);
  }
  const changed=applyFinanceChanges(s,[{collection:'inputs',key:row(s,'annual_reduction','year-2').key,value:fixedValue(10,2)}],{from:'year-2',to:'year-3'}).candidate;
  const summary=calculateFinance(changed);
  assert.deepEqual(summary.products['product-a'].periodic.slice(1).map(p=>p.unit_sales.displayValue),['20.0000','18.0000','16.2000']);
  assert.deepEqual(compareCalculations(calculateFinance(s),summary).periodic.slice(1).map(p=>p.reported_revenue.delta.displayValue),['0.00','-1000.00','-1850.00']);
});

test('P08 supplier price, sales price and factory changes preview without writes, save atomically and reproduce after reopen',()=>{
  process.env.ADMIN_PASSWORD='Synthetic-P08-Verification';
  const directory=mkdtempSync(join(tmpdir(),'finance-p08-'));
  const store=openStore(directory),service=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'p08-tests'};
  store.put('projects',{id:'demo',title:'P08 Test'});
  const base=scenario();
  const version=service.create(admin,'demo',{requestKey:'p08-create',reason:'P08 synthetic baseline',snapshot:base},context);
  const entries=accountService(store);
  const buyer=entries.create(admin,{id:'p08buyer',password:'P08-Buyer-Verification',role:'editor'},context)!;
  policy(store).setMember(admin,'demo',buyer.id,'finance-bom',context);
  let expected='';
  try {
    const changes=[['part_price',5,0],['sales_price',22,0],['variable',125,2]] as const;
    for(const [revision,[field,value,scale]] of changes.entries()){
      const body={revision,requestKey:'preview-'+field,reason:'Isolated '+field,effectivePeriod:period,changeSet:[change(base,field,value,scale)]};
      const liveBuyer=store.get('users','p08buyer');
      const actor=field==='part_price'?liveBuyer:admin;
      if(field!=='part_price')assert.throws(()=>service.preview(liveBuyer,'demo',version.id,body),(error:any)=>error.status===403);
      const count=store.db.prepare('SELECT total_changes() AS count').get()!.count;
      const preview=service.preview(actor,'demo',version.id,body);
      assert.equal(preview.calculationVersion,'P08.1');assert.equal(preview.saveBlocked,false);
      assert.equal(store.db.prepare('SELECT total_changes() AS count').get()!.count,count);
      assert.equal(preview.comparison.metrics.operating_profit.delta.displayValue,field==='part_price'?'-2000.00':field==='sales_price'?'2000.00':'-250.00');
      const payload={...body,requestKey:'save-'+field,previewCalculationVersion:preview.calculationVersion,candidateSha256:preview.candidateSha256};
      const save=service.save(actor,'demo',version.id,payload,context);
      expected=preview.calculationSha256;
      assert.equal(save.calculationSha256,expected);
      assert.equal(service.calculation(actor,'demo',version.id).calculationSha256,expected);
      assert.deepEqual(service.save(actor,'demo',version.id,payload,context),save);
      assert.throws(()=>service.save(actor,'demo',version.id,{...payload,requestKey:'stale-'+field},context),/revision conflict/);
    }
  } finally {store.db.close();}
  const reopened=openStore(directory);
  try {
    assert.equal(financeService(reopened).calculation(reopened.get('users','admin'),'demo',version.id).calculationSha256,expected);
  } finally {reopened.db.close();}
});

test('P08 procurement can add a sourced BOM row without version-wide write privileges',()=>{
  process.env.ADMIN_PASSWORD='Synthetic-P08-New-Record';
  const store=openStore(mkdtempSync(join(tmpdir(),'finance-p08-add-'))),service=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'p08-add'};
  try {
    store.put('projects',{id:'demo',title:'P08 Record'});
    const draft=service.create(admin,'demo',{requestKey:'draft',reason:'Seed draft',snapshot:scenario()},context);
    const buyer=accountService(store).create(admin,{id:'p08entry',password:'P08-Entry-Verification',role:'editor'},context)!;
    policy(store).setMember(admin,'demo',buyer.id,'finance-bom',context);
    const actor=store.get('users','p08entry');
    const addition={collection:'business',recordType:'bom',productKey:'product-a',marketKey:'eu',currency:'CNY',partNumber:'ADDED-01',
      reference:'Supplier quote Q-02',values:{part_quantity:fixedValue(2),part_price:fixedValue(3),landed_adjustment:fixedValue(1)}};
    const body={revision:0,requestKey:'add-preview',reason:'Add new sourced part',effectivePeriod:period,changeSet:[addition]};
    const preview=service.preview(actor,'demo',draft.id,body);
    assert.equal(preview.fields.length,3);assert.equal(preview.fields[0].before,null);
    assert.equal(preview.comparison.products['product-a'].periodic[1].unit_material.delta.displayValue,'8.0000');
    assert.equal(preview.comparison.metrics.operating_profit.delta.displayValue,'-8000.00');
    const save={...body,requestKey:'add-save',previewCalculationVersion:preview.calculationVersion,candidateSha256:preview.candidateSha256};
    const receipt=service.save(actor,'demo',draft.id,save,context);
    assert.equal(receipt.calculationSha256,preview.calculationSha256);
    assert.deepEqual(service.save(actor,'demo',draft.id,save,context),receipt);
    const saved=service.get(actor,'demo',draft.id).snapshot;
    assert.equal(saved.sources.filter(source=>source.externalKey==='Supplier quote Q-02').length,1);
    assert.equal(saved.inputs.filter(input=>input.conversion.partNumber==='ADDED-01').length,3);
    assert.throws(()=>service.preview(actor,'demo',draft.id,{...body,revision:1}),/already exists/);
  } finally {store.db.close();}
});
