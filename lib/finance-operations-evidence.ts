import type {Store} from './database.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import {CqaWorkbook,addresses} from './finance-cqa.ts';
import {reviewedFinanceAttachment,reviewedTemplateSha} from './finance-cqa-attachments.ts';
import {Decimal} from './finance-decimal.ts';
import {timeFinance} from './finance-performance.ts';
import type {FinanceTimings} from './finance-performance.ts';

const columns=['I','J','K','L','M','N','O'] as const;
function readQuotes(book:CqaWorkbook) {
  const sheet=book.sheets.find(row=>row.name==='AME')!;
  const merges=book.xml(sheet.path).worksheet.mergeCells?.mergeCell??[];
  const merged=new Map<string,string>();
  for(const merge of Array.isArray(merges)?merges:[merges]){
    const range=merge['@_ref'];
    for(const address of addresses(range))merged.set(address,range);
  }
  const read=(sheet:string,cell:string,shift:number,selected?:ReadonlyMap<string,ReturnType<CqaWorkbook['cell']>>)=>{
    const range=sheet==='AME'?merged.get(cell):undefined;
    const address=range?.split(':')[0]??cell,entry=selected?.get(address)??book.cell(sheet,address);
    return {sheet,cell:entry.address,range:range??null,value:entry.state==='number'?
      Decimal.from(entry.value!).mul(Decimal.from(shift)).text(2):null,unit:shift===1?'units':'thousand CNY'};
  };
  const lineIds=new Map<number,ReturnType<typeof read>[]>();
  const products=new Map<string,{lines:string[];tooling:ReturnType<typeof read>}>();
  const lookup=['C595','C600','D298'] as const;
  for(const {name} of book.sheets.filter(row=>row.name.startsWith('Financials '))){
    const selected=book.selectedCells(name,lookup);
    const rows=lookup.slice(0,2).map(cell=>/^AME!\$?F\$?(\d+)/.exec(selected.get(cell)?.formula??'')?.[1]);
    if(rows.some(row=>!row))continue;
    const lines=rows.map(text=>{
      const row=Number(text);
      const cells=columns.map(col=>read('AME',col+row,col==='K'||col==='N'?1:1000));
      const anchor=Number(cells[3].cell.slice(1));
      if(!lineIds.has(anchor))lineIds.set(anchor,cells);
      return 'ame-'+anchor;
    });
    products.set(name,{lines:[...new Set(lines)],tooling:read(name,'D298',1000,selected)});
  }
  return {fingerprint:book.fingerprint,lines:new Map([...lineIds].map(([row,fields])=>['ame-'+row,fields])),products};
}

export type OperationsEvidence=ReturnType<typeof readQuotes>;
const cache=new Map<string,{path:string;modified:number;changed:number;sha:string;data:OperationsEvidence}>();
export function operationsEvidence(store:Store,project:string,s:FinanceSnapshot,timings?:FinanceTimings):OperationsEvidence|null {
  if(!s.sources.some(row=>row.fingerprint===reviewedTemplateSha))return null;
  const previous=cache.get(project);
  const attachment=reviewedFinanceAttachment(store,project,[reviewedTemplateSha],previous,timings);
  if(!attachment)return null;
  if(!attachment.bytes)return previous?.data??null;
  const {path,modified,changed,sha,bytes}=attachment,book=timeFinance(timings,'workbook_open',()=>new CqaWorkbook(bytes));
  const data=timeFinance(timings,'workbook_quotes',()=>readQuotes(book));
  if(cache.size>=8)cache.delete(cache.keys().next().value!);
  cache.set(project,{path,modified,changed,sha,data});
  return data;
}
