import {invalid} from './contracts.ts';
import {financeKey,type FinanceSnapshot} from './finance-contracts.ts';
import {emptyAssembly,type AssemblyBinding,type AssemblyPosition} from './finance-assembly-model.ts';
import {Decimal} from './finance-decimal.ts';
import {businessSlug} from './finance-business.ts';

export function changeAssembly(s:FinanceSnapshot,c:Record<string,unknown>,periods:string[]){
  const model=s.materialBom;
  if(!model||!periods.includes(String(c.periodKey))||s.policy.cashFlowOriginPeriod===c.periodKey)
    return invalid('Select a migrated material BOM and operating period.');
  const a=model.assembly??=emptyAssembly(),key=financeKey(c.key),period=String(c.periodKey);
  const root=model.usages.find(u=>u.key===c.usage&&u.period===period);
  const market=c.market===undefined?root?.market??null:c.market===null?null:financeKey(c.market);
  const rootChoices=a.bindings.filter(b=>b.usage===root?.key);
  const existing=rootChoices.find(b=>b.market===market);
  const selected=existing??rootChoices.find(b=>b.market===null);
  const fields=(allowed:string[])=>{
    if(Object.keys(c).some(k=>!['collection','action','key','periodKey',...allowed].includes(k)))invalid('Unknown assembly command field.');
  };
  const owner=a.revisions.find(r=>r.key===c.owner);
  function bind(child:string|null,mode:unknown,condition:unknown){
    if(!root)return invalid('Choose a root usage in the requested period.');
    if(mode!=='make'&&mode!=='buy')return invalid('Choose make or buy at '+root.key);
    const binding:AssemblyBinding={key:existing?.key??'bind-'+businessSlug(JSON.stringify([root.key,market])),usage:root.key,market,child,mode,
      condition:condition===undefined||condition===null?null:String(condition)};
    if(existing)Object.assign(existing,binding);else a.bindings.push(binding);
  }
  if(c.action==='create'||c.action==='derive'){
    fields(['usage','market','base','mode','move']);
    if(!root||a.revisions.some(r=>r.key===key))return invalid('Select a root usage and a new revision ID.');
    const previous=c.action==='derive'&&a.revisions.find(r=>r.key===selected?.child);
    if(c.action==='derive'&&!previous)return invalid('Select an assembly revision to derive.');
    const definition=previous?previous.definition:key;
    const revision=1+Math.max(0,...a.revisions.filter(r=>r.definition===definition).map(r=>r.revision));
    const material=model.materials.find(m=>m.key===root.material)!;
    const base=String(c.base??(previous?previous.base:'1'));
    a.revisions.push({key,definition,revision,material:material.key,unit:material.unit,base,source:root.source});
    if(previous)for(const p of a.positions.filter(p=>p.owner===previous.key)){
      a.positions.push({...p,key:'pos-'+businessSlug(JSON.stringify([key,p.slot])),owner:key});
    }
    if(c.move!==undefined){
      if(previous||!Array.isArray(c.move)||!c.move.length||new Set(c.move).size!==c.move.length||
        market!==root.market||rootChoices.some(b=>b.market!==market))return invalid('Choose distinct flat positions in the same root scope.');
      const anchor=s.inputs.find(i=>i.key===root.key)!;
      if(Decimal.from(anchor.value).n<=0n)return invalid('Conversion requires positive root usage.');
      for(const original of c.move){
        const u=model.usages.find(u=>u.key===original&&u.key!==root.key&&u.product===root.product&&u.market===root.market&&u.period===period);
        if(!u||a.bindings.some(b=>b.usage===u.key))return invalid('Invalid original flat position '+original);
        const qty=s.inputs.find(i=>i.key===u.key)!,group=qty.conversion.businessGroup;
        const adjustment=s.inputs.find(i=>i.conversion.businessGroup===group&&i.productKey===root.product&&i.marketKey===market&&i.periodKey===period&&i.metricKey==='p08.landed_adjustment');
        if(!adjustment)return invalid('Missing landed adjustment at '+u.key);
        const quantity=Decimal.from(qty.value).mul(Decimal.from(base)).div(Decimal.from(anchor.value));
        if(quantity.cmp(Decimal.from(quantity.text(12))))return invalid('Choose a base yield that represents original usage exactly at '+u.key);
        const slot='from-'+businessSlug(u.key),sel=model.selections.find(q=>q.key===u.selection);
        a.positions.push({key:'pos-'+businessSlug(JSON.stringify([key,slot])),owner:key,slot,order:a.positions.length,material:u.material,
          quantity:quantity.text(12),unit:model.materials.find(m=>m.key===u.material)!.unit,factor:null,adjustment:Decimal.from(adjustment.value).text(12),adjustmentCurrency:adjustment.currency??s.currency,
          condition:sel?.condition??null,child:null,mode:'buy',origin:u.key,source:u.source,
          ...(typeof qty.conversion.toolingAssetKey==='string'?{asset:qty.conversion.toolingAssetKey}:{})});
        model.usages=model.usages.filter(row=>row!==u);
        s.inputs=s.inputs.filter(i=>i!==qty&&i!==adjustment);
      }
    }
    bind(key,c.mode??selected?.mode??'buy',selected?.condition);
  }else if(c.action==='createChild'){
    fields(['position','base']);
    const p=a.positions.find(p=>p.key===c.position);
    if(!p||p.child||a.revisions.some(r=>r.key===key))return invalid('Select a component position and a new revision ID.');
    const material=model.materials.find(m=>m.key===p.material)!;
    a.revisions.push({key,definition:key,revision:1,material:p.material,unit:material.unit,base:String(c.base),source:p.source});
    p.child=key;
  }else if(c.action==='bind'){
    fields(['usage','market','child','mode','condition']);
    bind(c.child===null?null:financeKey(c.child),c.mode,c.condition);
  }else if(c.action==='unbind'){
    fields(['usage','market']);
    if(!existing)return invalid('Unknown binding at '+key);
    a.bindings=a.bindings.filter(b=>b!==existing);
  }else if(c.action==='retire'){
    fields([]);
    const revision=a.revisions.find(r=>r.key===key);
    if(!revision)return invalid('Unknown revision '+key);
    revision.retired=true;
  }else if(c.action==='removeRevision'){
    fields([]);
    if(!a.revisions.some(r=>r.key===key))return invalid('Unknown revision '+key);
    a.revisions=a.revisions.filter(r=>r.key!==key);a.positions=a.positions.filter(p=>p.owner!==key);
  }else if(c.action==='position'){
    fields(['owner','slot','order','material','quantity','unit','factor','adjustment','adjustmentCurrency','condition','mode','child','asset','source']);
    const previous=a.positions.find(p=>p.key===key);
    if(!owner||previous&&previous.owner!==owner.key)return invalid('Invalid position owner '+c.owner+' / '+key);
    const position:AssemblyPosition={key,owner:owner.key,slot:financeKey(c.slot??previous?.slot??key),order:Number(c.order??previous?.order??a.positions.length),
      material:financeKey(c.material),quantity:String(c.quantity),unit:String(c.unit??''),factor:c.factor==null?null:String(c.factor),
      adjustment:String(c.adjustment??'0'),adjustmentCurrency:String(c.adjustmentCurrency??previous?.adjustmentCurrency??s.currency),condition:c.condition==null?null:String(c.condition),child:c.child==null?null:financeKey(c.child),
      mode:c.mode as AssemblyPosition['mode'],source:financeKey(c.source??previous?.source??owner.source),
      ...(previous?.origin?{origin:previous.origin}:{}),...(c.asset?{asset:financeKey(c.asset)}:{})};
    if(previous){Object.assign(previous,position);if(!position.asset)delete previous.asset;}else a.positions.push(position);
  }else if(c.action==='removePosition'){
    fields(['owner']);
    if(!owner||!a.positions.some(p=>p.owner===owner.key&&p.key===key))return invalid('Unknown position '+c.owner+' / '+key);
    a.positions=a.positions.filter(p=>p.key!==key);
  }else return invalid('Unknown assembly action.');
  return {key,collection:'bomAssembly',metricKey:'p08.part_quantity',period,productKey:root?.product,marketKey:market,before:null,after:null};
}
