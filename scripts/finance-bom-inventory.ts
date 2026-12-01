/** Read an existing consistent SQLite backup without opening the application store or running migrations. */
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readFinanceSnapshot} from '../lib/finance.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';

const [path,id,decisionFile]=process.argv.slice(2);
if(!path)throw Error('Usage: node scripts/finance-bom-inventory.ts BACKUP.sqlite [CASE_ID [review.json]]');
const db=new DatabaseSync(path,{readOnly:true});
try{
  db.exec('PRAGMA query_only=ON; BEGIN');
  const schema=db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version;
  const versions=Number(schema)>=11?db.prepare('SELECT project_id,id,status,revision FROM finance_versions ORDER BY project_id,id').all():[];
  if(!id)console.log(JSON.stringify({schema,versions},null,2));
  else{
    const version=versions.find(v=>v.id===id);
    if(!version)throw Error('Case not found in this backup');
    const snapshot=readFinanceSnapshot(db,String(version.project_id),id);
    console.log(JSON.stringify({schema,version,...inventoryBom(snapshot,decisionFile?JSON.parse(readFileSync(decisionFile,'utf8')):undefined)},null,2));
  }
}finally{db.close();}

