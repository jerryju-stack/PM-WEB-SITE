import type {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';
import {deflateSync,inflateSync} from 'node:zlib';
import {financeDigest} from './finance-canonical.ts';

type Patch = null | ['value',any] | ['fields',string[],[string,Patch][]] |
  ['rows',string[],any[],string[]|null];
type Payload = {before:any;after:any};
type Previous = {id:string;after:any};
type Row = {id:string;operation:string;revision_before:number|null;revision_after:number;actor_uid:string;reason:string;
  occurred_at:string;before_sha256:string|null;after_sha256:string;payload_json:string};
const record=(v:any)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function byStableKey(rows:any[]):Map<string,any>|undefined {
  const map=new Map<string,any>();
  for(const row of rows){
    if(typeof row?.key!=='string'||map.has(row.key))return;
    map.set(row.key,row);
  }
  return map;
}
function difference(before:any,after:any):Patch {
  if(before===after)return null;
  if(Array.isArray(before)&&Array.isArray(after)){
    const left=byStableKey(before),right=byStableKey(after);
    if(left&&right){
      const removed=[...left.keys()].filter(key=>!right.has(key));
      const changed=after.filter(row=>!isDeepStrictEqual(left.get(row.key),row));
      const natural=before.filter(row=>right.has(row.key)).map(row=>row.key)
        .concat(changed.filter(row=>!left.has(row.key)).map(row=>row.key));
      const order=natural.every((key,i)=>key===after[i].key)?null:[...right.keys()];
      return removed.length||changed.length||order?['rows',removed,changed,order]:null;
    }
    return isDeepStrictEqual(before,after)?null:['value',after];
  }
  if(record(before)&&record(after)){
    const removed=Object.keys(before).filter(key=>!Object.hasOwn(after,key));
    const updates:[string,Patch][]=[];
    for(const [key,value] of Object.entries(after)){
      const patch=Object.hasOwn(before,key)?difference(before[key],value):['value',value] as Patch;
      if(patch)updates.push([key,patch]);
    }
    return removed.length||updates.length?['fields',removed,updates]:null;
  }
  return ['value',after];
}
// Copy only changed containers. A returned before image may share rows with the
// after image or with another history entry. Neither is subsequently mutated.
function apply(base:any,patch:Patch):any {
  if(patch===null)return base;
  switch(patch[0]){
    case 'value':return patch[1];
    case 'fields':{
      if(!record(base))throw Error('Finance history object expected');
      const result={...base};
      for(const key of patch[1])delete result[key];
      for(const [key,child] of patch[2])Object.defineProperty(result,key,{value:apply(base[key],child),enumerable:true,configurable:true,writable:true});
      return result;
    }
    case 'rows':{
      const rows=Array.isArray(base)&&byStableKey(base);
      if(!rows)throw Error('Finance history stable keys expected');
      for(const key of patch[1])rows.delete(key);
      for(const row of patch[2])rows.set(row.key,row);
      return patch[3]?patch[3].map(key=>rows.get(key)):[...rows.values()];
    }
    default:throw Error('Unknown finance history patch');
  }
}

// FH1C stores a full after image and the reverse change needed for its before
// image. FH1D binds a forward change to the previous immutable operation ID.
// SQLite and legacy backup manifests both store this field as text.
function pack(prefix:string,data:unknown){
  return prefix+deflateSync(Buffer.from(JSON.stringify(data))).toString('base64');
}
function encode(payload:Payload,checkpoint:boolean,previous?:Previous){
  if(checkpoint)return pack('FH1C',[payload.after,difference(payload.after,payload.before)]);
  if(!previous)throw Error('Finance history base missing');
  return pack('FH1D',[previous.id,difference(previous.after,payload.before),difference(payload.before,payload.after)]);
}
function decode(text:string,previous?:Previous):Payload {
  if(text.startsWith('{'))return JSON.parse(text);
  const prefix=text.slice(0,4);
  if(prefix!=='FH1C'&&prefix!=='FH1D')throw Error('Unknown finance history encoding');
  const data=JSON.parse(inflateSync(Buffer.from(text.slice(4),'base64')).toString('utf8'));
  if(prefix==='FH1C')return {before:apply(data[0],data[1]),after:data[0]};
  if(!previous||previous.id!==data[0])throw Error('Finance history base mismatch');
  const before=apply(previous.after,data[1]);
  return {before,after:apply(before,data[2])};
}
function checkpoint(operation:string,revision:number,priorRevision:number|null) {
  return operation==='create'||operation==='freeze'||operation==='cqa_import'||
    (revision!==priorRevision&&revision%32===0);
}
function verify(row:Row,payload:Payload){
  if(financeDigest(payload.after)!==row.after_sha256||
    (payload.before===null?null:financeDigest(payload.before))!==row.before_sha256)throw Error('Finance change hash mismatch: '+row.id);
}
export function* financeHistory(db:DatabaseSync,project:string,version:string,start=0,end=Number.MAX_SAFE_INTEGER){
  // Sorting row IDs avoids a temporary sort containing every legacy snapshot.
  const keys=db.prepare('SELECT rowid FROM finance_changes WHERE project_id=? AND version_id=? AND rowid BETWEEN ? AND ? ORDER BY rowid');
  const read=db.prepare('SELECT * FROM finance_changes WHERE rowid=?');
  let previous:Previous|undefined;
  for(const key of keys.iterate(project,version,start,end)){
    const row=read.get(key.rowid) as Row;
    const payload=decode(row.payload_json,previous);
    previous={id:row.id,after:payload.after};
    yield {row,payload};
  }
}
export function financeHistoryEntry(db:DatabaseSync,project:string,id:string):Payload {
  const target=db.prepare('SELECT *,rowid FROM finance_changes WHERE project_id=? AND id=?').get(project,id);
  if(!target)throw Error('Finance history entry missing');
  const text=String(target.payload_json);
  if(!text.startsWith('FH1D')){
    const payload=decode(text);
    verify(target as Row,payload);
    return payload;
  }
  const version=String(target.version_id),end=Number(target.rowid);
  const start=db.prepare("SELECT rowid FROM finance_changes WHERE project_id=? AND version_id=? AND rowid<=? AND substr(payload_json,1,4)='FH1C' ORDER BY rowid DESC LIMIT 1").get(project,version,end);
  for(const entry of financeHistory(db,project,version,Number(start?.rowid??0),end)){
    if(entry.row.id===id){verify(entry.row,entry.payload);return entry.payload;}
  }
  throw Error('Finance history entry missing');
}
export function encodeFinanceChange(db:DatabaseSync,project:string,version:string,op:string,beforeHash:string|null,
  before:any,after:any,revision:number,priorRevision:number|null) {
  const payload={before,after};
  if(checkpoint(op,revision,priorRevision))return encode(payload,true);
  const last=db.prepare('SELECT id,after_sha256 FROM finance_changes WHERE project_id=? AND version_id=? ORDER BY rowid DESC LIMIT 1').get(project,version);
  if(!last)throw Error('Finance history base missing');
  const id=String(last.id);
  const priorAfter=last.after_sha256===beforeHash?before:financeHistoryEntry(db,project,id).after;
  return encode(payload,false,{id,after:priorAfter});
}

// applyMigrations owns a single IMMEDIATE transaction, including the trigger
// change and the migration marker. IDs are read first to avoid stepping an
// active cursor over the same index while updating large overflow pages.
export function migrateFinanceHistory(db:DatabaseSync) {
  const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE name='finance_changes_update_immutable'").get();
  if(!trigger)throw Error('Finance history immutability trigger missing');
  db.exec('DROP TRIGGER finance_changes_update_immutable');
  const entries=db.prepare('SELECT rowid FROM finance_changes WHERE project_id=? AND version_id=? ORDER BY rowid');
  const get=db.prepare('SELECT * FROM finance_changes WHERE rowid=?');
  const put=db.prepare('UPDATE finance_changes SET payload_json=? WHERE rowid=?');
  for(const version of db.prepare('SELECT project_id,id FROM finance_versions').all()){
    let previous:Previous|undefined;
    for(const key of entries.all(version.project_id,version.id)){
      const row=get.get(key.rowid)!;
      const original=decode(String(row.payload_json),previous);
      const encoded=encode(original,checkpoint(String(row.operation),Number(row.revision_after),row.revision_before===null?null:Number(row.revision_before)),previous);
      const restored=decode(encoded,previous);
      verify(row as Row,restored);
      put.run(encoded,key.rowid);
      previous={id:String(row.id),after:restored.after};
    }
  }
  db.exec(String(trigger.sql));
  db.exec("CREATE INDEX finance_history_checkpoints ON finance_changes(project_id,version_id) WHERE substr(payload_json,1,4)='FH1C'");
}
