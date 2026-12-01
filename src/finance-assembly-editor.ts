import {escapeHtml as html} from '/finance-view.js';
import type {Workspace} from '/finance-view.js';
import type {AssemblyPosition} from '../lib/finance-assembly-model.ts';
type Data=NonNullable<Workspace['bom']>;
type Line=Data['lines'][number];
export type AssemblyCommand={collection:'bomAssembly';action:string;key:string;periodKey:string;[field:string]:unknown};

const option=(key:string,label:string,current:string|null)=>'<option value="'+html(key)+'"'+(key===current?' selected':'')+'>'+html(label)+'</option>';
const input=(label:string,name:string,value:string,required=true)=>'<label>'+label+'<input name="'+name+'" value="'+html(value)+'"'+(required?' required':'')+'></label>';
const select=(label:string,name:string,options:string)=>'<label>'+label+'<select name="'+name+'">'+options+'</select></label>';
const mode=(current:string)=>select('Sourcing','mode',option('make','Make',current)+option('buy','Buy',current));
const button=(label:string)=>'<button type="submit" class="small-btn">'+label+'</button>';

export function assemblyEditor(data:Data,line:Line,market:string,focus:string|null){
  const structure=data.structure,usage=line.quantity?.key;
  if(!structure||!usage)return '';
  const scope=market||line.market||null,bindings=structure.bindings.filter(b=>b.usage===usage);
  const binding=bindings.find(b=>b.market===scope)??bindings.find(b=>b.market===null);
  const current=binding?.child??null;
  const revisions=structure.revisions.filter(r=>r.material===line.material);
  const choices=option('','No internal structure',current)+revisions.map(r=>option(r.key,r.key+' · r'+r.revision,current)).join('');
  const form=(action:string,content:string)=>'<form class="fin-filters" data-assembly-action="'+action+'" data-usage="'+html(usage)+'">'+content+'</form>';
  const originals=data.lines.filter(l=>l.id!==line.id&&l.quantity&&l.product===line.product&&l.market===scope&&l.period===line.period);
  const owner=structure.revisions.find(r=>r.key===(structure.positions.find(p=>p.key===focus)?.owner??current));
  const rootForms=form('bind',select('Assembly revision','child',choices)+mode(binding?.mode??'buy')+
    select('Child purchase conditions','condition',option('','Use each position’s condition',binding?.condition??'')+
    [...new Set(structure.selections.filter(s=>s.period===line.period).map(s=>s.condition))].map(c=>option(c,c,binding?.condition??'')).join(''))+button('Stage selection'))+
    (bindings.some(b=>b.market===scope)?form('unbind',button('Remove scope selection')):'')+
    '<details><summary>Create assembly revision</summary>'+form('create',input('New revision ID','key','')+
      input('Base yield ('+html(line.unit)+')','base','1')+mode('buy')+
      (originals.length?'<fieldset><legend>Move selected flat positions</legend>'+originals.map(l=>'<label><input type="checkbox" name="move" value="'+html(l.quantity!.key)+'">'+html(l.part+' · '+l.quantity!.key)+'</label>').join('')+'</fieldset>':'')+
      button('Stage new revision'))+'</details>'+
    (current?'<details><summary>Derive for this scope</summary>'+form('derive',input('New revision ID','key','')+button('Stage scoped revision'))+'</details>':'');
  function position(p?:AssemblyPosition){
    const sel=structure!.selections.find(s=>s.material===p?.material&&s.period===line.period&&s.condition===p.condition);
    const choices=structure!.catalog.map(m=>option('material:'+m.key,(m.part??m.key)+' · no quote',p&&!sel&&m.key===p.material?'material:'+m.key:null)).join('')+
      structure!.selections.filter(s=>s.period===line.period).map(s=>option(s.key,
        (structure!.catalog.find(m=>m.key===s.material)?.part??s.material)+' · '+s.condition,sel?.key??null)).join('');
    return '<details data-position="'+html(p?.key??'')+'"'+(p?.key===focus?' open':'')+'><summary>'+
      html(p?p.slot+' · '+(structure!.catalog.find(m=>m.key===p.material)?.part??p.material)+' × '+p.quantity:'Add assembly position')+'</summary>'+
      form('position','<input type="hidden" name="owner" value="'+html(owner!.key)+'"><input type="hidden" name="key" value="'+html(p?.key??'')+'">'+
        input('Position ID','slot',p?.slot??'')+select('Material / purchase condition','choice',choices)+
        input('Quantity per batch','quantity',p?.quantity??'1')+input('Usage unit','unit',p?.unit??'',false)+
        input('Base units per usage unit','factor',p?.factor??'',false)+input('Landed adjustment per base unit','adjustment',p?.adjustment??'0')+
        mode(p?.mode??'buy')+select('Child revision','child',option('','Component',p?.child??'')+
          structure!.revisions.map(r=>option(r.key,r.key,p?.child??'')).join(''))+button('Stage position'))+
      (p&&!p.child?'<details><summary>Define child assembly</summary>'+form('createChild','<input type="hidden" name="position" value="'+html(p.key)+'">'+
        input('New child revision ID','key','')+input('Base yield','base','1')+button('Stage child revision'))+'</details>':'')+
      (p?form('removePosition','<input type="hidden" name="owner" value="'+html(p.owner)+'"><input type="hidden" name="key" value="'+html(p.key)+'">'+button('Remove position')):'')+'</details>';
  }
  return '<section class="fin-panel"><h3>Assembly · '+html(line.part)+'</h3>'+rootForms+
    (owner?'<h4>Edit shared revision '+html(owner.key)+'</h4><p>'+html('Per '+owner.base+' '+owner.unit)+'</p>'+
      structure.positions.filter(p=>p.owner===owner.key).sort((a,b)=>a.order-b.order).map(p=>position(p)).join('')+position():'')+'</section>';
}

export function assemblyCommand(form:HTMLFormElement,data:Data,period:string,market:string):AssemblyCommand{
  const entries=new FormData(form),read=(key:string)=>String(entries.get(key)??'').trim();
  const action=form.dataset.assemblyAction!,usage=form.dataset.usage!,line=data.lines.find(l=>l.quantity?.key===usage)!;
  const cmd={collection:'bomAssembly' as const,action,key:read('key')||crypto.randomUUID(),periodKey:period};
  const scope={usage,market:market||line.market};
  if(action==='createChild')return {...cmd,position:read('position'),base:read('base')};
  if(action==='bind')return {...cmd,...scope,child:read('child')||null,mode:read('mode'),condition:read('condition')||null};
  if(action==='unbind'||action==='derive')return {...cmd,...scope};
  if(action==='create'){
    const move=entries.getAll('move');
    return {...cmd,...scope,base:read('base'),mode:read('mode'),...(move.length?{move}:{})};
  }
  if(action==='removePosition')return {...cmd,owner:read('owner')};
  const choice=read('choice'),sel=data.structure!.selections.find(s=>s.key===choice);
  const material=sel?.material??choice.slice('material:'.length);
  const unit=read('unit')||data.structure!.catalog.find(m=>m.key===material)!.unit;
  const previous=data.structure!.positions.find(p=>p.key===cmd.key);
  return {...cmd,owner:read('owner'),slot:read('slot'),quantity:read('quantity'),unit,factor:read('factor')||null,
    material,condition:sel?.condition??null,mode:read('mode'),child:read('child')||null,adjustment:read('adjustment'),
    ...(previous?.asset?{asset:previous.asset}:{})};
}
