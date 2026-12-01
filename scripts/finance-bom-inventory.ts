/** Read an existing consistent SQLite backup without opening the application store or running migrations. */
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {sourceBomComponents} from '../lib/finance-bom-components.ts';
import {readFinanceSnapshot} from '../lib/finance.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';

const [path,id,decisionFile]=process.argv.slice(2);
if(!path)throw Error('Usage: node scripts/finance-bom-inventory.ts BACKUP.sqlite [CASE_ID [review.json]]');
const db=new DatabaseSync(path,{readOnly:true});
try{
  db.exec('PRAGMA query_only=ON; BEGIN');
  const schema=db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version;
  const versions=Number(schema)>=11?db.prepare('SELECT project_id,id,parent_id,status,revision FROM finance_versions ORDER BY project_id,id').all():[];
  if(!id)console.log(JSON.stringify({schema,versions},null,2));
  else{
    const version=versions.find(v=>v.id===id);
    if(!version)throw Error('Case not found in this backup');
    const snapshot=readFinanceSnapshot(db,String(version.project_id),id);
    const parent=versions.find(v=>v.id===version.parent_id&&v.project_id===version.project_id&&v.status==='frozen');
    const inventory=inventoryBom(snapshot,decisionFile?JSON.parse(readFileSync(decisionFile,'utf8').replace(/^\uFEFF/,'')):undefined,
      parent?readFinanceSnapshot(db,String(parent.project_id),String(parent.id)):undefined);
    const archive=sourceBomComponents({db,directory:dirname(path)},String(version.project_id),snapshot,
      snapshot.periods.find(p=>p.metadata.ordinal===1)?.key);
    const attachmentRows=archive.map(row=>{
      const matches=inventory.rows.filter(r=>r.product===row.product&&r.market===row.market&&r.evidence.some(({source})=>{
        if(source.sheet===row.sheet&&source.cell?.match(/\d+$/)?.[0]===String(row.row))return true;
        // Native transcriptions retained the workbook address in the evidence reference.
        const ref=source.externalKey,prefix=row.sheet+'!';
        return ref.startsWith(prefix)&&/^[A-Z]+(\d+)(?:[,:\s]|$)/.exec(ref.slice(prefix.length))?.[1]===String(row.row);
      }));
      return {...row,origin:'verified attachment',matchedInputs:matches.map(r=>r.key),material:null,selection:null,
        materialReason:'Confirm catalog, specification and base unit',quoteReason:'Verify supplier quote and period'};
    });
    console.log(JSON.stringify({schema,version,...inventory,attachmentRows},null,2));
  }
}finally{db.close();}
