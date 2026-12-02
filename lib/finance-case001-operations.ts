import {createHash} from 'node:crypto';
import type {CqaWorkbook} from './finance-cqa.ts';
import {Decimal,ZERO} from './finance-decimal.ts';
import {batch,fixed,format,periodColumn,periods,products,thousand,worksheet} from './finance-case001-template.ts';
import type {ChangeBatch} from './finance-case001-template.ts';

const shortHash=(s:string)=>createHash('sha256').update(s).digest('hex').slice(0,24);
export function manufacturingRoutes(book:CqaWorkbook,years:number[]):ChangeBatch[]{
  const result:ChangeBatch[]=[],ame=worksheet(book,'AME');
  for(const year of years){
    const col=periodColumn(year),period=periods[year];
    for(const p of products){
      const financials=worksheet(book,p.sheet);
      const volume=Decimal.from(financials.numeric(col+'183').mul(thousand).text(0));
      const stations:Record<string,string>[]=[],lines:Record<string,string>[]=[];
      for(const [j,row] of p.lines.entries()){
        const field=(c:string)=>ame.numeric(c+row),line='ame-'+(row===33?32:row);
        const load=volume.mul(Decimal.from(p.cycles)).mul(field('F')).div(Decimal.from('21.75').mul(Decimal.from(300*3600)).mul(field('G')));
        const ceil=new Decimal((load.n*100000000n+load.d-1n)/load.d,100000000n);
        lines.push({line,shifts:'3',hours:'7.25',days:'300',allocation:format(ceil),oee:format(field('G'))});
        stations.push({station:'op-'+row,operation:ame.value('C'+row).trim(),line,people:format(field('E')),ct:format(field('F')),output:'1',
          repeats:String(p.cycles),efficiency:format(financials.numeric(j?'D599':'D594'))});
      }
      const sourceKey='p09:'+shortHash(JSON.stringify([p.key,period,'design','AME-001']));
      const rate=financials.numeric('D590').mul(financials.numeric(col+'392')).div(financials.numeric('E392'));
      for(const record of [
        {type:'design',revision:'AME-001',lines,stations,reference:'AME!E31:H36、各产品 C594:D600；产能份额按当年需求/理论年产能估算，非已预留份额。'},
        {type:'rate',rate:format(rate),currency:'CNY',reference:p.sheet+'!D590 × '+col+'392 / E392（报价年费率）'},
        {type:'selection',mode:'design',sourceKey,reference:'采用报价设计工时；实测工时与批次资料未提供。'}
      ]){
        result.push(batch([{collection:'operations',productKey:p.key,record:{...record,reviewer:'模板001 报价复现'}}],period));
      }
    }
  }
  return result;
}
export function capitalTerms(book:CqaWorkbook):ChangeBatch[]{
  const gross=worksheet(book,'AME').numeric('L32').mul(thousand),p0=periods[0],p1=periods[1];
  const shares=new Map(products.slice(0,2).map(p=>[p.key,Decimal.from(worksheet(book,p.sheet).numeric('D295').mul(thousand).div(gross).text(8))]));
  const life=worksheet(book,products[0].sheet).numeric('S306'),discount=worksheet(book,'Exec Sum ').numeric('C162');
  const capital=(record:unknown)=>({collection:'capital',currency:'CNY',record});
  const changes:any[]=[capital({kind:'asset',assetId:'AME-3PGA-001',title:'3PGA 共用新生产线',category:'line',mode:'new',
    purchaseReference:'AME!J32:L33；报价计划采购',meReference:'AME!C32:C33；Financials S306=10年；按原直线折旧反算残值0',lineId:'ame-32',
    basis:'按两款卷收器 D295 与 AME 合计拆分；分配比例保留8位。',allocations:[...shares].map(([productKey,ratio])=>({productKey,share:format(ratio)})),
    orderPeriod:p0,servicePeriod:p1,life:format(life),residual:'0',gross:format(gross),
    payments:[{id:'planned-year0',period:p0,share:'1',reference:'两张卷收器财务表 D295、D342；投产前预测付款'}]}),
    capital({kind:'valuation',discount:format(discount),reference:'Exec Sum !C162 历史报价折现率'})];
  for(const p of products){
    const sheet=worksheet(book,p.sheet),tax=sheet.numeric('C329'),share=shares.get(p.key)??ZERO;
    changes.push(capital({kind:'terms',productKey:p.key,period:p0,receivableDays:format(sheet.numeric('D447')),payableDays:format(sheet.numeric('D448')),
      inventoryDays:format(sheet.numeric('D446')),days:360,tax:format(tax),release:false,reference:p.sheet+'!D446:D448；现金税见第329、340行；报表采用360天。'}));
    for(const [i,period] of periods.entries()){
      const v=(row:number)=>sheet.numeric(periodColumn(i)+row,true).mul(thousand);
      const dep=i?gross.mul(share).div(life):ZERO,payment=i?ZERO:gross.mul(share);
      const taxable=v(204).sub(v(210)),nativeTax=taxable.n>0n?taxable.mul(tax).neg():ZERO;
      const other=v(195).sub(dep).add(v(199)).add(v(201));
      const cash=v(195).sub(dep).add(v(193)).add(v(194)).sub(v(272)).add(v(340)).sub(nativeTax).add(v(342)).add(payment);
      changes.push({collection:'inputs',key:p.key+':'+period+':other_cost',value:fixed(other,2)},
        {collection:'inputs',key:p.key+':'+period+':cash_adjustment',value:fixed(cash,2)});
    }
  }
  return [batch(changes,p0,periods.at(-1)!)];
}
export function budgets(book:CqaWorkbook):ChangeBatch[]{
  const command=(action:string,record:unknown,period:string)=>batch([{collection:'budget_execution',action,record}],period);
  const result=[command('policy',{currency:'CNY',taxBasis:'exclusive',recognition:'service_acceptance',
    reference:'模板验证假设：以人民币、不含税、服务验收作为开发预算草稿的口径。原表未提供实际入账政策或凭证。'},periods[0])];
  for(const p of products){
    const sid='dev-'+p.key,scope='p12:scope:'+shortHash(sid);
    result.push(command('scope',{scopeId:sid,title:p.label+'开发预算',productKey:p.key,reference:p.sheet+'!D426:E426；报价开发预算。'},periods[0]));
    for(const i of [0,1]){
      const period=periods[i],cell=periodColumn(i)+'426';
      result.push(command('allocation',{scope,period,amount:fixed(worksheet(book,p.sheet).numeric(cell).mul(thousand),2),reference:p.sheet+'!'+cell+' × 1000；历史报价计划，待审批。',
        documentId:sid+'-'+period,title:p.label+'报价预算草稿',currency:'CNY'},period));
    }
  }
  return result;
}
