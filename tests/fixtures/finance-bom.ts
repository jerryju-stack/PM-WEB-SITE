import {addBusinessRecord} from '../../lib/finance-business.ts';
import {Decimal} from '../../lib/finance-decimal.ts';
import {addInput,laborScenario} from './finance-p06.ts';

// Project BOM v7 acceptance plan, section 5. Empty usage means the part is absent.
export const bomSample=`CLP-008,安装卡扣,久川冲压,4,2,0.48,CNY,0.02,1200
SCR-M3-08,M3 壳体螺钉,恒序紧固件,6,4,0.12,CNY,0.01,0
NUT-M3-IN,M3 黄铜螺纹嵌件,恒序紧固件,4,2,0.28,CNY,0.01,0
CON-012,12 针主线束对接壳,森桥连接,1,1,0.42,EUR,0.12,0
GSK-CP01,连接器密封圈,禾宁橡塑,1,1,0.38,CNY,0.01,1800
PAD-FOAM,防异响泡棉垫,禾宁橡塑,4,2,0.17,CNY,0.01,300
SPR-GND,接地弹片,久川冲压,2,1,6,JPY,0.02,950
LAB-ID,序列号追溯标签,云禾标识,1,1,0.09,CNY,0,0
FDM-GL01,半透半反前镜片,岚光光学,1,,46,CNY,0.8,6800
FDM-LCD,宽屏液晶显示模组（含背光）,澄景显示,1,,26.5,USD,3,0
FDM-PCBA,视频处理主板总成,澄屿电子,1,,18.6,USD,1.8,0
FDM-HSD,高速视频转接线,森桥连接,1,,1.85,EUR,0.4,0
FDM-FPC,显示屏柔性排线,森桥连接,1,,5.4,CNY,0.1,850
FDM-OCA,光学贴合胶片,岚光光学,1,,85,JPY,0.12,450
FDM-HS01,铝制散热板,久川冲压,1,,8.4,CNY,0.16,4200
FDM-TIM,主板导热垫,禾宁橡塑,2,,0.85,CNY,0.02,240
FDM-BEZ,显示镜前框,岳岑注塑,1,,9.6,CNY,0.22,27000
FDM-CVR,显示镜后壳,岳岑注塑,1,,12.5,CNY,0.25,35000
FDM-LEV,显示模式切换拨杆,岳岑注塑,1,,2.3,CNY,0.05,3600
FDM-MNT,显示镜风挡安装支架,砺原压铸,1,,14.2,CNY,0.35,16500
EC-CELL,电致变色镜片组件,岚光光学,,1,8.5,USD,1.1,7800
EC-PCBA,防眩控制主板总成,澄屿电子,,1,4.2,USD,0.45,0
EC-ALS,前向环境光传感器小板,微泓光电,,1,48,JPY,0.1,0
EC-GLR,后向眩光传感器小板,微泓光电,,1,54,JPY,0.1,0
EC-BEZ,防眩镜前框,岳岑注塑,,1,5.9,CNY,0.15,18500
EC-CVR,防眩镜后壳,岳岑注塑,,1,7.8,CNY,0.2,22000
EC-RET,控制板固定架,久川冲压,,1,1.35,CNY,0.05,1600
EC-LGP,指示灯导光柱,岚光光学,,1,0.52,CNY,0.01,1850
EC-SEAL,镜片缓冲压条,禾宁橡塑,,2,0.62,CNY,0.02,620
EC-CNT,变色镜片供电触片,久川冲压,,2,0.08,EUR,0.02,1100
EC-BTN,防眩功能按键帽,岳岑注塑,,1,0.72,CNY,0.02,2100
EC-MNT,防眩镜风挡安装支架,砺原压铸,,1,8.6,CNY,0.25,9800`.split('\n').map(line=>line.split(','));

export const bomPeriod='year-1';
export const bomFixed=(value:string,scale=(value.split('.')[1]??'').length)=>({
  coefficient:BigInt(Decimal.from(value).text(scale).replace('.','')).toString(),scale
});
export function bomScenario(independentClip=false){
  const snapshot=laborScenario();
  snapshot.name='BOM acceptance · Approved baseline';
  snapshot.products=[
    {key:'fdm20',label:'FDM-20 全显示内后视镜',metadata:{active:true}},
    {key:'ec20',label:'EC-20 自动防眩内后视镜',metadata:{active:true}}
  ];
  snapshot.markets=[{key:'eu',label:'Europe',metadata:{}}];
  snapshot.lines=[
    {key:'line-a',label:'FDM line',metadata:{productKey:'fdm20'}},
    {key:'line-ec',label:'EC line',metadata:{productKey:'ec20'}}
  ];
  const legacy=snapshot.inputs;
  snapshot.inputs=legacy.map(row=>({...row,productKey:'fdm20'}));
  snapshot.inputs.push(...legacy.map(row=>({...row,key:'ec-'+row.key,productKey:'ec20',lineKey:row.lineKey?'line-ec':null})));
  snapshot.periods[1].metadata.calendarYear=2027;
  snapshot.policy.currencyScales.EUR=2;
  // The shared FX snapshot stores units of each currency per USD. These legacy period inputs
  // express CNY per original currency directly, including exact 7/8/0.05 conversion rates.
  for(const [code,rate] of [['USD','7'],['EUR','8'],['JPY','0.05']]){
    const input=addInput(snapshot,'test-fx-'+code,'fx_to_base',rate,bomPeriod,'fdm20','CNY/'+code);
    input.productKey=null;input.currency=null;input.valueKind='rate';
    snapshot.sources.push({...snapshot.sources[0],key:'test-fx-source-'+code,externalKey:'Test FX '+code,
      sheet:null,cell:null,mappingStatus:'mapped'});
    input.sourceKey='test-fx-source-'+code;
  }
  for(const [index,[product,volume,sales]] of [['fdm20','12000','800'],['ec20','8000','300']].entries()){
    const base={collection:'business',productKey:product,marketKey:'eu'};
    addBusinessRecord(snapshot,{...base,recordType:'commercial',reference:'Synthetic European sales forecast',currency:'CNY',
      values:{vehicles:bomFixed(volume),configuration:bomFixed('1'),units_per_vehicle:bomFixed('1'),sales_price:bomFixed(sales)}},[bomPeriod]);
    for(const [partNumber,partName,supplier,fdm,ec,price,currency,adjustment,tooling] of bomSample){
      const usage=index?ec:fdm;
      if(!usage)continue;
      const secondAsset=independentClip&&index===1&&partNumber==='CLP-008';
      const ownsTooling=index===0||!fdm||secondAsset,assetKey='chk-'+partNumber+(secondAsset?'-ec':'');
      addBusinessRecord(snapshot,{...base,recordType:'bom',partNumber,partName,supplier,partUnit:'pieces',assetKey,toolingCurrency:'CNY',
        reference:'Q27-'+partNumber,currency,values:{part_quantity:bomFixed(usage),part_price:bomFixed(price),
          landed_adjustment:bomFixed(adjustment),...(ownsTooling?{tooling:bomFixed(tooling,2)}:{})}},[bomPeriod]);
    }
  }
  return snapshot;
}
