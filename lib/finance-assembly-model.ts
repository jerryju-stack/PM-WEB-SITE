import type {BomMappings} from './finance-bom-mappings.ts';
import {invalid} from './contracts.ts';
import {financeKey} from './finance-contracts.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import type {MaterialBom} from './finance-bom-model.ts';

export type AssemblyRevision={key:string;definition:string;revision:number;material:string;base:string;unit:string;source:string;retired?:boolean};
export type AssemblyChoice={mode:'make'|'buy';child:string|null;condition:string|null};
export type AssemblyPosition=AssemblyChoice & {key:string;owner:string;slot:string;order:number;material:string;quantity:string;
  unit:string;factor:string|null;adjustment:string;adjustmentCurrency?:string;source:string;origin?:string;asset?:string};
export type AssemblyBinding=AssemblyChoice & {key:string;usage:string;market:string|null};
export type AssemblyBom={version:1;revisions:AssemblyRevision[];positions:AssemblyPosition[];bindings:AssemblyBinding[];mappings?:BomMappings};
export const emptyAssembly=():AssemblyBom=>({version:1,revisions:[],positions:[],bindings:[]});

export function validateAssemblies(s:FinanceSnapshot,bom:MaterialBom){
  const a=bom.assembly!;
  if(!a||a.version!==1)invalid('Unknown assembly calculation version.');
  for(const list of [a.revisions,a.positions,a.bindings]){
    if(!Array.isArray(list)||list.length>50000)invalid('Invalid assembly records.');
    const keys=new Set<string>();
    for(const row of list){
      if(!row||keys.has(financeKey(row.key)))invalid('Duplicate assembly key '+row?.key);
      keys.add(row.key);
    }
    list.sort((a,b)=>a.key<b.key?-1:1);
  }
  const materials=new Map(bom.materials.map(m=>[m.key,m])),sources=new Set(s.sources.map(r=>r.key));
  const revisions=new Map(a.revisions.map(r=>[r.key,r])),uses=new Map(bom.usages.map(u=>[u.key,u]));
  const unit=(v:unknown)=>typeof v==='string'&&!!v.trim()&&v.length<=80;
  const decimal=(v:unknown,signed=false)=>typeof v==='string'&&(signed?/^-?\d{1,20}(\.\d{1,12})?$/:/^\d{1,20}(\.\d{1,12})?$/).test(v);
  const positive=(v:string)=>decimal(v)&&/[1-9]/.test(v);
  const scopes=new Set<string>();
  function unique(scope:unknown[],path:string){
    const key=JSON.stringify(scope);
    if(scopes.has(key))invalid('Ambiguous or duplicate assembly scope at '+path);
    scopes.add(key);
  }
  const definitionMaterial=new Map<string,string>();
  for(const r of revisions.values()){
    const m=materials.get(r.material);
    if(r.retired!==undefined&&typeof r.retired!=='boolean'||!m||!sources.has(r.source)||!positive(r.base)||m.unit!==r.unit||!Number.isSafeInteger(r.revision)||r.revision<1||
      definitionMaterial.has(r.definition)&&definitionMaterial.get(r.definition)!==r.material)invalid('Invalid revision, base yield or unit at '+r.key);
    definitionMaterial.set(financeKey(r.definition),r.material);
    unique(['revision',r.definition,r.revision],r.key);
  }
  function choice(c:AssemblyChoice,material:string,path:string){
    if(!['make','buy'].includes(c.mode)||c.child!==null&&(revisions.get(c.child)?.material!==material||revisions.get(c.child)?.retired===true)||
      c.condition!==null&&(!unitCondition(c.condition)))invalid('Invalid assembly choice or child revision at '+path+' → '+c.child);
  }
  const children=new Map<string,AssemblyPosition[]>(),assets=new Set(s.inputs.filter(i=>i.metricKey==='p08.tooling').map(i=>i.conversion.assetKey));
  for(const p of a.positions){
    const path=p.owner+' / '+p.slot,m=materials.get(p.material);
    if(!revisions.has(p.owner)||!m||!sources.has(p.source)||!decimal(p.quantity)||!decimal(p.adjustment,true)||p.adjustmentCurrency!==undefined&&!Object.hasOwn(s.policy.currencyScales,p.adjustmentCurrency)||
      !unit(p.unit)||p.factor!==null&&(!positive(p.factor)||p.unit===m.unit&&Number(p.factor)!==1)||
      !Number.isSafeInteger(p.order)||p.order<0||p.asset!==undefined&&!assets.has(p.asset))invalid('Invalid assembly position '+path);
    if(p.origin!==undefined)financeKey(p.origin);
    unique(['slot',p.owner,financeKey(p.slot)],path);
    choice(p,p.material,path);
    const list=children.get(p.owner)??[];list.push(p);children.set(p.owner,list);
  }
  for(const b of a.bindings){
    const u=uses.get(b.usage);
    if(!u||b.market!==null&&!s.markets.some(m=>m.key===b.market&&(!m.metadata.productKey||m.metadata.productKey===u.product))||
      u.market!==null&&u.market!==b.market) return invalid('Invalid root scope '+b.usage+' / '+b.market);
    unique(['root',u.key,b.market],u.key);
    choice(b,u.material,u.key);
  }
  // Completed subtrees can be reused. Only an edge to the active path is a cycle.
  const done=new Set<string>(),active=new Set<string>();
  function visit(key:string,path:string[]){
    if(active.has(key))invalid('Assembly cycle: '+[...path,key].join(' → '));
    if(path.length>=64)invalid('Assembly depth exceeds 64 at '+path.join(' → '));
    if(done.has(key))return;
    active.add(key);
    for(const p of children.get(key)??[])if(p.child)visit(p.child,[...path,key+'/'+p.slot]);
    active.delete(key);done.add(key);
  }
  for(const key of revisions.keys())visit(key,[]);
}
const unitCondition=(value:unknown)=>typeof value==='string'&&!!value.trim()&&value.length<=2000;
