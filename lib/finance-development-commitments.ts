import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {financeKey} from './finance-contracts.ts';
import type {FinanceInput,FinanceSnapshot,FinanceSource} from './finance-contracts.ts';
import {Decimal,sum,ZERO} from './finance-decimal.ts';
import {developmentActuals,developmentAllocations,developmentCosts,developmentCurrency,developmentError,developmentFields,
  developmentLabel,developmentNumber,developmentPaymentOutstanding,developmentPeriod,plannedCost,supportsDevelopment,writeDevelopmentRecord} from './finance-development.ts';
import type {Allocation,DevelopmentCost,DevelopmentCostRow} from './finance-development.ts';
import {sourceFinanceCurrency} from './finance-fx.ts';

type Module='engineering'|'validation';
type Terms={title:string;reference:string;role:string|null;rate:string|null;allocations:Allocation[]};
type Commitment=Terms&{quantity:string;amount:string};
type CommitmentInput=FinanceInput&{module:Module;conversion:{commitment:Commitment}};
type Line={period:string;paymentPeriod:string|null;quantity:Decimal;amount:Decimal;key?:string;locked?:boolean;unpaid?:boolean};
type Balance={quantity:Decimal;amount:Decimal};
const q=Decimal.from,fail=developmentError,zero={quantity:ZERO,amount:ZERO};
const identifier=/^p10:commitment:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const childKey=(key:string,period:string)=>key+':period:'+createHash('sha256').update(period).digest('hex').slice(0,24);
const commitments=(s:FinanceSnapshot)=>s.inputs.filter(row=>row.metricKey==='p10.commitment') as CommitmentInput[];
const lockedPeriods=(s:FinanceSnapshot)=>new Set(s.periods.filter(p=>p.metadata.locked===true).map(p=>p.key));
const rowTotal=(rows:Line[])=>({quantity:sum(rows.map(r=>r.quantity)),amount:sum(rows.map(r=>r.amount))});
const minus=(a:Balance,b:Balance)=>({quantity:a.quantity.sub(b.quantity),amount:a.amount.sub(b.amount)});
const positive=(a:Balance)=>a.quantity.n>0n||a.amount.n>0n;
const requireBalance=(a:Balance)=>{if(a.quantity.n<0n||a.amount.n<0n)fail('The schedule exceeds the quantity or original amount available after locked records.');};
function periodOrder(s:FinanceSnapshot) {
  return new Map([...s.periods].sort((a,b)=>Number(a.metadata.ordinal)-Number(b.metadata.ordinal)||a.key.localeCompare(b.key))
    .map((p,index)=>[p.key,index]));
}
function asLines(rows:DevelopmentCostRow[],actuals:ReturnType<typeof actualsByCost>,closed:Set<string>):Line[] {
  return rows.map(row=>{
    const {period,paymentPeriod,quantity}=row.conversion.cost;
    const actual=actuals.get(row.key);
    return {key:row.key,period,paymentPeriod,quantity:q(quantity),amount:plannedCost(row.conversion.cost),
      locked:!!actual||closed.has(period)||!!paymentPeriod&&closed.has(paymentPeriod),
      unpaid:developmentPaymentOutstanding(row,actual)};
  });
}
const rowGroups=(s:FinanceSnapshot)=>{
  const groups=new Map<string,DevelopmentCostRow[]>();
  for(const row of developmentCosts(s)){
    const key=row.conversion.commitmentKey;
    if(!key)continue;
    const group=groups.get(key);
    if(group)group.push(row);else groups.set(key,[row]);
  }
  return groups;
};
const actualsByCost=(s:FinanceSnapshot)=>new Map(developmentActuals(s).map(row=>[row.conversion.actual.costKey,row]));

// Largest remainder in the smallest supported unit. Callers pass periods in ordinal order, with the unscheduled slot last.
function split(total:Decimal,weights:Decimal[],scale:number):Decimal[] {
  const units=BigInt(total.text(scale).replace('.','')),factor=10n**BigInt(scale),weight=sum(weights);
  if(weight.n===0n)return weights.map((_,i)=>i===weights.length-1?total:ZERO);
  const parts=weights.map((w,index)=>{
    const exact=new Decimal(units).mul(w).div(weight);
    return {index,n:exact.n/exact.d,fraction:new Decimal(exact.n%exact.d,exact.d)};
  });
  let remainder=units-parts.reduce((n,part)=>n+part.n,0n);
  for(const part of [...parts].sort((a,b)=>b.fraction.cmp(a.fraction)||a.index-b.index)){
    if(remainder===0n)break;
    part.n++;
    remainder--;
  }
  return parts.map(part=>new Decimal(part.n,factor));
}

function distribute(available:Balance,lines:Line[],pending:Balance,quantityScale:number,moneyScale:number,ratio?:Decimal[]) {
  const quantitiesByPeriod=[...lines.map(row=>row.quantity),pending.quantity];
  const amountsByPeriod=[...lines.map(row=>row.amount),pending.amount];
  const quantities=split(available.quantity,ratio??(sum(quantitiesByPeriod).n?quantitiesByPeriod:amountsByPeriod),quantityScale);
  const amounts=split(available.amount,ratio??(sum(amountsByPeriod).n?amountsByPeriod:quantitiesByPeriod),moneyScale);
  return lines.map((line,i)=>({...line,quantity:quantities[i],amount:amounts[i]}));
}

export function applyDevelopmentCommitment(s:FinanceSnapshot,raw:unknown,selected:string[],seen:Set<string>) {
  if(!supportsDevelopment(s))fail('Development costs require a manufacturing or CQA version.');
  const change=developmentFields(raw,['collection','action','key','module','currency','terms','mode','quantity','amount','lines','intent']);
  const key=financeKey(change.key);
  if(!identifier.test(key))fail('Use a stable commitment identifier.');
  const module=change.module;
  if(module!=='engineering'&&module!=='validation')return fail('Use Engineering or Validation for this commitment.');
  const engineering=module==='engineering',quantityScale=engineering?8:0;
  const prior=commitments(s).find(row=>row.key===key),previous=prior?.conversion.commitment;
  if(prior&&prior.module!==module||!prior&&s.inputs.some(row=>row.key===key))fail('Use the original commitment identity and page.');
  const currency=sourceFinanceCurrency(s,change.currency,prior?.currency??developmentCurrency(s));
  const moneyScale=s.policy.currencyScales[currency];
  const closed=lockedPeriods(s),actual=actualsByCost(s),old=asLines(rowGroups(s).get(key)??[],actual,closed),order=periodOrder(s);
  const sorted=(a:{period:string},b:{period:string})=>order.get(a.period)!-order.get(b.period)!;
  const pinned=old.filter(row=>row.locked),mutable=old.filter(row=>!row.locked).sort(sorted);
  const priorTotal=previous?{quantity:q(previous.quantity),amount:q(previous.amount)}:zero;
  const priorPending=minus(priorTotal,rowTotal(old)),pinnedTotal=rowTotal(pinned),mode=change.mode;
  if(mode==='period'&&(change.terms!==undefined||prior?.currency!==currency))fail('Edit commitment terms from the full-period entry.');

  let terms:Terms;
  if(change.terms===undefined&&previous) {
    const {title,reference,role,rate,allocations}=previous;
    terms={title,reference,role,rate,allocations};
  }else{
    const edited=developmentFields(change.terms,['title','reference','role','rate','allocations']);
    terms={title:developmentLabel(edited.title,'commitment title'),reference:developmentLabel(edited.reference,'source evidence',240),
      role:engineering?developmentLabel(edited.role,'role'):null,rate:engineering?developmentNumber(edited.rate,'hourly rate'):null,
      allocations:developmentAllocations(s,edited.allocations)};
  }
  if(previous&&pinned.length&&(
    prior.currency!==currency||terms.title!==previous.title||terms.reference!==previous.reference||terms.role!==previous.role||
    terms.rate!==previous.rate||!isDeepStrictEqual(terms.allocations,previous.allocations)))
    fail('Keep the original terms when any occurrence or payment is locked or has recorded actuals.');

  const quantity=(v:unknown)=>q(developmentNumber(v,engineering?'hours':'whole fixture units',quantityScale));
  const amount=(v:unknown)=>q(developmentNumber(v,'original amount',moneyScale));
  const optional=(v:unknown)=>v===undefined||v===null||v==='';
  const labor=(hours:Decimal)=>q(hours.mul(q(terms.rate!)).text(moneyScale));
  if(!Array.isArray(change.lines)||change.lines.length>s.periods.length)return fail('Use one allocation line per period in this version.');
  const rawLines=change.lines.map(raw=>{
    const item=developmentFields(raw,['period','paymentPeriod','quantity','amount','percent']);
    const period=developmentPeriod(s,item.period),paymentPeriod=optional(item.paymentPeriod)?null:developmentPeriod(s,item.paymentPeriod);
    if(closed.has(period)||paymentPeriod&&closed.has(paymentPeriod)||pinned.some(row=>row.period===period))fail('An actual or locked period cannot be changed in the forecast.');
    return {period,paymentPeriod,quantity:item.quantity,amount:item.amount,percent:item.percent};
  }).sort(sorted);
  if(new Set(rawLines.map(row=>row.period)).size!==rawLines.length)fail('Use one line per occurrence period.');

  let total:Balance,lines:Line[];
  if(mode==='keep'||mode==='ratio'||mode==='pending'){
    const hours=quantity(change.quantity);
    total={quantity:hours,amount:engineering?labor(hours):amount(change.amount)};
    const available=minus(total,pinnedTotal);
    requireBalance(available);
    if(mode==='ratio'){
      const ratios=rawLines.map(row=>q(developmentNumber(row.percent,'period percentage')));
      const remainder=q(100).sub(sum(ratios));
      if(remainder.n<0n||!ratios.length||ratios.some(weight=>weight.n<=0n))fail('Enter positive percentages with a sum of at most 100.');
      const targets=rawLines.map(({period,paymentPeriod})=>({period,paymentPeriod,...zero}));
      lines=distribute(available,targets,zero,quantityScale,moneyScale,[...ratios,remainder]);
    }else{
      if(rawLines.length||mode==='keep'&&!previous)fail('Choose how to allocate the available totals.');
      lines=mode==='keep'?distribute(available,mutable,priorPending,quantityScale,moneyScale):[];
    }
  }else if(mode==='direct'){
    const hasQuantities=engineering||rawLines.some(row=>!optional(row.quantity));
    lines=rawLines.map(row=>({period:row.period,paymentPeriod:row.paymentPeriod,
      quantity:hasQuantities?quantity(row.quantity):ZERO,amount:engineering?ZERO:amount(row.amount)}));
    const entered=rowTotal([...pinned,...lines]);
    const totalQuantity=optional(change.quantity)?hasQuantities?entered.quantity:previous?priorTotal.quantity:q(1):quantity(change.quantity);
    total={quantity:totalQuantity,amount:engineering?labor(totalQuantity):optional(change.amount)?entered.amount:amount(change.amount)};
    const remaining=minus(total,entered);
    requireBalance(remaining);
    if(engineering){
      const amounts=split(remaining.amount,[...lines.map(row=>row.quantity),remaining.quantity],moneyScale);
      lines=lines.map((row,i)=>({...row,amount:amounts[i]}));
    }else if(!hasQuantities){
      const quantities=split(remaining.quantity,[...lines.map(row=>row.amount),remaining.amount],quantityScale);
      lines=lines.map((row,i)=>({...row,quantity:quantities[i]}));
    }
  }else if(mode==='period'){
    const target=rawLines[0],base=mutable.find(row=>row.period===target?.period);
    if(!previous||rawLines.length!==1||!target)return fail('Open a period on an existing commitment.');
    const others=mutable.filter(row=>row.period!==target.period);
    const {period,paymentPeriod}=target;
    if(change.intent==='payment'){
      if(!base)return fail('Schedule this occurrence before changing its payment.');
      total=priorTotal;lines=[...others,{...base,paymentPeriod}];
    }else{
      const nextQuantity=quantity(target.quantity);
      let nextAmount=engineering?labor(nextQuantity):amount(target.amount);
      if(change.intent==='redistribute'){
        total=priorTotal;
        const available=minus(total,pinnedTotal);
        if(engineering&&nextQuantity.cmp(available.quantity)===0)nextAmount=available.amount;
        const remainder=minus(available,{quantity:nextQuantity,amount:nextAmount});
        requireBalance(remainder);
        lines=[...distribute(remainder,others,priorPending,quantityScale,moneyScale),{period,paymentPeriod,quantity:nextQuantity,amount:nextAmount}];
      }else if(change.intent==='revise'){
        const totalQuantity=priorTotal.quantity.sub(base?.quantity??ZERO).add(nextQuantity);
        if(engineering){
          const after=minus({quantity:totalQuantity,amount:labor(totalQuantity)},rowTotal([...pinned,...others]));
          requireBalance(after);
          [nextAmount]=split(after.amount,[nextQuantity,priorPending.quantity],moneyScale);
          total={quantity:totalQuantity,amount:labor(totalQuantity)};
        }else total={quantity:totalQuantity,amount:priorTotal.amount.sub(base?.amount??ZERO).add(nextAmount)};
        lines=[...others,{period,paymentPeriod,quantity:nextQuantity,amount:nextAmount}];
      }else return fail('Confirm whether to redistribute the remaining plan, revise the total, or move payment only.');
    }
  }else return fail('Choose an entry method for this commitment.');

  lines=lines.filter(positive).sort(sorted);
  const pending=minus(total,rowTotal([...pinned,...lines]));
  requireBalance(pending);
  if(!positive(total))fail('Enter a positive quantity or amount for this commitment.');
  const master:Commitment={...terms,quantity:total.quantity.text(quantityScale),amount:total.amount.text(moneyScale)};
  const anchor=s.policy.cashFlowOriginPeriod,productKey=terms.allocations.length===1?terms.allocations[0].productKey:null;
  const sourceKey=key+':source';
  const parentValue={coefficient:BigInt(master.amount.replace('.','')).toString(),scale:moneyScale};
  const source:FinanceSource={key:sourceKey,system:'Development costs',externalKey:terms.reference,owner:module,observation:'budget',mappingStatus:'mapped',
    fingerprint:null,sheet:null,cell:null,originalCurrency:currency,originalUnit:currency,originalPeriod:anchor,effectiveFrom:s.asOf,effectiveTo:null,metadata:{}};
  const parent:CommitmentInput={key,module,metricKey:'p10.commitment',productKey,marketKey:null,lineKey:null,periodKey:anchor,sourceKey,value:parentValue,
    valueKind:'money',currency,unit:currency,effectiveFrom:s.asOf,effectiveTo:null,conversion:{commitment:master}};
  const newLines=new Map(lines.map(row=>[row.period,row]));
  const removed=mutable.filter(row=>!newLines.has(row.period));
  const removeKeys=new Set(removed.map(row=>row.key!)),removeSources=new Set([...removeKeys].map(id=>id+':source'));
  const changedLines=lines.flatMap(row=>{
    const id=childKey(key,row.period),existing=mutable.find(old=>old.period===row.period);
    if(!existing&&s.inputs.some(row=>row.key===id))return fail('This period identity is already used by another record.');
    const cost:DevelopmentCost={module,costRef:id,title:terms.title,group:terms.title,category:engineering?'labor':'fixture',role:terms.role,
      stage:engineering?null:'PV',quantity:row.quantity.text(quantityScale),components:engineering?{rate:terms.rate!}:{},
      period:row.period,paymentPeriod:row.paymentPeriod,reference:terms.reference,allocationBasis:'Development commitment',
      allocations:terms.allocations,coverage:[],recovery:{method:'none'},committedOriginal:row.amount.text(moneyScale)};
    const priorRow=s.inputs.find(input=>input.key===id);
    return priorRow&&priorRow.currency===currency&&isDeepStrictEqual(priorRow.conversion.cost,cost)?[]:[{...row,id,cost}];
  });
  for(const row of [...removed,...changedLines]){
    if(!selected.includes(row.period))fail('A changed occurrence period is outside the preview range.');
  }
  for(const id of [key,...removeKeys,...changedLines.map(row=>row.id)]){
    if(seen.has(id)||seen.has(id+':actual'))fail('Change each commitment and its period records only once per preview.');
    seen.add(id);
  }
  s.inputs=s.inputs.filter(row=>row.key!==key&&!removeKeys.has(row.key)).concat(parent);
  s.sources=s.sources.filter(row=>row.key!==sourceKey&&!removeSources.has(row.key)).concat(source);
  for(const row of changedLines)writeDevelopmentRecord(s,row.id,currency,row.cost,undefined,key);
  const qText=(value:Decimal)=>value.text(quantityScale).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
  const label=(row:Line)=>s.periods.find(period=>period.key===row.period)?.label??row.period;
  const byPeriod=[...pinned,...lines].sort(sorted).map(row=>({period:row.period,periodLabel:label(row),
    paymentPeriod:row.paymentPeriod,paymentLabel:s.periods.find(period=>period.key===row.paymentPeriod)?.label??null,
    quantity:qText(row.quantity),amount:row.amount.text(moneyScale),locked:!!row.locked}));
  const pendingPayment=pinned.some(row=>!row.paymentPeriod&&row.unpaid)||lines.some(row=>!row.paymentPeriod&&row.amount.n>0n);
  return {collection:'development',key,metricKey:parent.metricKey,sourceKey,period:null,productKey,productKeys:terms.allocations.map(item=>item.productKey),
    currency,unit:currency,before:prior?.value??null,after:parentValue,afterLabel:master.amount,
    relatedKeys:[...removeKeys,...changedLines.map(row=>row.id)],commitment:{byPeriod,quantity:qText(total.quantity),
      unit:engineering?'h':'units',pendingQuantity:qText(pending.quantity),pendingAmount:pending.amount.text(moneyScale),
      occurrenceIncomplete:positive(pending),paymentIncomplete:positive(pending)||pendingPayment}};
}

export function developmentCommitments(s:FinanceSnapshot) {
  const records=commitments(s);
  if(!records.length)return [];
  const groups=rowGroups(s),actual=actualsByCost(s),closed=lockedPeriods(s),order=periodOrder(s);
  return records.map(row=>{
    const cost=row.conversion.commitment,currency=row.currency!,scale=s.policy.currencyScales[currency];
    const lines=asLines(groups.get(row.key)??[],actual,closed).sort((a,b)=>order.get(a.period)!-order.get(b.period)!);
    const pending=minus({quantity:q(cost.quantity),amount:q(cost.amount)},rowTotal(lines));
    const occurrenceIncomplete=positive(pending);
    const paymentIncomplete=occurrenceIncomplete||lines.some(line=>!line.paymentPeriod&&line.unpaid);
    return {key:row.key,module:row.module,sourceKey:row.sourceKey,currency,...cost,occurrenceIncomplete,paymentIncomplete,
      pendingQuantity:pending.quantity.text(row.module==='engineering'?8:0),pendingAmount:pending.amount.text(scale),
      lines:lines.map(line=>({key:line.key!,period:line.period,paymentPeriod:line.paymentPeriod,locked:!!line.locked,
        quantity:line.quantity.text(row.module==='engineering'?8:0),amount:line.amount.text(scale)}))};
  });
}

export function validateDevelopmentApproval(s:FinanceSnapshot) {
  if(developmentCommitments(s).some(row=>row.occurrenceIncomplete||row.paymentIncomplete))
    fail('Complete the occurrence and payment schedule for each commitment before approving this draft.');
}
