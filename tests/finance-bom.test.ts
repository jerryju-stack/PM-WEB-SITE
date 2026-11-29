import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bomWorkspace} from '../lib/finance-bom-workspace.ts';
import {addBusinessRecord} from '../lib/finance-business.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {capitalQuoteRows} from '../lib/finance-capital.ts';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {bomFixed,bomPeriod,bomSample,bomScenario} from './fixtures/finance-bom.ts';
import {httpFixture} from './http-fixture.ts';

const projection=(s:ReturnType<typeof bomScenario>,baseline?:ReturnType<typeof bomScenario>)=>bomWorkspace(s,calculateFinance(s),baseline);
const range={from:bomPeriod,to:bomPeriod};
const kpis=(view:ReturnType<typeof projection>)=>[view.metrics.piece,view.metrics.tooling,view.metrics.ratio,view.metrics.delta];
const field=(s:ReturnType<typeof bomScenario>,product:string,part:string,metric:string)=>
  s.inputs.find(row=>row.productKey===product&&row.conversion.partNumber===part&&row.metricKey==='p08.'+metric)!;
const clipDemand=(view:ReturnType<typeof projection>)=>view.lines.filter(row=>row.part==='CLP-008')
  .flatMap(row=>row.usage.map(usage=>Number(usage.demand)));
const newPart={collection:'business',recordType:'bom',productKey:'fdm20',marketKey:'eu',periodKey:bomPeriod,partNumber:'TEMP-1',
  reference:'Independent acceptance quote',currency:'CNY',assetKey:'chk-CLP-008',
  values:{part_quantity:bomFixed('1'),part_price:bomFixed('2'),landed_adjustment:bomFixed('0.1')}};

test('A1–A5 · exact project aggregates, independent sample arithmetic, shared quote and usage',()=>{
  const baseline=bomScenario(),initial=projection(baseline,baseline);
  assert.deepEqual(kpis(initial),['323.10','164260.00','53.85','0.00']);
  assert.equal(bomSample.length,32);
  assert.equal(bomSample.filter(row=>row[3]&&row[4]).length,8);
  // Independent cents calculation from the plan, independent of snapshot fields and calculation services.
  const fx=new Map([['CNY',1],['USD',7],['EUR',8],['JPY',0.05]]);
  const quoteCents=(productColumn:number,newLcdPrice?:number)=>bomSample.reduce((sum,row)=>sum+
    Number(row[productColumn])*Math.round(((row[0]==='FDM-LCD'&&newLcdPrice!==undefined?newLcdPrice:Number(row[5]))*
      fx.get(row[6])!+Number(row[7]))*100),0);
  const [fdm,ec]=[quoteCents(3),quoteCents(4)];
  assert.deepEqual([fdm,ec],[45140,13066]);
  assert.equal((fdm*12000+ec*8000)/100,6462080);
  assert.equal((quoteCents(3,25.50)*12000+ec*8000)/100,6378080);
  assert.equal(bomSample.reduce((sum,row)=>sum+Number(row[8]),0),164260);
  assert.deepEqual(initial.products.map(product=>[product.piece,product.direct,product.pieces]),[
    ['451.40','5416800.00','12000'],['130.66','1045280.00','8000']]);
  assert.deepEqual(initial.lines.reduce<Record<string,number>>((counts,row)=>({...counts,[row.product]:(counts[row.product]??0)+1}),{fdm20:0,ec20:0}),{fdm20:20,ec20:20});
  assert.equal(new Set(initial.lines.map(row=>row.part)).size,32);
  assert.deepEqual(clipDemand(initial),[48000,16000]);
  assert.equal(capitalQuoteRows(baseline).filter(row=>row.conversion.assetKey==='chk-CLP-008').length,1);
  const lcd=field(baseline,'fdm20','FDM-LCD','part_price');
  const clip=field(baseline,'fdm20','CLP-008','part_quantity');
  const tool=field(baseline,'fdm20','CLP-008','tooling');
  const change=(key:string,value:string,scale?:number)=>projection(applyFinanceChanges(baseline,
    [{collection:'inputs',key,periodKey:bomPeriod,value:bomFixed(value,scale)}],range).candidate,baseline);
  const lower=change(lcd.key,'25.50');
  assert.deepEqual(kpis(lower),['318.90','164260.00','53.15','-84000.00']);
  assert.equal(initial.lines.find(line=>line.part==='FDM-LCD')!.cost,'188.500000000000');
  assert.equal(lower.lines.find(line=>line.part==='FDM-LCD')!.cost,'181.500000000000');
  assert.equal(lower.products.find(row=>row.key==='fdm20')!.piece,'444.40');
  assert.equal(lower.metrics.direct,'6378080.00');
  const tooling=change(tool.key,'1400',2);
  assert.deepEqual(kpis(tooling),['323.10','164460.00','53.85','0.00']);
  assert.deepEqual(tooling.lines.filter(row=>row.part==='CLP-008').map(row=>row.tooling?.value),[bomFixed('1400',2),bomFixed('1400',2)]);
  assert.deepEqual(clipDemand(tooling),[48000,16000]);
  const usage=change(clip.key,'5');
  assert.deepEqual(clipDemand(usage),[60000,16000]);
  assert.deepEqual(kpis(usage),['323.40','164260.00','53.90','6000.00']);
  const separate=projection(bomScenario(true));
  const clips=separate.lines.filter(row=>row.part==='CLP-008');
  assert.equal(new Set(clips.map(row=>row.asset)).size,2);
  assert.equal(separate.metrics.tooling,'165460.00');
  assert.equal(clips.reduce((sum,row)=>sum+Number(row.tooling!.value.coefficient)/100,0),2400);
});

test('First tooling on an existing BOM line distinguishes missing from zero and shares one quote across years',()=>{
  const snapshot=bomScenario(),year2='year-2';
  snapshot.periods.push({key:year2,label:'2028',metadata:{ordinal:2,calendarYear:2028}});
  const {assetKey,periodKey,...part}=newPart;
  addBusinessRecord(snapshot,part,[periodKey,year2]);
  const original=projection(snapshot);
  const lines=original.lines.filter(line=>line.part===part.partNumber);
  assert.equal(lines.length,2);
  assert.ok(lines[0].toolingEntry);
  assert.equal(lines[0].toolingEntry,lines[1].toolingEntry);
  assert.ok(lines.every(line=>line.tooling===null));
  const command={collection:'bomTooling',key:lines[0].quantity!.key,periodKey,value:bomFixed('0',2)};
  const zero=applyFinanceChanges(snapshot,[command],range);
  assert.equal(zero.fields[0].before,null);
  assert.deepEqual(zero.fields[0].after,bomFixed('0',2));
  const confirmed=projection(zero.candidate);
  const quotes=confirmed.lines.filter(line=>line.part===part.partNumber).map(line=>line.tooling!);
  assert.equal(quotes[0].key,quotes[1].key);
  assert.deepEqual(quotes[0].value,bomFixed('0',2));
  assert.equal(confirmed.metrics.knownTooling,original.metrics.knownTooling);
  assert.deepEqual(confirmed.metrics.toolingIssues,[]);
  const revise={collection:'inputs',key:quotes[0].key,periodKey,value:bomFixed('185.50',2)};
  const revised=projection(applyFinanceChanges(zero.candidate,[revise],range).candidate);
  assert.equal(revised.metrics.knownTooling,'164445.50');
  const costs=(view:typeof original)=>new Map(view.lines.map(line=>[line.id,line.cost]));
  assert.deepEqual(costs(revised),costs(original));
  assert.equal(revised.metrics.direct,original.metrics.direct);
  for(const invalid of [{...command,value:bomFixed('-1',2)},{...command,value:bomFixed('1.001')},{...command,periodKey:year2},
    {...command,key:field(snapshot,'fdm20','CLP-008','part_quantity').key}]){
    assert.throws(()=>applyFinanceChanges(snapshot,[invalid],range));
  }
  assert.throws(()=>applyFinanceChanges(snapshot,[command,{...command,key:lines[1].quantity!.key,periodKey:year2}],{from:periodKey,to:year2}));
  assert.throws(()=>applyFinanceChanges(zero.candidate,[command],range));
});

test('A8–A9 · missing coverage, zero values, distinct units and constant current FX and mix',()=>{
  const baseline=bomScenario();
  const missingQuote=bomScenario();
  missingQuote.inputs=missingQuote.inputs.filter(row=>row!==field(missingQuote,'fdm20','FDM-LCD','part_price'));
  const quote=projection(missingQuote,baseline);
  assert.deepEqual(kpis(quote),[null,'164260.00',null,null]);
  assert.ok(quote.metrics.materialIssues.includes('Missing supplier quote'));
  assert.equal(quote.metrics.knownDirect,'4200080.00');
  const noFx=bomScenario();noFx.inputs=noFx.inputs.filter(row=>row.key!=='test-fx-USD');
  assert.ok(projection(noFx,baseline).metrics.materialIssues.includes('Missing quote FX'));
  const absentBom=bomScenario();absentBom.inputs=absentBom.inputs.filter(row=>row.module!=='bom'||row.productKey!=='ec20');
  assert.ok(projection(absentBom,baseline).metrics.materialIssues.includes('Forecast scope has no itemized BOM'));
  const noSales=bomScenario();
  for(const row of noSales.inputs)if(row.metricKey==='p08.sales_price')row.value=bomFixed('0');
  assert.deepEqual(kpis(projection(noSales,baseline)),['323.10','164260.00',null,'0.00']);
  assert.equal(projection(noSales,baseline).metrics.direct,'6462080.00');
  assert.equal(projection(baseline).metrics.delta,null);
  const updated=bomScenario();
  updated.inputs.find(row=>row.key==='test-fx-USD')!.value=bomFixed('8');
  updated.inputs.find(row=>row.productKey==='ec20'&&row.metricKey==='p08.vehicles')!.value=bomFixed('13000');
  assert.equal(projection(updated,baseline).metrics.delta,'0.00');
  const {periodKey:_period,...record}=newPart;
  const secondMarket={...record,marketKey:'na',partNumber:'REGIONAL'};
  updated.markets.push({key:'na',label:'North America',metadata:{productKey:'fdm20'}});
  addBusinessRecord(updated,{collection:'business',recordType:'commercial',productKey:'fdm20',marketKey:'na',currency:'CNY',
    reference:'Additional market',values:{vehicles:bomFixed('100'),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed('750')}},[bomPeriod]);
  const shared={...secondMarket,marketKey:null,partNumber:'CLP-008-ALT',partUnit:'meters'};
  addBusinessRecord(updated,secondMarket,[bomPeriod]);addBusinessRecord(updated,shared,[bomPeriod]);
  const row=projection(updated).lines.find(row=>row.part==='CLP-008-ALT')!;
  assert.deepEqual(row.usage.map(usage=>usage.demand),['12000','100']);
  assert.equal(row.unit,'meters');
  const zero=bomScenario();
  for(const row of zero.inputs)if(row.metricKey==='p08.tooling')row.value=bomFixed('0',2);
  assert.equal(projection(zero).metrics.tooling,'0.00');
  const duplicate=bomScenario(),tool=field(duplicate,'fdm20','CLP-008','tooling');
  duplicate.inputs.push({...tool,key:'conflicting-tooling-quote',value:bomFixed('1234',2)});
  assert.equal(projection(duplicate).metrics.tooling,null);
  assert.ok(projection(duplicate).metrics.toolingIssues.includes('Conflicting supplier tooling quotes'));
});

test('A6–A9 · project horizon and compact batches with a precise year on each change',()=>{
  const baseline=bomScenario(),year2='year-2';
  baseline.periods.push({key:year2,label:'2028',metadata:{ordinal:2,calendarYear:2028}});
  for(const input of baseline.inputs.filter(row=>row.periodKey===bomPeriod&&!row.metricKey.startsWith('p08.'))){
    baseline.inputs.push({...input,key:input.key+':2028',periodKey:year2,
      value:input.metricKey==='volume'?bomFixed('0'):input.value});
  }
  addBusinessRecord(baseline,{collection:'business',recordType:'commercial',productKey:'fdm20',marketKey:'eu',currency:'CNY',
    reference:'2028 acceptance forecast',values:{vehicles:bomFixed('1000'),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed('800')}},[year2]);
  const {periodKey:_period,...record}=newPart;
  addBusinessRecord(baseline,{...record,partNumber:'CLP-008',marketKey:null,
    values:{part_quantity:bomFixed('2'),part_price:bomFixed('0.48'),landed_adjustment:bomFixed('0.02')}},[year2]);
  const initial=projection(baseline,baseline);
  assert.equal(initial.metrics.pieces,'21000');
  assert.equal(initial.metrics.direct,'6463080.00');
  assert.equal(initial.metrics.sales,'12800000.00');
  assert.equal(initial.metrics.tooling,'164260.00');
  assert.equal(initial.metrics.delta,'0.00');
  const year1Price=field(baseline,'fdm20','FDM-LCD','part_price').key;
  const year2Clip=baseline.inputs.find(row=>row.periodKey===year2&&row.metricKey==='p08.part_quantity')!;
  const edits=[{collection:'inputs',key:year1Price,value:bomFixed('25.50'),periodKey:bomPeriod},
    {collection:'inputs',key:year2Clip.key,value:bomFixed('3'),periodKey:year2}];
  const update=applyFinanceChanges(baseline,edits,{from:bomPeriod,to:year2});
  assert.deepEqual(update.fields.map(row=>row.period),[bomPeriod,year2]);
  assert.equal(projection(update.candidate,baseline).metrics.delta,'-83500.00');
  assert.throws(()=>applyFinanceChanges(baseline,[{...edits[0],periodKey:year2}],{from:bomPeriod,to:year2}),/does not belong to the requested period/);
});

test('A6–A7 · real HTTP batch validation, frozen Case, concurrent draft, retry and persisted read',async()=>{
  const fixture=await httpFixture();
  try{
    const {data:project}=await fixture.call('projects',{title:'BOM v7 test'},fixture.cookie);
    const path='projects/'+project.id+'/finance';
    const call=(route:string,body?:unknown,cookie=fixture.cookie,method?:string)=>fixture.call(path+route,body,cookie,method);
    const command=(reason:string)=>({reason,requestKey:randomUUID()});
    const s=bomScenario();
    const original=await call('/shared-draft',{...command('Initialize'),snapshot:s});
    assert.equal(original.status,201,JSON.stringify(original.data));
    const originalPath='/versions/'+original.data.id;
    const frozen=await call(originalPath+'/freeze',{...command('Approve baseline'),revision:0,stateRevision:0});
    assert.equal(frozen.status,200,JSON.stringify(frozen.data));
    const other=(await fixture.call('login',{id:'admin',password:'Isolated-Http-Test-2026'})).cookie;
    const opened=await Promise.all([call('/shared-draft',command('Open A')),call('/shared-draft',command('Open B'),other)]);
    assert.equal(opened[0].data.id,opened[1].data.id);
    assert.equal(opened[0].data.parentId,original.data.id);
    const id=opened[0].data.id,draftPath='/versions/'+id,workspace='/workspace?module=bom&version='+id;
    const before=(await call(workspace)).data;
    assert.deepEqual(kpis(before.bom),['323.10','164260.00','53.85','0.00']);
    const lcd=field(s,'fdm20','FDM-LCD','part_price').key;
    const ec=field(s,'ec20','CLP-008','part_quantity').key;
    const update=(key:string,value:string)=>({collection:'inputs',key,periodKey:bomPeriod,value:bomFixed(value)});
    const preview=async(changeSet:unknown[],cookie=fixture.cookie)=>call(draftPath+'/preview?view=panel',
      {...command('Preview batch'),revision:0,effectivePeriod:range,changeSet},cookie);
    const payload=(result:any,changeSet:unknown[])=>({...command('Save batch'),revision:0,effectivePeriod:range,changeSet,
      candidateSha256:result.candidateSha256,previewCalculationVersion:result.calculationVersion});
    const changes=[newPart,update(lcd,'25.50'),update(ec,'3')];
    const invalid=await preview([...changes,{...newPart,partNumber:'BROKEN',assetKey:'unavailable'}]);
    assert.equal(invalid.status,400,JSON.stringify(invalid.data));
    assert.deepEqual((await call(workspace)).data.bom,before.bom);
    const [a,b]=await Promise.all([preview(changes),preview([update(lcd,'25')],other)]);
    assert.equal(a.status,200,JSON.stringify(a.data));assert.equal(b.status,200,JSON.stringify(b.data));
    assert.deepEqual(kpis(a.data.bom.before),['323.10','164260.00','53.85','0.00']);
    assert.equal(a.data.bom.after.lines.length,41);
    assert.equal(a.data.fields.length,5);
    assert.equal(a.data.saveBlocked,false);
    const wrong=await call(draftPath,payload(a.data,[...changes.slice(0,2),update(ec,'4')]),fixture.cookie,'PUT');
    assert.equal(wrong.status,409);
    assert.deepEqual((await call(workspace)).data.bom,before.bom);
    const body=payload(a.data,changes);
    const saved=await call(draftPath,body,fixture.cookie,'PUT');
    assert.equal(saved.status,200,JSON.stringify(saved.data));
    assert.equal((await call(draftPath,payload(b.data,[update(lcd,'25')]),other,'PUT')).status,409);
    assert.deepEqual((await call(draftPath,body,fixture.cookie,'PUT')).data,saved.data);
    assert.equal((await call(draftPath+'/changes')).data.changes.filter((change:any)=>change.operation==='save').length,1);
    const latest=(await call(workspace+'&saveRequestKey='+body.requestKey)).data;
    assert.deepEqual(latest.bom,a.data.bom.after);
    assert.deepEqual(latest.commercialSaveReceipt,saved.data);
    const approved=(await call('/workspace?module=bom&version='+original.data.id)).data;
    assert.equal(approved.canAdd,false);assert.deepEqual(kpis(approved.bom),['323.10','164260.00','53.85',null]);
    assert.equal(approved.bom.lines.find((row:any)=>row.part==='FDM-LCD').price.value.coefficient,'26500000000000');
    assert.equal((await call(originalPath,{...body,requestKey:randomUUID(),revision:frozen.data.revision},fixture.cookie,'PUT')).status,409);
  }finally{await fixture.stop();}
});
