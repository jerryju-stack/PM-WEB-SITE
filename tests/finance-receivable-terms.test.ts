import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {receivableTermsImpact,receivableTermsIndex} from '../lib/finance-receivable-terms.ts';
import {p10Scenario} from './fixtures/finance-p10.ts';

const range={from:'year-0',to:'year-2'};
const apply=(s:ReturnType<typeof p10Scenario>,...changes:unknown[])=>applyFinanceChanges(s,changes,range);
const shared=(period:string,days:string,contract:string|null=null)=>({collection:'receivableTerms',
  record:{kind:'shared',customer:'OEM-01',contract,period,days,reference:'Signed quote '+period}});
const oldTerms=(productKey:string,receivableDays:string)=>({collection:'capital',record:{kind:'terms',
  productKey,period:'year-1',receivableDays,payableDays:'30',inventoryDays:'15',days:360,tax:'0.2',release:false,reference:productKey+' legacy quote'}});

test('Customer terms change only the linked product and effective periods; a legacy product source requires proof',()=>{
  const seed=p10Scenario(),oldInputs=[...seed.inputs];
  for(const key of ['b','c']){
    seed.products.push({key:'product-'+key,label:'Product '+key.toUpperCase(),metadata:{active:true}});
    seed.lines.push({key:'line-'+key,label:'Line '+key,metadata:{productKey:'product-'+key}});
    seed.inputs.push(...oldInputs.map(row=>({...row,key:row.key+':'+key,productKey:'product-'+key,lineKey:row.lineKey?'line-'+key:null})));
  }
  const start=apply(seed,oldTerms('product-a','75'),oldTerms('product-b','75'),oldTerms('product-c','60'),shared('year-1','75')).candidate;
  const index=receivableTermsIndex(start);
  const assignment=(product:string,mode='inherit',contract:string|null=null)=>({collection:'receivableTerms',record:{
    kind:'assignment',product,customer:'OEM-01',contract,period:'year-1',mode,days:mode==='exception'?'60':null,
    reference:'Signed association for '+product,legacySource:index.legacy(product,1)?.key}});
  assert.throws(()=>apply(start,{...assignment('product-a'),record:{...assignment('product-a').record,legacySource:index.legacy('product-b',1)?.key}}),
    /verified source/);
  const before=apply(start,assignment('product-a'),assignment('product-b'),assignment('product-c','exception')).candidate;
  const update=apply(before,shared('year-2','80'));
  const change=receivableTermsImpact(before,update.candidate,update.fields);
  assert.deepEqual(change.map(row=>[row.product,row.period,row.before,row.after,row.mode]),[
    ['product-a','year-2','75','80','inherited'],['product-b','year-2','75','80','inherited'],['product-c','year-2','60','60','exception']]);
  const report=calculateFinance(update.candidate);
  for(const key of ['a','b']){
    assert.equal(report.products['product-'+key].periodic[1].receivables.displayValue,'41666.67');
    assert.equal(report.products['product-'+key].periodic[2].receivables.displayValue,'44444.44');
    assert.equal(report.products['product-'+key].periodic[2].nwc_change.displayValue,'-2777.78');
  }
  assert.equal(report.products['product-c'].periodic[2].receivables.displayValue,'33333.33');
  assert.equal(calculateFinance(before).products['product-a'].periodic[2].receivables.displayValue,'41666.67');
  const contract=apply(start,shared('year-1','65','contract-ab'),assignment('product-a','inherit','contract-ab'),assignment('product-b')).candidate;
  assert.equal(receivableTermsIndex(contract).at('product-a',1).days,'65');
  assert.equal(receivableTermsIndex(contract).at('product-b',1).days,'75');
  const independent=oldTerms('product-a','62');
  const revised=apply(before,{...independent,key:index.legacy('product-a',1)!.key.replace(/:source$/,'')}).candidate;
  assert.equal(receivableTermsIndex(revised).at('product-a',2).days,'62');
});
