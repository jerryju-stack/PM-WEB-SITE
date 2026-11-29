import type {developmentWorkspace} from '../lib/finance-development-calculation.ts';
import type {DevelopmentModule} from '../lib/finance-development.ts';
import type {OperationEditor} from '/finance-impact.js';
import {currencyOptions} from '/finance-fx.js';
import {escapeHtml as html,financeUrl} from '/finance-view.js';

type Workspace=ReturnType<typeof developmentWorkspace>;
type Plan=Workspace['commitments'][number];
type Source=Workspace['rows'][number];
type Item={key:string;label:string};
type Link=(module:DevelopmentModule,key?:string,changes?:Record<string,string|null>)=>string;
const shown=(value:string)=>value.replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
const quantityText=(value:string,engineering:boolean)=>shown(value)+(engineering?' h':shown(value)==='1'?' fixture unit':' fixture units');
const money=(value:string,currency:string)=>html(value+' '+currency);
const cell=(value:string)=>'<td>'+value+'</td>';
const option=(key:string,label:string,value:string)=>'<option value="'+html(key)+'"'+(value===key?' selected':'')+'>'+html(label)+'</option>';
const input=(name:string,label:string,value='',attrs='')=>'<label>'+html(label)+'<input name="'+html(name)+'" value="'+html(value)+'" '+attrs+'></label>';
const decimal=(name:string,label:string,value='')=>input(name,label,shown(value),'inputmode="decimal"');
const select=(name:string,label:string,items:Item[],value:string)=>'<label>'+html(label)+'<select name="'+html(name)+'">'+
  items.map(item=>option(item.key,item.label,value)).join('')+'</select></label>';
const labelFor=(periods:Item[],key:string|null)=>key===null?'To confirm':periods.find(item=>item.key===key)?.label??key;
const plansTable=(headers:string[],rows:string,label:string)=>
  '<div class="fin-table-scroll fin-dev-table" tabindex="0" role="region" aria-label="'+html(label)+'"><table><thead><tr>'+
  headers.map(header=>'<th scope="col">'+html(header)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';

export function commitmentEntry(module:'engineering'|'validation',link:Link,enabled:boolean) {
  return enabled?'<div class="fin-actions">'+financeUrl(link(module,'new-commitment'),module==='engineering'?'New work package':'New independent PV fixture',
    'fin-development-new-commitment')+'</div>':'';
}

export function commitmentList(plans:Plan[],module:'engineering'|'validation',link:Link) {
  return plans.length?plansTable(['Commitment','Full quantity','Original total','Unallocated','Forecast status'],plans.map(plan=>
    '<tr><th scope="row">'+financeUrl(link(module,plan.key),plan.title,'commitment-'+plan.key)+'</th>'+
    cell(html(quantityText(plan.quantity,module==='engineering')))+cell(money(plan.amount,plan.currency))+
    cell(money(plan.pendingAmount,plan.currency))+cell(html(plan.occurrenceIncomplete?'Occurrence schedule incomplete':
      plan.paymentIncomplete?'Payment schedule incomplete':'Scheduled'))+'</tr>').join(''),'Development commitments'):'';
}

export function commitmentDetails(data:Workspace,module:'engineering'|'validation',source:string,link:Link,periods:Item[],canEdit:boolean) {
  const key=source.replace(/^edit-/,'');
  const plan=data.commitments.find(item=>item.key===key);
  const legacy=data.legacyFixtures.find(item=>item.key===key);
  if(!plan&&!legacy)return;
  const item=(plan??legacy)!;
  const periodLabel=(period:string|null)=>html(labelFor(periods,period));
  const planLink=(key:string,period:string)=>link(module,key,{period});
  const rowTitle=(key:string,period:string)=>'<th scope="row">'+financeUrl(planLink(key,period),labelFor(periods,period),'commitment-period-'+key)+'</th>';
  const rows=plan?plan.lines.map(line=>'<tr>'+rowTitle(line.key,line.period)+cell(html(shown(line.quantity)))+cell(money(line.amount,item.currency))+
    cell(periodLabel(line.paymentPeriod))+cell(line.locked?'Locked / actual recorded':'Forecast')+'</tr>'):
    legacy!.lines.map(line=>'<tr>'+rowTitle(line.key,line.period)+cell(money(line.amount,item.currency))+cell(periodLabel(line.paymentPeriod))+'</tr>');
  const edit=canEdit&&plan?'<div class="fin-actions">'+financeUrl(link(module,'edit-'+plan.key),'Edit full-period plan','fin-development-edit-commitment')+'</div>':'';
  const forecast=plan?'<p><strong>Full-period total</strong> '+html(quantityText(plan.quantity,module==='engineering')+' · ')+money(plan.amount,plan.currency)+
    '</p><p><strong>Unallocated balance</strong> '+html(quantityText(plan.pendingQuantity,module==='engineering')+' · ')+money(plan.pendingAmount,plan.currency)+'</p>'+
    (plan.occurrenceIncomplete||plan.paymentIncomplete?'<p class="fin-muted" data-commitment-incomplete>'+
      (plan.occurrenceIncomplete?'Occurrence and cash forecasts are incomplete.':'Cash forecast is incomplete until payment periods are confirmed.')+'</p>':''):
    '<p><strong>Full-period original total</strong> '+money(item.amount,item.currency)+'</p><p class="fin-muted">Reviewed historical period records.</p>';
  const headers=plan?['Occurrence period',module==='engineering'?'Hours':'Fixture units','Original amount','Expected payment period','Status']:
    ['Occurrence period','Original amount','Expected payment period'];
  return '<section class="fin-panel" id="fin-development-commitment"><h3>'+html(item.title)+'</h3><p class="fin-muted">'+html(item.reference)+'</p>'+
    forecast+edit+(rows.length?plansTable(headers,rows.join(''),'Commitment period records'):'<p>No occurrence period scheduled.</p>')+'</section>';
}

function periodForm(plan:Plan,row:Source,periods:Item[],wrap:(title:string,markup:string,submit:OperationEditor['submit'])=>OperationEditor) {
  const line=plan.lines.find(item=>item.key===row.key);
  if(!line||line.locked)return;
  const engineering=plan.module==='engineering';
  const defer={key:'',label:'Payment to confirm'};
  const intent=[{key:'',label:'Choose an intent'},{key:'payment',label:'Move expected payment only'},
    {key:'redistribute',label:'Keep total and redistribute available balance'},{key:'revise',label:'Revise the full-period total'}];
  const markup='<p>Occurrence period '+html(labelFor(periods,line.period))+' · Original amount '+money(line.amount,plan.currency)+'</p>'+
    select('intent','Change for this period',intent,'')+decimal('quantity',engineering?'Hours this period':'Fixture units this period',line.quantity)+
    (engineering?'':decimal('amount','Original amount this period',line.amount))+
    select('payment','Expected payment period',[defer,...periods],line.paymentPeriod??'');
  return wrap('Edit this period · '+plan.title,markup,form=>form.get('intent')?{
    collection:'development',action:'commitment',key:plan.key,module:plan.module,mode:'period',intent:form.get('intent'),
    lines:[{period:line.period,paymentPeriod:form.get('payment'),quantity:form.get('quantity'),amount:form.get('amount')}]
  }:null);
}

export function commitmentEditor(data:Workspace,module:'engineering'|'validation',source:string,periods:Item[],products:Item[],period:string,product:string,
  lockedPeriods:string[]):OperationEditor|undefined {
  const active=source==='new-commitment'||source.startsWith('edit-');
  if(!active||!products.length)return;
  const wrap=(title:string,markup:string,submit:OperationEditor['submit']):OperationEditor=>({
    development:true,period:period||periods[0].key,range:{from:periods[0].key,to:periods.at(-1)!.key},title,markup,submit
  });
  const editing=data.rows.find(row=>source==='edit-'+row.key&&row.commitmentKey);
  if(editing){
    const plan=data.commitments.find(item=>item.key===editing.commitmentKey);
    return plan?periodForm(plan,editing,periods.filter(p=>!lockedPeriods.includes(p.key)),wrap):undefined;
  }
  const plan=data.commitments.find(item=>source==='edit-'+item.key);
  if(source!=='new-commitment'&&!plan)return;
  const id=plan?.key??'p10:commitment:'+crypto.randomUUID(),engineering=module==='engineering';
  const pinned=!!plan?.lines.some(line=>line.locked);
  const currency=plan?.currency??data.currency;
  const activePeriods=periods.filter(p=>!lockedPeriods.includes(p.key));
  const open=activePeriods.filter(p=>!plan?.lines.some(line=>line.period===p.key&&line.locked));
  const amountName='Full-period original amount',qtyName=engineering?'Full-period hours':'Full-period fixture units';
  const modes=[...(plan?[{key:'keep',label:'Full-period total · keep the schedule'}]:[]),
    {key:'pending',label:'Full-period total · leave available balance unscheduled'},
    {key:'ratio',label:'Full-period total · allocate available balance by percentage'},
    {key:'direct',label:'Enter occurrence periods directly'}];
  const mode=plan?'keep':'pending';
  const newTerms=pinned?'<p>Original terms are retained for locked records. Allocate the available balance only.</p>':
    input('title','Commitment title',plan?.title,'required maxlength="160"')+
    input('reference','Evidence reference',plan?.reference,'required maxlength="240"')+
    (engineering?input('role','Role / discipline',plan?.role??'','required maxlength="160"')+decimal('rate','Hourly rate',plan?.rate??''):'')+
    '<label>Source currency<select name="currency">'+currencyOptions(data.currencies,currency)+'</select></label>'+
    '<fieldset><legend>Product shares (total 1)</legend>'+products.map(item=>decimal('product:'+item.key,item.label,
      plan?.allocations.find(a=>a.productKey===item.key)?.share??(!plan&&item.key===(product||products[0].key)?'1':''))).join('')+'</fieldset>';
  const paymentItems=[{key:'',label:'Payment to confirm'},...activePeriods];
  const instructions='<p class="fin-muted">Percentages apply to the available balance. Use 100 for one period. Leave the difference to 100 unallocated. '+
    'For direct entry, clear the full-period totals to derive them from the rows.'+
    (engineering?'':' Leave all period unit counts blank to allocate the whole units by amount, or enter a whole number for every entered period.')+'</p>';
  const rows=open.map(p=>{
    const line=plan?.lines.find(row=>row.period===p.key);
    return '<fieldset><legend>'+html(p.label)+'</legend>'+
      '<div data-commitment-ratio hidden>'+decimal('percent:'+p.key,'Percent')+'</div>'+
      '<div data-commitment-direct hidden>'+decimal('qty:'+p.key,engineering?'Hours':'Fixture units',line?.quantity)+
      (engineering?'':decimal('amount:'+p.key,'Original amount',line?.amount))+'</div>'+
      select('payment:'+p.key,'Expected payment period',paymentItems,line?.paymentPeriod??'')+'</fieldset>';
  }).join('');
  const markup=newTerms+select('mode','Entry method',modes,mode)+decimal('total-quantity',qtyName,plan?.quantity??(engineering?'':'1'))+
    (engineering?'':decimal('total-amount',amountName,plan?.amount??''))+
    '<div data-commitment-schedule hidden><h3>Occurrence periods</h3>'+instructions+rows+'</div>';
  const editor=wrap(plan?'Edit full-period plan · '+plan.title:engineering?'New engineering work package':'New independent PV fixture',markup,form=>{
    const mode=form.get('mode');
    const lines=mode==='ratio'||mode==='direct'?open.flatMap(p=>{
      const percent=form.get('percent:'+p.key),quantity=form.get('qty:'+p.key),amount=engineering?null:form.get('amount:'+p.key),paymentPeriod=form.get('payment:'+p.key);
      return (mode==='ratio'?percent:quantity||amount)?[{period:p.key,paymentPeriod,...(mode==='ratio'?{percent}:{quantity,amount})}]:[];
    }):[];
    const allocations=products.flatMap(p=>{
      const share=form.get('product:'+p.key);
      return share?[{productKey:p.key,share}]:[];
    });
    return {collection:'development',action:'commitment',key:id,module,mode,quantity:form.get('total-quantity'),amount:form.get('total-amount'),
      lines,...(pinned?{}:{currency:form.get('currency'),terms:{title:form.get('title'),reference:form.get('reference'),role:form.get('role'),
        rate:form.get('rate'),allocations}})};
  });
  editor.bind=form=>{
    const selector=form.elements.namedItem('mode') as HTMLSelectElement;
    selector.addEventListener('change',()=>{
      const mode=selector.value;
      form.querySelector<HTMLElement>('[data-commitment-schedule]')!.hidden=mode!=='ratio'&&mode!=='direct';
      for(const element of form.querySelectorAll<HTMLElement>('[data-commitment-ratio]'))element.hidden=mode!=='ratio';
      for(const element of form.querySelectorAll<HTMLElement>('[data-commitment-direct]'))element.hidden=mode!=='direct';
    });
  };
  return editor;
}
