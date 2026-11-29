import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyFinanceChanges} from '../lib/finance-preview.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {developmentActuals,developmentCosts} from '../lib/finance-development.ts';
import {developmentCommitments,validateDevelopmentApproval} from '../lib/finance-development-commitments.ts';
import {p10Scenario} from './fixtures/finance-p10.ts';

const range={from:'year-0',to:'year-2'};
const key='p10:commitment:11111111-1111-4111-8111-111111111111';
const allocation=[{productKey:'product-a',share:'1'}];
const engineering={collection:'development',action:'commitment',key,module:'engineering',currency:'CNY',
  terms:{title:'Design review',reference:'Vendor estimate 1',role:'PM',rate:'200',allocations:allocation}};
const fixture={...engineering,module:'validation',terms:{title:'PV fixture',reference:'Vendor estimate 2',allocations:allocation}};
const ratio=(period:string,percent:string,paymentPeriod=period)=>({period,paymentPeriod,percent});
const apply=(before:ReturnType<typeof p10Scenario>,...changes:unknown[])=>applyFinanceChanges(before,changes,range).candidate;

test('Commitments conserve hours, fixture units and minor currency units independently',()=>{
  const half={...engineering,mode:'ratio',quantity:'200',lines:[ratio('year-1','50'),ratio('year-2','50')]};
  const initial=apply(p10Scenario(),half),saved=apply(initial,half);
  assert.deepEqual(saved,initial);
  assert.deepEqual(developmentCommitments(saved)[0].lines.map(row=>[row.quantity,row.amount]),
    [['100.00000000','20000.00'],['100.00000000','20000.00']]);
  assert.deepEqual(calculateFinance(saved).periodic.map(row=>row.development_gross.displayValue),['0.00','20000.00','20000.00']);
  assert.throws(()=>apply(saved,{collection:'development',action:'quantity',key:developmentCosts(saved)[0].key,quantity:'100'}),/through its commitment/);
  const odd=apply(p10Scenario(),{...fixture,mode:'ratio',quantity:'1',amount:'10000.01',
    lines:[ratio('year-2','33.33333333'),ratio('year-1','33.33333333'),ratio('year-0','33.33333334')]});
  assert.deepEqual(developmentCommitments(odd)[0].lines.map(row=>[row.quantity,row.amount]),
    [['1','3333.34'],['0','3333.34'],['0','3333.33']]);
  const noFraction={...fixture,mode:'direct',lines:[{period:'year-1',paymentPeriod:'year-1',amount:'3000'},
    {period:'year-2',paymentPeriod:'year-2',amount:'7000'}]};
  const direct=apply(p10Scenario(),noFraction);
  assert.equal(developmentCommitments(direct)[0].amount,'10000.00');
  assert.deepEqual(developmentCommitments(direct)[0].lines.map(row=>[row.quantity,row.amount]),[['0','3000.00'],['1','7000.00']]);
  assert.throws(()=>apply(p10Scenario(),{...noFraction,quantity:'0.3'}),/whole fixture units/);
  assert.throws(()=>apply(p10Scenario(),{...noFraction,amount:'9000'}),/schedule exceeds/);
  assert.throws(()=>apply(p10Scenario(),{...half,lines:[ratio('year-1','50'),ratio('year-1','50')]}),/one line per occurrence/);
});

test('Unscheduled occurrence and payment balances are visible, with different effects on calculations',()=>{
  const draft=apply(p10Scenario(),{...fixture,mode:'pending',quantity:'1',amount:'10000',lines:[]});
  assert.equal(developmentCosts(draft).length,0);
  assert.equal(developmentCommitments(draft)[0].pendingAmount,'10000.00');
  assert.equal(calculateFinance(draft).periodic[0].development_gross.status,'pending_finance');
  assert.equal(calculateFinance(draft).periodic[0].development_cash.status,'pending_finance');
  assert.throws(()=>validateDevelopmentApproval(draft),/Complete the occurrence and payment schedule/);
  const half=apply(draft,{...fixture,mode:'ratio',quantity:'1',amount:'10000',lines:[ratio('year-0','50')]});
  assert.equal(developmentCommitments(half)[0].pendingAmount,'5000.00');
  const known=apply(draft,{...fixture,mode:'ratio',quantity:'1',amount:'10000',lines:[ratio('year-0','100','')]});
  const before=calculateFinance(known);
  assert.equal(before.periodic[0].development_gross.displayValue,'10000.00');
  assert.equal(before.periodic[0].development_cash.status,'pending_finance');
  const move={collection:'development',action:'commitment',module:'validation',key,mode:'period',intent:'payment'};
  const due=apply(known,{...move,lines:[{period:'year-0',paymentPeriod:'year-2'}]});
  validateDevelopmentApproval(due);
  const late=calculateFinance(due);
  assert.deepEqual(late.periodic.map(row=>row.development_gross.displayValue),['10000.00','0.00','0.00']);
  assert.deepEqual(late.periodic.map(row=>row.development_cash.displayValue),['0.00','0.00','-10000.00']);
  const earlier=calculateFinance(apply(due,{...move,lines:[{period:'year-0',paymentPeriod:'year-1'}]}));
  assert.deepEqual(earlier.periodic.map(row=>row.reported_profit.exact),late.periodic.map(row=>row.reported_profit.exact));
  assert.deepEqual(earlier.periodic.map(row=>row.development_cash.displayValue),['0.00','-10000.00','0.00']);
  assert.equal(developmentActuals(due).length,0);
  const paid=apply(known,{collection:'development',action:'actual',key:developmentCosts(known)[0].key,
    record:{incurred:null,payment:{amount:'10000',period:'year-1',date:'2027-03-12',reference:'PAY-001'},receipt:null}});
  assert.equal(developmentCommitments(paid)[0].paymentIncomplete,false);
  assert.deepEqual(calculateFinance(paid).periodic.map(row=>row.development_cash.displayValue),['0.00','-10000.00','0.00']);
});

test('Editing a period explicitly redistributes or revises the total and protects recorded or locked balances',()=>{
  const half={...engineering,mode:'ratio',quantity:'200',lines:[ratio('year-1','50'),ratio('year-2','50')]};
  const first=apply(p10Scenario(),half);
  const period={collection:'development',action:'commitment',module:'engineering',key,mode:'period',
    lines:[{period:'year-1',paymentPeriod:'year-1',quantity:'120'}]};
  assert.throws(()=>apply(first,period),/Confirm whether/);
  assert.throws(()=>apply(first,{...period,terms:engineering.terms,intent:'payment'}),/from the full-period entry/);
  const revised=apply(first,{...period,intent:'revise'});
  assert.equal(developmentCommitments(revised)[0].amount,'44000.00');
  assert.deepEqual(developmentCommitments(revised)[0].lines.map(row=>row.quantity),['120.00000000','100.00000000']);
  const balanced=apply(first,{...period,intent:'redistribute'});
  assert.equal(developmentCommitments(balanced)[0].amount,'40000.00');
  assert.deepEqual(developmentCommitments(balanced)[0].lines.map(row=>row.quantity),['120.00000000','80.00000000']);

  const firstLine=developmentCommitments(first)[0].lines[0];
  const actual={collection:'development',action:'actual',key:firstLine.key,record:{incurred:{amount:'19800',period:'year-1',
    date:'2027-03-12',reference:'AP-001'},payment:null,receipt:null}};
  const executed=apply(first,actual);
  assert.throws(()=>apply(executed,{...period,intent:'redistribute'}),/actual or locked period/);
  assert.throws(()=>apply(executed,{...engineering,mode:'pending',quantity:'80',lines:[]}),/schedule exceeds/);
  const adjusted=apply(executed,{...engineering,mode:'ratio',quantity:'220',lines:[ratio('year-2','100')]});
  assert.deepEqual(developmentCommitments(adjusted)[0].lines.map(row=>[row.key,row.quantity,row.locked]),
    [[firstLine.key,'100.00000000',true],[developmentCommitments(first)[0].lines[1].key,'120.00000000',false]]);
  assert.deepEqual(developmentActuals(adjusted),developmentActuals(executed));
  const old=developmentCosts(executed).find(row=>row.key===firstLine.key);
  assert.deepEqual(developmentCosts(adjusted).find(row=>row.key===firstLine.key),old);

  first.periods.find(row=>row.key==='year-2')!.metadata.locked=true;
  const locked=apply(first,{...engineering,mode:'pending',quantity:'125',lines:[]});
  assert.equal(developmentCommitments(locked)[0].pendingQuantity,'25.00000000');
  assert.equal(developmentCommitments(locked)[0].lines[0].period,'year-2');
  assert.equal(calculateFinance(locked).periodic[2].development_gross.displayValue,'20000.00');
});
