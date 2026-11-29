import {Decimal} from '/finance-decimal.js';
import {escapeHtml as html} from '/finance-view.js';
import type {Workspace} from '/finance-view.js';
import {numberField,showInput} from '/finance-commercial-entry.js';
import type {Data,Scope} from '/finance-commercial-entry.js';
import type {CommercialCellField,CommercialCellValues} from '/finance-commercial-grid.js';
import type {CommercialDemandCommand} from '../lib/finance-commercial-demand.ts';

type Projection=NonNullable<Workspace['commercial']>;
type Options={
  kind:'volume'|'price';field:CommercialCellField;value:CommercialCellValues;periods:Data['periods'];currencies:string[];
  title:string;marketName:string;marketLabel:(key:string)=>string;productName:string;currency:string;base:Projection;scope:Scope;
  demands:Data['demands'];
  preview:(value:CommercialCellValues,demand:CommercialDemandCommand|undefined,signal:AbortSignal)=>Promise<Projection|undefined>;
  apply:(value:CommercialCellValues,demand?:CommercialDemandCommand)=>void;closed:()=>void;
};
const volumeFields=[
  ['vehicles','Vehicle demand (vehicles)'],['configuration','Configuration rate / Take rate (%)'],
  ['units_per_vehicle','Units per vehicle (pcs)']
] as const;
const number=(value:string|null|undefined,places=0)=>value==null?'—':
  new Intl.NumberFormat('en',{minimumFractionDigits:places,maximumFractionDigits:places}).format(Number(value));

export function openCommercialCell(panel:HTMLElement,options:Options) {
  const {kind,field,value,scope,base}=options;
  const price=kind==='price',legacy=field==='annual_reduction',hasPrice=!!value.inputs.sales_price;
  const modal=document.createElement('dialog');
  modal.className='fin-commercial-dialog fin-commercial-cell';
  if(window.innerWidth>document.documentElement.clientWidth)modal.classList.add('fin-commercial-scrollbar');
  modal.setAttribute('aria-labelledby','fin-commercial-cell-title');
  const input=(key:CommercialCellField,label:string,mode='decimal')=>'<label>'+html(label)+
    '<input name="'+key+'" inputmode="'+mode+'" maxlength="'+(key==='reference'?200:80)+'" value="'+html(value.inputs[key])+'"></label>';
  modal.innerHTML='<form class="fin-commercial-body fin-commercial-form" novalidate><div><h2 id="fin-commercial-cell-title">'+
    (price?'Selling price':'Forecast volume')+'</h2><p class="fin-muted">'+html(options.title)+'</p></div>'+
    (price?'<label>Pricing method<select name="pricing"><option value="quote">Independent quote</option>'+
      (legacy?'<option value="legacy">Reduction for this year</option>':'')+
      (hasPrice||legacy?'<option value="inherit">Use an earlier rule or leave pending</option>':'')+'</select></label>'+
      '<div class="fin-commercial-fields" data-quote>'+input('sales_price','Original quote per piece')+
      '<label>Quote currency<select name="currency">'+options.currencies.map(currency=>'<option value="'+html(currency)+'"'+
        (currency===value.currency?' selected':'')+'>'+html(currency)+'</option>').join('')+'</select></label></div>'+
      '<div data-legacy>'+input('annual_reduction','Reduction for this year (%)')+'</div>'+
      '<div data-rule><label class="fin-commercial-rule"><input type="checkbox" name="rule"'+
      (value.inputs.future_annual_reduction?' checked':'')+'> Apply an annual reduction from next year</label>'+
      input('future_annual_reduction','Annual reduction from next year (%)')+'</div>':
      '<label>Volume basis<select name="basis"><option value="calculated">Calculate from vehicle assumptions</option>'+
       '<option value="shared">Use shared vehicle demand</option>'+
      '<option value="entered">Enter market volume directly</option></select></label><div class="fin-commercial-fields" data-drivers>'+
       volumeFields.map(([key,label])=>input(key,label,key==='vehicles'?'numeric':'decimal')).join('')+'</div>'+
       '<div class="fin-commercial-fields" data-shared><label>Shared vehicle demand<select name="demand">'+
       '<option value="">New shared demand</option>'+options.demands.map(item=>'<option value="'+html(item.key)+'">'+html(item.vehicle+' · '+item.reference)+'</option>').join('')+
       '</select></label><label>Vehicle or programme<input name="vehicle" maxlength="120"></label>'+
       '<label>Shared vehicle demand (vehicles)<input name="sharedVehicles" inputmode="numeric" maxlength="80"></label>'+
       '<label>Shared demand source<input name="demandReference" maxlength="200"></label>'+
       '<p class="fin-muted fin-commercial-wide">Changes to a shared demand apply to linked products in this market and year.</p></div><div data-entered>'+
      input('planned_volume','Entered forecast volume (pcs)','numeric')+'</div>')+
    input('reference','Source reference','text')+
    '<div class="fin-commercial-cell-impact" role="status" data-impact></div><p role="alert" data-error></p>'+
    '<div class="fin-actions"><button type="button" class="small-btn" data-dismiss>Cancel</button><button class="primary">Apply to table</button></div></form>';
  const form=modal.querySelector('form')!;
  const $=(selector:string)=>form.querySelector<HTMLElement>(selector)!;
  const control=(name:string)=>form.elements.namedItem(name) as HTMLInputElement|HTMLSelectElement;
  const basis=price?'pricing':'basis';
  control(basis).value=price?(legacy?'legacy':'quote'):options.field==='planned_volume'||value.inputs.planned_volume?'entered':value.sharedDemandKey?'shared':'calculated';
  const newDemandKey=price?'':'demand-'+crypto.randomUUID();
  function loadDemand() {
    const selected=options.demands.find(item=>item.key===control('demand').value);
    control('vehicle').value=selected?.vehicle??'';
    control('demandReference').value=selected?.reference??'';
    control('sharedVehicles').value=selected?.vehicles??value.inputs.vehicles;
  }
  if(!price){
    control('demand').value=value.sharedDemandKey;
    loadDemand();
  }
  const impact=$('[data-impact]'),problem=$('[data-error]');
  let previewTimer:ReturnType<typeof setTimeout>|undefined,request:AbortController|undefined,changed=false;
  const clear=()=>{clearTimeout(previewTimer);request?.abort();};
  const market=(projection:Projection,period:string)=>projection.markets.find(m=>m.product===scope.product&&m.market===scope.market&&m.period===period);
  function values(mustBeComplete=false):{next:CommercialCellValues;demand?:CommercialDemandCommand} {
    const next:CommercialCellValues={...value,inputs:{...value.inputs,reference:control('reference').value.trim()}};
    const set=(key:CommercialCellField,label:string,percent=false,whole=false,required=false)=>{
      const input=control(key),text=input.value.trim();
      next.inputs[key]=text||required?showInput(numberField(text,label,percent,whole),percent):'';
    };
    if(price){
      const method=control('pricing').value;
      next.method=method==='legacy'?'annual_reduction':'sales_price';
      next.inputs.sales_price=next.inputs.annual_reduction=next.inputs.future_annual_reduction='';
      if(method==='quote'){
        const required=mustBeComplete;
        next.currency=control('currency').value;
        set('sales_price','Original quote',false,false,required);
        if((control('rule') as HTMLInputElement).checked)set('future_annual_reduction','Annual reduction (%)',true,false,required);
      }else if(method==='legacy')set('annual_reduction','Annual reduction (%)',true,false,mustBeComplete);
    }else if(control('basis').value==='entered'){
      next.sharedDemandKey='';
      set('planned_volume','Entered forecast volume',false,true,mustBeComplete);
    }else{
      next.inputs.planned_volume='';
      if(control('basis').value==='shared'){
        next.inputs.vehicles='';
        set('configuration','Configuration rate',true,false,mustBeComplete);
        set('units_per_vehicle','Units per vehicle',false,false,mustBeComplete);
        const vehicle=control('vehicle').value.trim(),reference=control('demandReference').value.trim();
        const count=control('sharedVehicles').value.trim();
        if(!vehicle||!reference||!count){
          if(mustBeComplete)throw Error('Enter the vehicle or programme, demand and source.');
          return {next};
        }
        const selected=options.demands.find(item=>item.key===control('demand').value);
        next.sharedDemandKey=selected?.key??newDemandKey;
        const value=numberField(count,'Shared vehicle demand',false,true);
        const demand=selected?.vehicle===vehicle&&selected.reference===reference&&selected.vehicles===showInput(value)?undefined:
          {collection:'commercialDemand' as const,key:next.sharedDemandKey,marketKey:scope.market,periodKey:scope.period,vehicle,reference,value};
        return {next,demand};
      }
      next.sharedDemandKey='';
      for(const [key,label] of volumeFields)set(key,label,key==='configuration',key==='vehicles');
    }
    return {next};
  }
  function update() {
    clear();problem.textContent='';
    if(price){
      const method=control('pricing').value;
      $('[data-quote]').hidden=method!=='quote';$('[data-rule]').hidden=method!=='quote';
      $('[data-legacy]').hidden=method!=='legacy';
      control('future_annual_reduction').closest('label')!.hidden=!(control('rule') as HTMLInputElement).checked;
    }else{
      const entered=control('basis').value==='entered';
      const linked=control('basis').value==='shared';
      $('[data-drivers]').hidden=entered;$('[data-entered]').hidden=!entered;
      control('vehicles').closest('label')!.hidden=linked;
      $('[data-shared]').hidden=!linked;
    }
    let candidate:ReturnType<typeof values>;
    try{candidate=values();}catch(error){impact.textContent='';problem.textContent=(error as Error).message;return;}
    const {next,demand}=candidate;
    if(!price){
      const {configuration,units_per_vehicle,planned_volume}=next.inputs;
      const vehicles=control('basis').value==='shared'?(demand?showInput(demand.value):
        options.demands.find(item=>item.key===next.sharedDemandKey)?.vehicles):next.inputs.vehicles;
      const qty=planned_volume?Decimal.from(planned_volume):vehicles&&configuration&&units_per_vehicle?
        Decimal.from(vehicles).mul(Decimal.from(configuration)).mul(Decimal.from(units_per_vehicle)).div(Decimal.from(100)):null;
      const others=base.markets.filter(m=>m.product===scope.product&&m.market!==scope.market&&m.period===scope.period);
      const total=qty&&others.every(m=>m.volume!==null)?others.reduce((sum,m)=>sum.add(Decimal.from(m.volume!)),qty):null;
      impact.innerHTML='<strong>'+html(planned_volume?number(qty?.text(0))+' entered pieces':
        [vehicles||'—',(configuration||'—')+'%',units_per_vehicle||'—'].join(' × ')+' = '+number(qty?.text(0))+' pieces')+'</strong>'+
        '<p>'+html(options.productName+' · '+number(total?.text(0))+' total pieces')+'</p>'+
        (others.length?'<p>'+html([options.marketName+' '+number(qty?.text(0)),...others.map(m=>options.marketLabel(m.market??'')+' '+number(m.volume))].join(' + '))+'</p>':'');
    }else impact.textContent='';
    if(!changed||price&&control('pricing').value==='quote'&&!next.inputs.sales_price||
      !price&&control('basis').value==='shared'&&(!next.sharedDemandKey||!next.inputs.configuration))return;
    previewTimer=setTimeout(async()=>{
      const attempt=new AbortController();request=attempt;
      try{
        const result=await options.preview(next,demand,attempt.signal);
        if(attempt.signal.aborted||!result)return;
        if(price){
          const index=options.periods.findIndex(p=>p.key===scope.period);
          const years=options.periods.slice(index).flatMap(period=>{
            const before=market(base,period.key),after=market(result,period.key);
            if(period.key!==scope.period&&before?.unitPrice===after?.unitPrice)return [];
            return ['<li>'+html(period.label+' · '+number(before?.unitPrice,2)+' → '+number(after?.unitPrice,2)+' '+options.currency)+'</li>'];
          });
          impact.innerHTML=years.length?'<ul>'+years.join('')+'</ul>':'';
        }else{
          const resultRow=market(result,scope.period);
          if(resultRow){
            const line=document.createElement('p');
            line.textContent=options.marketName+' · Forecast sales '+number(market(base,scope.period)?.revenue,2)+' → '+
              number(resultRow.revenue,2)+' '+options.currency;
            impact.append(line);
          }
        }
      }catch(error){
        if(!attempt.signal.aborted&&!(error as Error).message.includes('already match'))problem.textContent=(error as Error).message;
      }
    },180);
  }
  form.oninput=event=>{
    if(event.target instanceof HTMLSelectElement)return;
    changed=true;update();
  };
  form.onchange=event=>{
    if(!(event.target instanceof HTMLSelectElement))return;
    if(!price&&event.target.name==='demand')loadDemand();
    changed=true;update();
  };
  form.onsubmit=event=>{
    event.preventDefault();
    try{const {next,demand}=values(true);options.apply(next,demand);modal.close();}
    catch(error){problem.textContent=(error as Error).message;}
  };
  modal.onclose=()=>{clear();modal.remove();options.closed();};
  form.querySelector<HTMLButtonElement>('[data-dismiss]')!.onclick=()=>modal.close();
  panel.append(modal);modal.showModal();update();
  const focus=control(field);
  if(focus instanceof HTMLInputElement){focus.focus();focus.select();}
  return {dirty:()=>changed,close:()=>modal.close()};
}
