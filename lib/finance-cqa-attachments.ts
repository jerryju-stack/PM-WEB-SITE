import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Store} from './database.ts';
import {fileId} from './attachments.ts';
import type {FinanceSnapshot} from './finance-contracts.ts';
import {recordFinanceTime,timeFinance} from './finance-performance.ts';
import type {FinanceTimings} from './finance-performance.ts';

export const reviewedTemplateSha='15209409788e23a98f506d4997f3450f94da4d176fa14a16a8e281de3bd14591';
export const hasReviewedTemplate=(snapshot:FinanceSnapshot)=>snapshot.sources.some(row=>row.fingerprint===reviewedTemplateSha);

export function* reviewedAttachmentFiles(store:Pick<Store,'db'|'directory'>,project:string,hashes:readonly string[],timings?:FinanceTimings) {
  const attachments=timeFinance(timings,'attachment_index',()=>store.db.prepare('SELECT a.id,a.size,a.sha256 FROM attachments a JOIN tasks t ON t.id=a.task_id '+
    'WHERE t.project_id=? AND t.archived=0 AND a.sha256 IN ('+hashes.map(()=>'?').join(',')+') ORDER BY a.size,a.id').all(project,...hashes));
  for(const item of attachments){
    const path=join(store.directory,'uploads',fileId(String(item.id)));
    const stat=timeFinance(timings,'attachment_stat',()=>lstatSync(path,{throwIfNoEntry:false}));
    if(!stat?.isFile()||stat.size!==item.size||stat.size>20*1024*1024)continue;
    yield {path,modified:stat.mtimeMs,changed:stat.ctimeMs,sha:String(item.sha256),size:stat.size};
  }
}

export function reviewedFinanceAttachment(store:Pick<Store,'db'|'directory'>,project:string,hashes:readonly string[],cached?:{path:string;modified:number;changed:number;sha:string},
  timings?:FinanceTimings) {
  for(const identity of reviewedAttachmentFiles(store,project,hashes,timings)){
    if(cached?.path===identity.path&&cached.modified===identity.modified&&cached.changed===identity.changed&&cached.sha===identity.sha){
      if(timings)recordFinanceTime(timings,'workbook_hit');
      return {...identity,bytes:null};
    }
    let bytes:Buffer;
    try{bytes=timeFinance(timings,'attachment_read',()=>readFileSync(identity.path));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
    if(timeFinance(timings,'attachment_sha256',()=>createHash('sha256').update(bytes).digest('hex'))===identity.sha)return {...identity,bytes};
  }
  return null;
}
