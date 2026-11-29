import {escapeHtml as html} from '/finance-view.js';
import type {Workspace} from '/finance-view.js';
import type {OperationsScope as Scope} from '/finance-operations.js';
import type {FinanceApi} from '/finance-impact.js';
import type {financeService} from '../lib/finance.ts';
import {Decimal} from '/finance-decimal.js';
type Preview=ReturnType<ReturnType<typeof financeService>['panelPreview']>;
type Period={key:string;label:string};
const shownDesign=(s:Scope)=>s.records.find(r=>r.key===s.selectedKey)??s.records.find(r=>r.record.type==='design');
const amount=(n:number,digits:number)=>n.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const formatNumber=(value:number,digits=2)=>Number.isFinite(value)?amount(value,digits):'—';
const table=(headers:string[],rows:string,caption:string)=>'<div class="os-scroll" role="region" tabindex="0" aria-label="'+html(caption)+'"><table><thead><tr>'+
  headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
const metricCard=(label:string,value:string,unit:string)=>'<section class="fin-metric"><div class="fin-metric-label">'+html(label)+
  '</div><div class="fin-summary-value"><strong class="fin-value">'+html(value)+'</strong></div><small class="fin-state">'+html(unit)+'</small></section>';
const button=(action:string,label:string,style='small-btn')=>'<button type="button" class="'+style+'" data-action="'+html(action)+'">'+html(label)+'</button>';
const choices=(items:Period[],value:string)=>items.map(v=>'<option value="'+html(v.key)+'"'+(v.key===value?' selected':'')+'>'+html(v.label)+'</option>').join('');
const numberInput=(key:string,label:string,value:number,min:number,step='any',max?:number)=>'<label>'+html(label)+'<input type="number" name="'+key+'" required min="'+min+
  '" step="'+step+'"'+(max===undefined?'':' max="'+max+'"')+' value="'+value+'"></label>';


type PageOptions={api:FinanceApi;endpoint:string;version:string;revision:number;periods:Period[];mode:boolean;reviewer:string;
  investmentUrl:string;sourceUrl:(product:string,period:string)=>string};
type Command={changeSet:unknown[];effectivePeriod:{from:string;to:string};description?:string};
const tableCells=(values:unknown[])=>'<tr>'+values.map(v=>'<td>'+html(v)+'</td>').join('')+'</tr>';
const numeric=(value:string|null|undefined)=>value==null?NaN:Number(value);
export function mountManufacturingPage(host:HTMLElement,summary:HTMLElement,w:Workspace,params:URLSearchParams,options:PageOptions){
  const periods=options.periods,all=w.operationYears??[],investmentUrl=options.investmentUrl;
  const years=periods.filter(p=>all.some(y=>y.period===p.key&&y.scopes.some(s=>Number(s.demand)>0)));
  if(!years.length)years.push(...periods.filter(p=>all.some(y=>y.period===p.key)));
  const first={scopes:w.operations??[],investment:w.operationOverview!.investment,assets:w.operationCapital?.assets??[]};
  const products=first.scopes.map(s=>({key:s.productKey,label:s.label}));
  if(!years.length||!products.length){host.innerHTML='<p>此版本尚无制造期间或产品。</p>';return;}
  let product=products.find(p=>p.key===params.get('product'))?.key??products[0].key;
  let year=years.find(p=>p.key===params.get('period'))?.key??years[0].key;
  let tab=params.get('opsView')==='assets'?'assets':'labor',metric:'unit'|'rate'|'total'='unit';
  const canEdit=options.mode&&w.canOperate,canRate=options.mode&&w.canCalibrate;
  const scope=(p:string,y:string)=>all.find(item=>item.period===y)!.scopes.find(s=>s.productKey===p)!;
  const productName=()=>products.find(p=>p.key===product)!.label;
  const yearName=(key:string)=>periods.find(y=>y.key===key)?.label??key;
  const currencyUnit=(currency:string)=>currency==='CNY'?'元':currency;
  const capitalCurrency=w.operationCapital?.currency??first.investment.currency;
  const capitalUnit='万'+currencyUnit(capitalCurrency);
  function trial(p:string,y:string){
    const s=scope(p,y),design=shownDesign(s);
    const stations=(design?.lines??[]).flatMap(line=>line.stations.map(st=>({id:st.station,line:line.line,name:st.operation,
      people:numeric(st.people),ct:numeric(st.observedCt??st.ct),repeats:numeric(st.repeats),output:numeric(st.output),efficiency:numeric(st.efficiency)*100,oee:numeric(line.oee)*100})));
    return {rate:numeric(s.hourlyRate),volume:numeric(s.demand),total:numeric(s.laborTotal),unit:numeric(s.currentUnitLabor),stations,design};
  }
  const names=new Map<string,{title:string;products:Set<string>}>();
  for(const s of first.scopes)for(const line of shownDesign(s)?.lines??[]){
    const entry=names.get(line.line)??{title:line.stations[0]?.operation??line.line,products:new Set<string>()};
    entry.products.add(s.label);names.set(line.line,entry);
  }

  const categories=['line','in_house_tooling'] as const;
  const lines=new Set([...Object.keys(first.investment.lines),...first.assets.flatMap(a=>a.record.lineId?[a.record.lineId]:[])]);
  const assets=[...lines].flatMap(line=>categories.flatMap((kind,i)=>{
    const fields=first.investment.lines[line],index=i?4:1;
    const row=first.assets.find(a=>a.record.lineId===line&&a.record.category===kind&&a.record.mode==='new'&&!a.record.stationItem);
    const original=fields?.[index],quotedQty=Number(fields?.[index+1]?.value);
    if(!row&&!(quotedQty>0&&Number(original?.value)>0))return [];
    const qty=row?.record.quantity??(quotedQty||1);
    const price=row?(row.record.unitPrice!=null?Number(row.record.unitPrice):numeric(row.originalAmount)/qty):Number(original!.value);
    const currency=row?.sourceCurrency??first.investment.currency,fx=row?numeric(row.exchangeRate):1;
    const title=row?.record.title??names.get(line)?.title??line;
    const linked=row?row.record.allocations.map(a=>products.find(p=>p.key===a.productKey)?.label??a.productKey):[...(names.get(line)?.products??[])];
    return [{line,kind,row,qty,price,fx,currency,title,products:linked.join('、'),label:i?'自制工装':'新增产线',
      source:original?original.sheet+'!'+(original.range??original.cell):row!.record.meReference,schedule:row?.record.payments??[]}];
  })).sort((a,b)=>a.kind===b.kind?a.line.localeCompare(b.line):a.kind==='line'?-1:1);
  type Asset=typeof assets[number];
  const assetValues=(a:Asset)=>({qty:a.qty,price:a.price,amount:a.row?numeric(a.row.amount):a.qty*a.price});
  function payment(a:Asset){
    const {amount}=assetValues(a),rows=a.schedule.map(r=>({period:r.period,amount:amount*Number(r.share)}));
    return {rows,pending:Math.max(0,amount-rows.reduce((n,r)=>n+r.amount,0))};
  }
  function labor(){
    const v=trial(product,year),money=currencyUnit(scope(product,year).currency),unit=money+(metric==='total'?'':metric==='rate'?'/小时':'/件');
    const matrix=products.map(p=>'<tr'+(product===p.key?' class="os-selected-row"':'')+'><th scope="row">'+html(p.label)+'</th>'+
      years.map(y=>{const t=trial(p.key,y.key);return '<td><button class="os-cell'+(p.key===product&&y.key===year?' selected':'')+
        '" data-product="'+html(p.key)+'" data-year="'+html(y.key)+'" aria-label="'+html(p.label+' '+y.label+' '+formatNumber(t[metric],metric==='total'?2:4)+' '+unit)+'">'+
        (t.volume>0||metric==='rate'?formatNumber(t[metric],metric==='total'?2:4):'—')+'</button></td>';}).join('')+'</tr>').join('');
    const previous=years[years.findIndex(y=>y.key===year)-1];
    const prior=previous?trial(product,previous.key):null;
    const changeFromPrior=(value:number,before:number|undefined)=>before?' · 同比 '+(value>=before?'+':'')+formatNumber((value/before-1)*100,1)+'%':'';
    const stationRows=v.stations.map((s,i)=>'<tr><th scope="row">'+html(s.name)+'<small>'+html(s.id)+'</small></th>'+
      [formatNumber(s.people,Number.isInteger(s.people)?0:2),formatNumber(s.ct,2),s.repeats,s.output,s.efficiency+'%',s.oee+'%'].map(x=>'<td>'+html(x)+'</td>').join('')+
      '<td>'+(canEdit&&v.design?.record.type==='design'?button('station-'+i,'修改','os-link'):'—')+'</td></tr>').join('');
    const cards=metricCard('工厂时薪',formatNumber(v.rate,4),money+'/小时'+changeFromPrior(v.rate,prior?.rate))+
      metricCard('单件直接人工',formatNumber(v.unit,4),money+'/合格件'+changeFromPrior(v.unit,prior?.unit))+metricCard('预测产量',formatNumber(v.volume,0),'件')+
      metricCard('年度直接人工',formatNumber(v.total),money+' · '+productName()+' · '+yearName(year)+' 年');
    const body='<section class="os-panel"><div class="os-panelhead"><div><h2>年度人工成本</h2><p>选择产品和年份，查看下方工序与测算依据。</p></div>'+
      '<div class="os-segment" role="group" aria-label="年度表指标">'+([['unit','单件人工'],['rate','时薪'],['total','人工总额']] as const)
      .map(([k,label])=>'<button data-action="metric-'+k+'" aria-pressed="'+(metric===k)+'">'+label+'</button>').join('')+'</div></div>'+
      table(['产品 <small>'+unit+'</small>',...years.map(y=>html(y.label))],matrix,'按产品和年份查看人工')+'</section>'+
      '<section class="os-panel"><div class="os-panelhead"><div><h2>'+html(productName())+' <span class="os-year">'+html(yearName(year))+' 年</span></h2></div>'+
      '<div class="os-actions">'+(canRate&&v.design?.key===scope(product,year).selectedKey?(years.length>1?button('growth','按年涨幅填充'):'')+button('rate','修改当年时薪','primary'):'')+'</div></div>'+
      '<h3>工序与人员</h3>'+
      table(['工序','人数','节拍（秒）','循环/件','产出/循环','人工效率','设备 OEE',''],stationRows,'工序与人员')+
      '<details class="os-notes"><summary>查看计算依据</summary><p>单件人工 = 各工序每件所需人工小时之和 × 当年时薪。年度直接人工 = 单件人工 × 当年预测产量。设备 OEE 用于产能测算。</p></details></section>';
    return {cards,body};
  }
  function capital(){
    const sum=(kind:Asset['kind'])=>assets.filter(a=>a.kind===kind).reduce((n,a)=>n+assetValues(a).amount,0);
    const line=sum('line'),tool=sum('in_house_tooling'),periodTotals=new Map<string,number>();
    let pending=0;
    const rows=assets.map((a,i)=>{
      const v=assetValues(a),plan=payment(a);pending+=plan.pending;
      for(const p of plan.rows)periodTotals.set(p.period,(periodTotals.get(p.period)??0)+p.amount);
      return '<tr><th scope="row">'+html(a.title)+'<small>'+html(a.products)+'</small></th><td>'+a.label+'</td><td>'+formatNumber(v.qty,0)+
        '</td><td>'+formatNumber(v.price*a.fx/10000)+'</td><td><b>'+formatNumber(v.amount/10000)+'</b></td><td>'+
        html(plan.rows.map(x=>yearName(x.period)).join('、')||'待排期')+'</td><td>'+(canEdit?button('asset-'+i,'修改','os-link'):'—')+'</td></tr>';
    }).join('');
    const summary=[...periodTotals].sort(([a],[b])=>a.localeCompare(b)).map(([k,n])=>[yearName(k),n] as const);
    const refs=Object.entries(first.investment.lines).filter(([,r])=>Number(r[0]?.value)>0);
    const allocations=assets.filter(a=>a.kind==='line').flatMap(a=>{
      const source=first.assets.find(r=>r.record.lineId===a.line&&r.record.category==='line'&&r.record.mode==='new');
      return (source?.record.allocations??[]).map(r=>'<tr><th>'+html(products.find(p=>p.key===r.productKey)?.label??r.productKey)+'</th><td>'+
        html(a.title)+'</td><td>'+formatNumber(Number(r.share)*100)+'%</td><td>'+formatNumber(assetValues(a).amount*Number(r.share)/10000)+'</td></tr>');
    });
    const quoteLines=new Map<string,string>();
    const coverage={pending:'范围待确认',standalone:'单独采购',line:'已含在产线报价',tooling:'已含在工装报价'};
    for(const s of first.scopes)for(const l of shownDesign(s)?.lines??[])for(const st of l.stations){
      const quoteLabel=(kind:'fixture'|'station')=>{const q=s.quotes.find(q=>q.line===l.line&&q.station===st.station&&q.kind===kind);
        return q?html(formatNumber(Number(q.amount))+' '+q.currency+' · '+coverage[q.coverage]):'待报价';};
      quoteLines.set(l.line+'/'+st.station,'<tr><th>'+html(st.operation)+'<small>'+html(st.station)+'</small></th><td>'+quoteLabel('fixture')+'</td><td>'+quoteLabel('station')+'</td></tr>');
    }
    const cards=metricCard('预计新增投资',formatNumber((line+tool)/10000),capitalUnit+' · 全周期')+
      metricCard('新增产线',formatNumber(line/10000),capitalUnit)+metricCard('自制工装',formatNumber(tool/10000),capitalUnit);
    const body='<section class="os-panel"><div class="os-panelhead"><div><h2>投资明细</h2><p>按实物归集，共用产线只计一次。金额单位为'+html(capitalUnit)+'。</p></div>'+
      '<a class="os-link" data-finance-nav href="'+html(investmentUrl)+'">查看 08 设备与投资</a></div>'+
      table(['产线 / 关联产品','类别','数量','单价','预计投入','付款年份',''],rows,'新增投资明细')+
      (allocations.length?'<details class="os-notes"><summary>查看新增产线的产品分摊</summary>'+
        table(['产品','产线','分摊比例','分摊金额（'+html(capitalUnit)+'）'],allocations.join(''),'新增产线分摊')+'</details>':'')+
      '<details class="os-notes"><summary>查看夹具与工位报价</summary>'+
        table(['工序','夹具 / 套','工位 / 台'],[...quoteLines.values()].join(''),'夹具与工位报价')+'</details>'+
      '<details class="os-notes"><summary>既有产线参考价（不计入新增投资）</summary>'+
      refs.map(([k,r])=>'<p>'+html(names.get(k)?.title??k)+' · '+formatNumber(Number(r[0].value)/10000)+' 万元</p>').join('')+'</details></section>'+
      '<section class="os-panel"><div class="os-panelhead"><div><h2>年度付款计划</h2><p>按已关联到这些资产的付款计划汇总，未关联的金额列入待排期。</p></div></div>'+
      table([...summary.map(([k])=>html(k)),'待排期','全周期合计'],'<tr>'+[...summary.map(([,n])=>n),pending,line+tool].map(n=>'<td>'+formatNumber(n/10000)+' '+html(capitalUnit)+'</td>').join('')+'</tr>','年度付款计划')+'</section>';
    return {cards,body};
  }
  function render(){
    const {cards,body}=tab==='assets'?capital():labor();
    const scopeLabel=host.parentElement?.querySelector('[data-manufacturing-scope]');
    if(scopeLabel)scopeLabel.textContent=tab==='assets'?'全部产品 · 全周期 · '+capitalCurrency:productName()+' · '+yearName(year)+' · '+scope(product,year).currency;
    summary.setAttribute('aria-label',tab==='assets'?'固定资产投资汇总':'直接人工成本汇总');
    summary.style.setProperty('--fin-operation-columns',tab==='assets'?'3':'4');
    summary.innerHTML=cards;summary.hidden=false;
    host.innerHTML='<div class="os-bar"><div class="os-tabs" role="group" aria-label="制造与人工页面">'+
      [['labor','直接人工成本'],['assets','固定资产投资']].map(([k,l])=>'<button data-action="tab-'+k+'" aria-pressed="'+(tab===k)+'">'+l+'</button>').join('')+
      '</div></div>'+body+(tab==='labor'?'<p><a class="os-link" data-finance-nav href="'+html(options.sourceUrl(product,year))+'">工序设计与报价依据</a></p>':'');
  }
  function comparison(preview:Preview,isAsset:boolean){
    const rows:string[]=[];
    for(const [i,period] of preview.candidate.periods.entries()){
      const changes=isAsset?preview.comparison.periodic[i]:preview.comparison.products[product]?.periodic[i];
      for(const [key,label] of isAsset?[['capital_payments','计划付款'],['depreciation','折旧'],['cash_flow','现金流']]:
        [['unit_labor','单件人工'],['labor','年度直接人工']]){
        const change=changes?.[key];
        if(change&&change.before?.value!==change.after?.value)
          rows.push(tableCells([yearName(period),label,change.before?.displayValue??'—',change.after?.displayValue??'—']));
      }
    }
    return rows.length?table(['年份','财务影响','修改前','修改后'],rows.join(''),'财务影响'):'';
  }
  const selected=(from:string,to=from)=>({from,to});
  const evidence={reviewer:options.reviewer,reference:'03 制造与人工 · '+options.version};
  const rateChange=(p:string,rate:string)=>({collection:'operations',productKey:product,record:{type:'rate',rate,currency:scope(product,p).currency,...evidence}});
  const updateScope=()=>{
    const url=new URL(location.href);url.searchParams.delete('opsSample');url.searchParams.set('opsView',tab);url.searchParams.set('product',product);url.searchParams.set('period',year);
    history.replaceState(history.state,'',url);
  };
  function openEditor(title:string,subtitle:string,fields:string,build:(form:FormData)=>Command,isAsset=false){
    const opener=document.activeElement as HTMLElement|null,dialog=document.createElement('dialog');
    dialog.className='os-dialog';dialog.setAttribute('aria-label',title);
    dialog.innerHTML='<div class="os-panelhead"><div><h2>'+html(title)+'</h2><p>'+html(subtitle)+'</p></div><button type="button" class="os-close" aria-label="关闭">×</button></div>'+
      '<form><div class="os-fields">'+fields+'</div><div class="os-result" aria-live="polite"></div><div class="os-actions"><button class="small-btn" type="submit">预览变化</button>'+
      '<button class="primary" type="button" data-save disabled>确认保存到当前 Case</button></div></form>';
    host.append(dialog);dialog.showModal();
    const form=dialog.querySelector('form')!,out=dialog.querySelector<HTMLElement>('.os-result')!,save=dialog.querySelector<HTMLButtonElement>('[data-save]')!;
    const close=dialog.querySelector<HTMLButtonElement>('.os-close')!;
    let sequence=0,saving=false,receipt:{command:Command;preview:Preview;key:string}|null=null;
    const endpoint=options.endpoint+'/versions/'+encodeURIComponent(options.version);
    close.onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(saving)e.preventDefault();};
    dialog.onclose=()=>{sequence++;delete host.dataset.dirty;dialog.remove();opener?.focus({preventScroll:true});};
    form.oninput=()=>{sequence++;receipt=null;save.disabled=true;out.textContent='';host.dataset.dirty='true';};
    form.onsubmit=async event=>{
      event.preventDefault();if(saving)return;
      const token=++sequence;receipt=null;save.disabled=true;
      try{
        const command=build(new FormData(form));
        out.textContent='正在计算当前 Case 的变化…';
        const preview:Preview=await options.api(endpoint+'/preview?view=panel',{changeSet:command.changeSet,effectivePeriod:command.effectivePeriod,
          revision:options.revision,requestKey:crypto.randomUUID(),reason:title,clientSequence:token,panelProjection:'impact'});
        if(token!==sequence||!dialog.isConnected)return;
        out.innerHTML=(command.description??'')+comparison(preview,isAsset);
        if(preview.saveBlocked){out.append(document.createTextNode(preview.errors?.map(e=>e.message).join(' ')||'该修改会导致计算不完整，请调整后重新预览。'));return;}
        if(!out.textContent)out.textContent='已预览，财务结果没有金额变化。';
        receipt={command,preview,key:crypto.randomUUID()};save.disabled=false;
      }catch(e){if(token===sequence)out.textContent=(e as Error).message;}
    };
    save.onclick=async()=>{
      if(!receipt||saving)return;
      const {command,preview,key}=receipt;saving=true;host.dataset.saving='true';
      for(const el of form.querySelectorAll<HTMLInputElement>('button,input,select'))el.disabled=true;
      close.disabled=true;
      try{
        await options.api(endpoint,{requestKey:key,revision:options.revision,reason:title,changeSet:command.changeSet,
          effectivePeriod:command.effectivePeriod,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},'PUT');
        delete host.dataset.dirty;delete host.dataset.saving;updateScope();location.reload();
      }catch(e){
        const error=e as Error&{status?:number};
        if(error.status===409)receipt=null;
        out.textContent=error.message+(error.status===409?' 请刷新页面，核对最新 Case 后重新预览。':'');
        saving=false;delete host.dataset.saving;close.disabled=false;
        for(const el of form.querySelectorAll<HTMLInputElement>('button,input,select'))el.disabled=false;
        save.disabled=!receipt;
      }
    };
  }
  function assetEditor(a:Asset){
    const old=a.row?.record,oldQty=a.qty;
    const order=old?.orderPeriod??periods[0].key,available=periods.slice(periods.findIndex(p=>p.key===order));
    const productOptions=products.filter(p=>names.get(a.line)?.products.has(p.label));
    const linked=first.assets.find(r=>r.record.lineId===a.line&&r.record.category==='line')?.record.allocations;
    const ownership=old?'':'<label>订单年份<select name="order">'+choices(available,year)+'</select></label>'+
      '<label>投用年份<select name="service">'+choices(available,year)+'</select></label>'+
      '<label>折旧年限<input type="number" min="1" max="40" step="any" required name="life"></label>'+
      numberInput('residual','预计残值（'+a.currency+'）',0,0)+
      productOptions.map(p=>{const weight=linked?.find(r=>r.productKey===p.key)?.share;
        return '<label>'+html(p.label)+'分摊（%）<input type="number" min="0" max="100" step="any" required name="share:'+html(p.key)+'" value="'+
          (weight?Number(weight)*100:productOptions.length===1?100:'')+'"></label>';}).join('');
    openEditor('修改投资测算',a.title+' · '+a.label+' · '+a.source,
      numberInput('price','单价（万 '+a.currency+'）',Number((a.price/10000).toFixed(10)),0)+numberInput('qty','数量',oldQty,0,'1')+
      '<label>付款安排<select name="period"><option value="keep">保留当前安排</option><option value="pending">全额待排期</option>'+
      available.map(p=>'<option value="'+html(p.key)+'">'+html(yearName(p.key))+' 全额支付</option>').join('')+'</select></label>'+ownership,f=>{
        const price=Decimal.from(String(f.get('price'))).mul(Decimal.from(10000));
        const scale=w.operationCapital?.currencies[a.currency]??2;
        if(price.cmp(Decimal.from(price.text(scale)))!==0)throw Error('单价超过币种精度。');
        const qty=Number(f.get('qty')),gross=price.mul(Decimal.from(qty)).text(scale),period=String(f.get('period'));
        const payments=period==='keep'?a.schedule:period==='pending'?[]:[{id:'plan',period,share:'1',reference:evidence.reference}];
        if(old&&price.cmp(Decimal.from(a.price))===0&&qty===oldQty&&JSON.stringify(payments)===JSON.stringify(a.schedule))throw Error('请先修改金额、数量或付款安排。');
        const allocations=old?.allocations??productOptions.map(p=>({productKey:p.key,share:Decimal.from(String(f.get('share:'+p.key))).div(Decimal.from(100)).text(8)})).filter(r=>Number(r.share)>0);
        if(!old&&allocations.reduce((n,r)=>n.add(Decimal.from(r.share)),Decimal.from(0)).cmp(Decimal.from(1))!==0)throw Error('各产品分摊比例合计须为 100%。');
        const record={...(old??{kind:'asset',assetId:'ME-'+crypto.randomUUID(),title:a.title+' · '+a.label,category:a.kind,mode:'new',lineId:a.line,
          orderPeriod:String(f.get('order')),servicePeriod:String(f.get('service')),residual:String(f.get('residual')),allocations,basis:'03 制造与人工 · 产品分摊',
          purchaseReference:a.source,meReference:a.source}),life:String(old?.life??f.get('life')),gross,quantity:String(qty),unitPrice:price.text(scale),payments,paymentPending:payments.length?undefined:true};
        const scheduleLabel=(rows:typeof payments)=>rows.length?rows.map(p=>yearName(p.period)+' '+(Number(p.share)*100)+'%').join('、'):'待排期';
        return {effectivePeriod:selected(record.orderPeriod),changeSet:[{collection:'capital',...(a.row?{key:a.row.key}:{}),currency:a.currency,record}],
          description:table(['项目','修改前','修改后'],tableCells(['投资额（万 '+a.currency+'）',formatNumber(a.price*a.qty/10000),formatNumber(Number(gross)/10000)])+
            tableCells(['付款安排',scheduleLabel(a.schedule),scheduleLabel(payments)]),'投资变化')};
      },true);
  }
  host.onclick=e=>{
    const b=(e.target as Element).closest<HTMLButtonElement>('button');if(!b||!host.contains(b)||b.closest('dialog'))return;
    if(b.dataset.product&&b.dataset.year){
      const scroll=b.closest('.os-scroll')?.scrollLeft??0;product=b.dataset.product;year=b.dataset.year;updateScope();render();
      const matrix=host.querySelector<HTMLElement>('.os-scroll');if(matrix)matrix.scrollLeft=scroll;
      host.querySelector<HTMLElement>('.os-cell.selected')?.focus({preventScroll:true});return;
    }
    const action=b.dataset.action??'';
    if(action.startsWith('tab-')){tab=action.slice(4);updateScope();render();return;}
    if(action.startsWith('metric-')){metric=action.slice(7) as typeof metric;render();return;}
    const v=trial(product,year),context=productName()+' · '+yearName(year);
    if(action==='rate'&&canRate){
      openEditor('修改当年时薪',context,numberInput('rate','时薪（'+scope(product,year).currency+'/小时）',v.rate,0),f=>{
        const rate=String(f.get('rate'));if(Number(rate)===v.rate)throw Error('请先修改时薪。');
        return {effectivePeriod:selected(year),changeSet:[rateChange(year,rate)],description:table(['年份','原时薪','新时薪'],tableCells([yearName(year),formatNumber(v.rate,4),formatNumber(Number(rate),4)]),'时薪变化')};
      });return;
    }
    if(action==='growth'&&canRate&&years.length>1){
      const selectable=years.slice(1);
      openEditor('按年涨幅填充',productName()+' · 从起始年份的上一年时薪递推',
        '<label>起始年份<select name="from">'+choices(selectable,year===years[0].key?selectable[0].key:year)+'</select></label>'+
        '<label>结束年份<select name="to">'+choices(selectable,years.at(-1)!.key)+'</select></label>'+numberInput('growth','年变化率（%）',5,-100),f=>{
          const start=periods.findIndex(y=>y.key===f.get('from')),end=periods.findIndex(y=>y.key===f.get('to'));
          if(start<=0||end<start)throw Error('请检查起止年份。');
          const source=scope(product,periods[start-1].key);
          let rate=Decimal.from(source.rateCurrency===source.currency&&source.rate?source.rate.rate:source.hourlyRate??'');
          const factor=Decimal.from(1).add(Decimal.from(String(f.get('growth'))).div(Decimal.from(100)));
          const rows:string[]=[];
          const changeSet=periods.slice(start,end+1).map(y=>{
            const old=scope(product,y.key);
            if(!old.selectedKey||old.hourlyRate===null)throw Error(yearName(y.key)+' 缺少已启用工序或时薪。');
            rate=rate.mul(factor);const value=rate.text(8);
            rows.push(tableCells([y.label,formatNumber(numeric(old.hourlyRate),4),formatNumber(Number(value),4)]));
            return {...rateChange(y.key,value),periodKey:y.key};
          });
          return {effectivePeriod:selected(periods[start].key,periods[end].key),changeSet,description:table(['年份','原时薪','新时薪'],rows.join(''),'逐年时薪变化')};
      });return;
    }
    if(action.startsWith('station-')&&canEdit){
      const s=v.stations[Number(action.slice(8))],design=v.design?.record;if(!s||design?.type!=='design')return;
      openEditor('修改工序假设',context+' · '+s.name,numberInput('people','人数',s.people,0,'any',1000)+numberInput('ct','节拍（秒/循环）',s.ct,0.00000001)+
        numberInput('repeats','每件循环次数',s.repeats,1,'1')+numberInput('output','每循环产出（件）',s.output,1,'1')+numberInput('efficiency','人工效率（%）',s.efficiency,0.000001,'any',100),f=>{
          const values={people:String(f.get('people')),ct:String(f.get('ct')),repeats:String(f.get('repeats')),output:String(f.get('output')),
            efficiency:Decimal.from(String(f.get('efficiency'))).div(Decimal.from(100)).text(8)};
          const old=design.stations.find(st=>st.line===s.line&&st.station===s.id)!;
          if(Object.entries(values).every(([k,n])=>old[k as keyof typeof values]!==null&&Number(old[k as keyof typeof values])===Number(n)))throw Error('请先修改工序假设。');
          const revised={...design,...evidence,revision:'ME-'+crypto.randomUUID(),stations:design.stations.map(st=>st===old?{...st,...values}:st)};
          return {effectivePeriod:selected(year),changeSet:[{collection:'operations',productKey:product,record:revised},
            {collection:'operations',productKey:product,record:{type:'selection',sourceKey:'new-design',mode:'design',...evidence}}]};
      });return;
    }
    if(action.startsWith('asset-')&&canEdit){const a=assets[Number(action.slice(6))];if(a)assetEditor(a);}
  };
  render();
}
