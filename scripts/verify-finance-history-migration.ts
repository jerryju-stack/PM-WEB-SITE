import assert from 'node:assert/strict';
import {existsSync,mkdirSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {performance} from 'node:perf_hooks';
import {financeDigest,readFinanceSnapshot} from '../lib/finance.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {financeHistory} from '../lib/finance-history.ts';
import {migrations,applyMigrations} from '../lib/migrations.ts';
import {backupSnapshot,restoreSnapshot,verifySnapshot} from '../lib/snapshots.ts';

const [source,output]=process.argv.slice(2);
if(!source||!output||existsSync(output))throw Error('Usage: verify-finance-history-migration.ts OLD_BACKUP NEW_EMPTY_DIRECTORY (must not exist)');
const root=resolve(output),target=join(root,'working'),dbName='project-station.sqlite';
mkdirSync(root);
const old=verifySnapshot(resolve(source));
assert.equal(old.database.migrations.at(-1)?.version,16);
restoreSnapshot(resolve(source),target);
const size=(path:string)=>existsSync(path)?statSync(path).size:0;
const file=join(target,dbName),db=new DatabaseSync(file);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
const sample=db.prepare("SELECT version_id FROM finance_changes WHERE operation='save' GROUP BY version_id HAVING COUNT(*)=127").get();
assert.ok(sample,'A genuine 127-save sample is required');
const metrics=()=>{
  const body=db.prepare(`SELECT count(*) operations,sum(length(CAST(payload_json AS BLOB))) bytes,
    sum(CASE WHEN substr(payload_json,1,4)='FH1C' THEN length(CAST(payload_json AS BLOB)) ELSE 0 END) checkpointBytes
    FROM finance_changes WHERE version_id=?`).get(sample.version_id)!;
  const pages=db.prepare(`SELECT name,sum(pgsize) bytes FROM dbstat WHERE name='finance_changes' OR name IN
    (SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='finance_changes') GROUP BY name ORDER BY name`).all();
  return {body,pages,main:size(file),wal:size(file+'-wal'),shm:size(file+'-shm')};
};
function inventory(){
  const versions:{id:string;revision:number;status:string;rows:number;history:string;version:string;snapshot:string;calculation:string}[]=[];
  let beforeAfterPairs=0;
  for(const v of db.prepare('SELECT * FROM finance_versions ORDER BY id').all()){
    const project=String(v.project_id),id=String(v.id);
    const snapshot=readFinanceSnapshot(db,project,id),calculation=calculateFinance(snapshot);
    const operations:Record<string,unknown>[]=[];
    for(const {row,payload} of financeHistory(db,project,id)){
      const before=payload.before===null?null:financeDigest(payload.before),after=financeDigest(payload.after);
      assert.equal(before,row.before_sha256,row.id);assert.equal(after,row.after_sha256,row.id);
      const {payload_json,...metadata}=row;operations.push(metadata);beforeAfterPairs++;
    }
    versions.push({id,revision:Number(v.revision),status:String(v.status),rows:operations.length,history:financeDigest(operations),
      version:financeDigest(v),snapshot:financeDigest(snapshot),calculation:financeDigest(calculation)});
  }
  const records=(sql:string)=>db.prepare(sql).all();
  return {versions,beforeAfterPairs,state:financeDigest(records('SELECT * FROM finance_project_state ORDER BY project_id')),
    receipts:financeDigest(records('SELECT * FROM finance_receipts ORDER BY project_id,actor_uid,request_key')),
    receiptCount:records('SELECT count(*) n FROM finance_receipts')[0].n};
}
const timed=<T>(run:()=>T)=>{const start=performance.now();const value=run();return {value,ms:Math.round(performance.now()-start)};};
const baseline=metrics(),before=timed(inventory);
const elapsed=timed(()=>applyMigrations(db)).ms;
const converted=metrics(),after=timed(inventory);
assert.deepEqual(after.value,before.value);
assert.ok(Number(converted.body.bytes)<=Number(baseline.body.bytes)*0.1,'History including checkpoints exceeds capacity target');
db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
const compact=metrics();db.close();
const backup=join(root,'new-backup'),restored=join(root,'new-restored');
const current=backupSnapshot(target,backup,'isolated-history-migration-rehearsal');
const attachmentFiles=(files:typeof old.files)=>files.filter(f=>f.path!==dbName);
assert.deepEqual(attachmentFiles(current.files),attachmentFiles(old.files));
assert.deepEqual(current.database.migrations.slice(0,old.database.migrations.length),old.database.migrations);
for(const [table,evidence] of Object.entries(old.database.tables)){
  if(!['finance_changes','schema_migrations'].includes(table))assert.deepEqual(current.database.tables[table],evidence,table);
}
restoreSnapshot(backup,restored);
assert.deepEqual(verifySnapshot(backup).database,current.database);
const reopened=new DatabaseSync(join(restored,dbName),{readOnly:true});
try{
  assert.equal(reopened.prepare('SELECT MAX(version) v FROM schema_migrations').get()?.v,migrations.at(-1)?.version);
  for(const v of before.value.versions){
    const row=reopened.prepare('SELECT project_id FROM finance_versions WHERE id=?').get(v.id)!;
    const snapshot=readFinanceSnapshot(reopened,String(row.project_id),v.id);
    assert.equal(financeDigest(snapshot),v.snapshot);assert.equal(financeDigest(calculateFinance(snapshot)),v.calculation);
  }
}finally{reopened.close();}
const backupBytes=(dir:string,m:typeof old)=>m.files.reduce((sum,f)=>sum+f.size,0)+size(join(dir,'manifest.json'))+size(join(dir,'COMPLETE'));
const report={sample:sample.version_id,baseline,converted,compact,migrationMs:elapsed,
  inventoryBeforeMs:before.ms,inventoryAfterMs:after.ms,verified:after.value,
  backupBefore:backupBytes(source,old),backupAfter:backupBytes(backup,current),attachmentCount:attachmentFiles(current.files).length};
writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({report:join(root,'report.json'),beforeBytes:baseline.body.bytes,afterBytes:compact.body.bytes,
  cases:after.value.versions.length,operations:after.value.beforeAfterPairs,migrationMs:elapsed}));
