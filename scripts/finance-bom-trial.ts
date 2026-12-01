/** Rehearsal only. SQLite backup always writes into a new local temporary directory. */
import {DatabaseSync,backup} from 'node:sqlite';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {openStore} from '../lib/database.ts';
import {financeService} from '../lib/finance.ts';
import {verifyFinanceEvidence} from '../lib/finance-integrity.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';

const [file,id,decisions]=process.argv.slice(2);
if(!file||!id)throw Error('Usage: node scripts/finance-bom-trial.ts BACKUP.sqlite CASE_ID [review.json]');
const root=resolve('.deploy/bom-materials-trials');
mkdirSync(root,{recursive:true});
const directory=mkdtempSync(join(root,'trial-')),source=new DatabaseSync(file,{readOnly:true});
try{await backup(source,join(directory,'project-station.sqlite'));}finally{source.close();}
const store=openStore(directory);
try{
  verifyFinanceEvidence(store.db);
  const finance=financeService(store),actor=store.get('users','admin'),project=String(store.db.prepare('SELECT project_id FROM finance_versions WHERE id=?').get(id)?.project_id);
  const saved=finance.get(actor,project,id),s=saved.snapshot;
  if(saved.status!=='draft'||saved.draftAccess!=='shared'){
    console.log(JSON.stringify({directory,mode:'read-only Case',revision:saved.revision}));
  }else if(s.materialBom){
    console.log(JSON.stringify({directory,mode:'already migrated',fingerprint:s.materialBom.fingerprint,revision:saved.revision}));
  }else{
    const inventory=inventoryBom(s,decisions?JSON.parse(readFileSync(decisions,'utf8').replace(/^\uFEFF/,'')):undefined);
    const context={actorId:actor.uid,actorUid:actor.uid,actorName:actor.name,requestId:'bom-local-trial'};
    const body={requestKey:'migration-'+inventory.fingerprint,reason:'Reviewed local BOM migration',revision:saved.revision,
      effectivePeriod:{from:s.periods.find(p=>p.metadata.ordinal===0)!.key,to:[...s.periods].sort((a,b)=>Number(b.metadata.ordinal)-Number(a.metadata.ordinal))[0].key},
      changeSet:[{collection:'bomMigrate',review:inventory.review}]};
    if(inventory.unresolved||inventory.kind==='archive'||inventory.kind==='summary'&&inventory.aggregates.length)console.log(JSON.stringify({directory,mode:'legacy',kind:inventory.kind,unresolved:inventory.unresolved}));
    else{
      const preview=finance.preview(actor,project,id,body,true),write={...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion};
      const result=finance.save(actor,project,id,write,context),retry=finance.save(actor,project,id,write,context);
      verifyFinanceEvidence(store.db);
      console.log(JSON.stringify({directory,revision:result.revision,sameReceipt:result.changeSetId===retry.changeSetId,
        before:preview.bom?.before.metrics,after:preview.bom?.after.metrics,integrity:store.db.prepare('PRAGMA integrity_check').get()},null,2));
    }
  }
}finally{store.db.close();}
