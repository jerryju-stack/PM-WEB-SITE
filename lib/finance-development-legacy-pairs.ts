import type {FinanceSnapshot} from './finance-contracts.ts';
import {hasReviewedTemplate} from './finance-cqa-attachments.ts';
import {developmentCosts} from './finance-development.ts';

// Stable input keys verified against the archived CASE-001 expense snapshot.
// The workbook fingerprint gates reading this manifest. It is not a grouping key.
const reviewedPairs=[
  ['pm-2','outboard','9e25a59e184d7587285db883','0350e78846ed127f0103d7c4'],
  ['pm-6','outboard','e220ee6d387b8ac71a3cd503','4a778e509b5c59d0d96ab7f6'],
  ['pm-8','center','b9d03e500538c09eda85160c','2ff17f20460d169d1e1e22e7'],
  ['pm-10','center','42918a255563dcb9fe1fe19a','7e9d8d23aa332b829adb80b8'],
  ['pm-11','double_buckle','1c5a8cbb354d5a66b5b28ee0','abe8bbb71f5c9c3e588563b2'],
  ['pm-12','single_buckle','3d7d2bf436d0c232fd50b5fa','997cf0ffe358c9153a563cde'],
  ['pv-9','outboard','6534686e9a4a3f9b9ca499a6','7b2edd2c97c6828effc7183b'],
  ['pv-10','outboard','e540e5523cca23385c52b6b2','8704ee6cb5f0b9afe4296dd8'],
  ['pv-11','center','6248e29f09d8c46e2b7a8e96','168164a208b65084803b1c33'],
  ['pv-12','center','7e813721cd235987608485e9','95ebd2997da1307911da15f3'],
  ['pv-13','double_buckle','0558d1ea8205a7c5224251cf','3c07739d413dc95a98cbff0b'],
  ['pv-14','single_buckle','1308d980b2ff6f3cacef1e1d','299c862d61b3affd033e44d4']
] as const;

export function reviewedDevelopmentPairs(s:FinanceSnapshot) {
  if(!hasReviewedTemplate(s))return [];
  const costs=new Map(developmentCosts(s).map(row=>[row.key,row]));
  return reviewedPairs.flatMap(([key,product,pre,launch])=>{
    const first=costs.get('p10:'+pre),second=costs.get('p10:'+launch);
    if(!first||!second)return [];
    const pair=[first,second];
    const module=key.startsWith('pm-')?'engineering':'validation';
    if(pair.some((row,i)=>{
      const cost=row.conversion.cost;
      return row.module!==module||row.conversion.commitmentKey||row.currency!==first.currency||
        cost.period!==(i?'year-2019':'year-0')||cost.allocations.length!==1||cost.allocations[0].productKey!==product||
        (module==='engineering'?cost.category!=='labor':cost.stage!=='PV'||cost.category!=='fixture'||!!cost.coverage.length);
    }))return [];
    return [{key,module,quoteRow:key.slice(3),product,rows:pair}];
  });
}
