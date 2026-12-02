import type {CqaWorkbook} from './finance-cqa.ts';
import {column} from './finance-cqa.ts';
import {Decimal,ONE,ZERO,sum} from './finance-decimal.ts';
import {batch,fixed,format,markets,periodColumn,periods,products,thousand,worksheet} from './finance-case001-template.ts';
import type {ChangeBatch} from './finance-case001-template.ts';

export function commercialFactory(book:CqaWorkbook):ChangeBatch[]{
  const volume=worksheet(book,'Vol_SBS_Updated');
  return periods.map((period,i)=>{
    const col=periodColumn(i),changes:any[]=[];
    for(const p of products){
      const sheet=worksheet(book,p.sheet),v=(row:number)=>sheet.numeric(col+row,true);
      if(i)for(const [j,m] of markets.filter(m=>m.product===p.key).entries()){
        const volumeRow=({'EU':5,'ROW':6,'US':4,'EU/ROW/US':7} as Record<string,number>)[m.geography];
        const cell=column(5+i)+volumeRow,units=Decimal.from(p.key==='outboard'?2:1);
        // Columns after M on the vehicle sheet are totals and mix percentages.
        const demand=Decimal.from(v(370+j).mul(thousand).text(0));
        const vehicles=i<=8?volume.numeric(cell,true):demand.div(units);
        const configuration=vehicles.n?demand.div(vehicles.mul(units)):ONE;
        const reference=i===10?p.sheet+'!N370:N379；EOP 后零需求；Vol_SBS_Updated 逐年数据止于 2026。':
          'Vol_SBS_Updated!'+cell+'；'+p.sheet+'!'+col+(370+j)+' / '+col+(377+j);
        changes.push({collection:'business',recordType:'commercial',productKey:p.key,marketKey:m.key,currency:'CNY',reference,
          values:{vehicles:fixed(vehicles),configuration:fixed(configuration),units_per_vehicle:fixed(units),sales_price:fixed(v(377+j))}});
      }
      const revenue=v(186),quantity=v(183).mul(thousand),perUnit=(row:number)=>quantity.n?v(row).mul(thousand).div(quantity):ZERO;
      const ratio=(row:number)=>revenue.n?v(row).div(revenue):ZERO;
      changes.push({collection:'business',recordType:'factory',productKey:p.key,marketKey:null,currency:'CNY',
        reference:p.sheet+'!'+col+'189:'+col+'209；fixed 按网站计算口径录入期间总额',values:{
          variable:fixed(perUnit(193)),fixed:fixed(v(194).mul(thousand),2),scrap:fixed(ratio(189)),warranty:fixed(ratio(197)),
          packaging:fixed(perUnit(198)),launch:fixed(v(200).mul(thousand),2),allocation:fixed(v(209).mul(thousand),2)}});
    }
    return batch(changes,period);
  });
}
export function materialCosts(book:CqaWorkbook,tooling:boolean):ChangeBatch[]{
  const materials:any[]=[],extras:any[]=[],quotes:any[]=[];
  const rates:Record<string,Decimal>={CNY:ONE,USD:worksheet(book,'Input').numeric('C8'),EUR:worksheet(book,'Input').numeric('C9')};
  for(const m of markets){
    const sheet=worksheet(book,m.sheet);
    for(let row=m.first;row<=m.last;row++){
      const val=(c:string)=>sheet.value(c+row),num=(c:string)=>sheet.numeric(c+row),has=(c:string)=>sheet.isNumeric(c+row);
      const part=val('J'),title=val('K')||val('L'),base={collection:'business',recordType:'bom',productKey:m.product,marketKey:m.key};
      if(tooling){
        if(row<m.toolFirst||row>m.toolLast||!has('AD')||!num('AD').n)continue;
        const supplier=[...new Set([val('AE'),val('V')].map(v=>v.trim()).filter(v=>/\b(?:SUP|ORG|OEM|SITE)_\d+/i.test(v)))].join(' / ');
        quotes.push({...base,partNumber:(part||title||'TOOL')+' #'+row+' 工装报价',currency:'CNY',assetKey:'quote-'+m.key+'-'+row,
          reference:m.sheet+'!AD'+row+',AE'+row+',V'+row+' · '+(supplier||'供应商未列明')+' · '+title+'；仅一次性模具报价，单位材料见同一原行。',
          values:{part_quantity:fixed(ZERO),part_price:fixed(ZERO),landed_adjustment:fixed(ZERO),tooling:fixed(num('AD'),2)}});
        continue;
      }
      if(!has('AC'))continue;
      const landed=num('AC'),code=val('AB').trim().toUpperCase(),currency=code==='RMB'?'CNY':code;
      if(has('M')&&num('M').n>0n&&has('AA')&&Object.hasOwn(rates,currency)){
        const qty=num('M'),quote=num('AA');
        materials.push({...base,partNumber:(part||val('K')||'BOM')+' #'+row,currency,
          reference:(m.sheet+'!M'+row+',AA'+row+':AC'+row+' · '+title+' · '+val('I')).slice(0,195),values:{
            part_quantity:fixed(qty),part_price:fixed(quote),landed_adjustment:fixed(landed.div(qty).sub(quote.mul(rates[currency])))}});
      }else if(landed.n){
        extras.push({...base,partNumber:'分摊费用 '+m.key+'-'+row,currency:'CNY',
          reference:m.sheet+'!AC'+row+' · 按每件成品的产能工装/标签费用，计价单位为一件成品',
          values:{part_quantity:fixed(ONE),part_price:fixed(ZERO),landed_adjustment:fixed(landed)}});
      }
    }
  }
  if(tooling)return [batch(quotes,periods[1])];
  const combined=[...materials,...extras];
  // Initialize each market before additional quotations in that market.
  const initial=markets.map(m=>combined.find(r=>r.marketKey===m.key));
  const ordered=[...initial,...combined.filter(r=>!initial.includes(r))];
  const batches:ChangeBatch[]=[];
  for(let i=0;i<ordered.length;i+=150)batches.push(batch(ordered.slice(i,i+150),periods[1]));
  return batches;
}
export function developmentCosts(book:CqaWorkbook):ChangeBatch[]{
  const changes:any[]=[],pm=worksheet(book,'PM'),dv=worksheet(book,'DV cost'),pv=worksheet(book,'PV cost');
  for(const p of products){
    const sheet=worksheet(book,p.sheet);
    const total=sum(p.pm.flatMap(row=>[...'GIJK'].map(c=>pm.numeric(c+row,true))));
    for(const i of [0,1]){
      const period=periods[i],share=sheet.numeric(periodColumn(i)+'426').mul(thousand).div(total);
      function add(module:string,category:string,stage:string|null,title:string,reference:string,amounts:Record<string,Decimal>,quantity=ONE,currency='CNY'){
        if(!sum(Object.values(amounts)).n)return;
        changes.push({collection:'development',action:'new',module,costRef:p.key+'-'+i+'-'+changes.length,currency,record:{
          title,group:'报价开发计划 · '+(i?'2019':'投产前'),category,role:module==='engineering'?'PM':null,stage,quantity:format(quantity),
          components:Object.fromEntries(Object.entries(amounts).map(([k,v])=>[k,format(v)])),period,paymentPeriod:period,reference,
          allocationBasis:'按产品财务表 D/E426 预算分期；付款期为验证假设。',allocations:[{productKey:p.key,share:'1'}],coverage:[],recovery:{method:'none'}}});
      }
      for(const row of p.pm){
        const hours=pm.numeric('D'+row,true);
        if(hours.n)add('engineering','labor',null,'项目管理工时与差旅','PM!D'+row+':G'+row,
          {rate:pm.numeric('E'+row).div(hours),travel:pm.numeric('F'+row,true).mul(share)},hours.mul(share));
      }
      for(const row of p.testing){
        const a=(c:string)=>dv.numeric(c+row,true).mul(share),b=(c:string)=>pv.numeric(c+row,true).mul(share);
        const eu=(c:string)=>a(c).div(Decimal.from('0.89'));
        for(const [category,title,c] of [['package','欧区 DV 测试包（含样件及夹具）','M'],['internal_test','欧区 DV 工程人工','T'],
          ['package','欧区系统许可','V'],['certification','欧区认证','W']]){
          add('validation',category,'DV',title,'DV cost!'+c+row+'；报价系数 /0.89',{rate:eu(c)},ONE,'EUR');
        }
        add('prototypes','sample',null,'欧区紧急样件费用包','DV cost!U'+row+'；报价系数 /0.89',{expedite:eu('U')},ONE,'EUR');
        add('prototypes','sample',null,'中国样件/性能检查及送样费用包','DV cost!Y'+row+' + AD'+row,{processing:a('Y'),freight:a('AD')});
        add('validation','internal_test','DV','中国 DV 人工与差旅','DV cost!AB'+row+':AC'+row,{rate:a('AB').add(a('AC'))});
        add('validation','package','PV','中国 PV 验证、人工与差旅','PV cost!Y'+row+' - O'+row,{rate:b('Y').sub(b('O'))});
        add('validation','fixture','PV','中国 PV 夹具','PV cost!O'+row,{rate:b('O')});
      }
    }
  }
  return [batch(changes,periods[0],periods[1])];
}
