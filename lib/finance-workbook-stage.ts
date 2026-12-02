import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {invalid} from './contracts.ts';

export const workbookStageTables=['finance_workbook_imports','finance_workbook_chunks'];
export const workbookMapping='case-001.1';
export const workbookChunkSize=256*1024;
const maxSize=20*1024*1024;
const lifetime=24*60*60*1000;
const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');

export function createWorkbookStage(db:DatabaseSync){
  db.exec(`CREATE TABLE finance_workbook_imports(
    id TEXT PRIMARY KEY,project_id TEXT NOT NULL,version_id TEXT NOT NULL,actor_uid TEXT NOT NULL REFERENCES identities(uid),
    base_revision INTEGER NOT NULL,file_sha TEXT NOT NULL,file_size INTEGER NOT NULL,mapping TEXT NOT NULL,
    expires_at INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('upload','ready','confirmed')),step INTEGER NOT NULL DEFAULT 0,
    candidate_sha TEXT,candidate_json TEXT,preview_json TEXT,result_json TEXT,confirmed_revision INTEGER,
    FOREIGN KEY(project_id,version_id) REFERENCES finance_versions(project_id,id),
    UNIQUE(project_id,version_id,actor_uid,base_revision,file_sha,mapping));
    CREATE INDEX finance_workbook_expiry ON finance_workbook_imports(expires_at) WHERE status<>'confirmed';
    CREATE TABLE finance_workbook_chunks(
      session_id TEXT NOT NULL REFERENCES finance_workbook_imports(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,sha256 TEXT NOT NULL,bytes TEXT NOT NULL,PRIMARY KEY(session_id,ordinal));`);
}
type Session={
  id:string;project_id:string;version_id:string;actor_uid:string;base_revision:number;file_sha:string;file_size:number;
  mapping:string;expires_at:number;status:'upload'|'ready'|'confirmed';step:number;candidate_sha:string|null;candidate_json:string|null;
  preview_json:string|null;result_json:string|null;confirmed_revision:number|null;
};
export function expireWorkbookStages(db:DatabaseSync){
  db.prepare("DELETE FROM finance_workbook_imports WHERE status<>'confirmed' AND expires_at<=?").run(Date.now());
}
export function workbookStages(db:DatabaseSync){
  const chunks=(s:Session)=>Math.ceil(s.file_size/workbookChunkSize);
  function find(actor:string,project:string,version:string,id:string){
    const session=db.prepare('SELECT * FROM finance_workbook_imports WHERE id=? AND project_id=? AND version_id=? AND actor_uid=?')
      .get(id,project,version,actor) as Session|undefined;
    if(!session) return invalid('Workbook import unavailable',404);
    if(session.status!=='confirmed'&&session.expires_at<=Date.now())return invalid('Workbook import expired. Select the file again.',410);
    return session;
  }
  function info(s:Session){
    const received=db.prepare('SELECT ordinal,sha256 FROM finance_workbook_chunks WHERE session_id=? ORDER BY ordinal').all(s.id);
    return {id:s.id,status:s.status,revision:s.base_revision,fileSha256:s.file_sha,mappingVersion:s.mapping,chunkSize:workbookChunkSize,
      chunkCount:chunks(s),received,step:s.step,expiresAt:s.expires_at,candidateSha256:s.candidate_sha,
      preview:s.preview_json?JSON.parse(s.preview_json):null,result:s.result_json?JSON.parse(s.result_json):null};
  }
  function start(actor:string,p:string,v:string,revision:number,fileSha:unknown,bytes:unknown){
    if(!Number.isSafeInteger(revision)||revision<0)return invalid('Finance revision required',409);
    if(typeof fileSha!=='string'||!/^[0-9a-f]{64}$/.test(fileSha)||typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<1||bytes>maxSize)
      return invalid('Select a valid Excel workbook up to 20 MiB.');
    expireWorkbookStages(db);
    const old=db.prepare(`SELECT * FROM finance_workbook_imports WHERE project_id=? AND version_id=? AND actor_uid=? AND mapping=? AND file_sha=?
      AND ((base_revision=? AND status<>'confirmed') OR (confirmed_revision=? AND status='confirmed')) ORDER BY rowid DESC LIMIT 1`)
      .get(p,v,actor,workbookMapping,fileSha,revision,revision) as Session|undefined;
    if(old){
      if(old.file_size!==bytes)return invalid('Workbook size conflicts with registered fingerprint',409);
      return info(old);
    }
    const id=randomUUID();
    db.prepare(`INSERT INTO finance_workbook_imports(id,project_id,version_id,actor_uid,base_revision,file_sha,file_size,mapping,expires_at,status)
      VALUES(?,?,?,?,?,?,?,?,?,'upload')`).run(id,p,v,actor,revision,fileSha,bytes,workbookMapping,Date.now()+lifetime);
    return info(find(actor,p,v,id));
  }
  function put(s:Session,ordinal:unknown,hash:unknown,encoded:unknown){
    if(typeof ordinal!=='number'||!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>=chunks(s)||
      typeof encoded!=='string'||typeof hash!=='string')return invalid('Invalid workbook batch');
    const length=Math.min(workbookChunkSize,s.file_size-ordinal*workbookChunkSize);
    if(encoded.length!==4*Math.ceil(length/3))return invalid('Workbook batch size mismatch');
    const bytes=Buffer.from(encoded,'base64');
    if(bytes.length!==length||bytes.toString('base64')!==encoded||sha(bytes)!==hash)return invalid('Workbook batch checksum mismatch');
    const prior=db.prepare('SELECT sha256 FROM finance_workbook_chunks WHERE session_id=? AND ordinal=?').get(s.id,ordinal);
    if(prior&&prior.sha256!==hash)return invalid('Workbook batch already contains different data',409);
    if(!prior){
      if(s.status!=='upload'||s.step>0)return invalid('Workbook batches are sealed',409);
      db.prepare('INSERT INTO finance_workbook_chunks VALUES(?,?,?,?)').run(s.id,ordinal,hash,encoded);
    }
    return info(s);
  }
  function bytes(s:Session){
    const rows=db.prepare('SELECT ordinal,sha256,bytes FROM finance_workbook_chunks WHERE session_id=? ORDER BY ordinal').all(s.id);
    if(rows.length!==chunks(s))return invalid('Workbook batches are incomplete',409);
    const buffer=Buffer.concat(rows.map((r,i)=>{
      const part=Buffer.from(String(r.bytes),'base64');
      if(i!==r.ordinal||sha(part)!==r.sha256)return invalid('Stored workbook batch checksum mismatch',409);
      return part;
    }));
    if(buffer.length!==s.file_size||sha(buffer)!==s.file_sha)return invalid('Workbook fingerprint mismatch',409);
    return buffer;
  }
  function cancel(s:Session){
    if(s.status==='confirmed')return invalid('Workbook import has already been confirmed',409);
    db.prepare('DELETE FROM finance_workbook_imports WHERE id=?').run(s.id);
    return {cancelled:true};
  }
  return {start,find,info,put,bytes,cancel};
}
