import type {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';
import {financeDigest,readFinanceSnapshot} from './finance.ts';

/** Read-only backup/restore verification. Never repairs evidence or changes historical rows. */
export function verifyFinanceEvidence(db:DatabaseSync) {
  const changeIds=db.prepare('SELECT rowid FROM finance_changes WHERE project_id=? AND version_id=? ORDER BY rowid');
  const readChange=db.prepare('SELECT operation,revision_before,revision_after,before_sha256,after_sha256,payload_json FROM finance_changes WHERE rowid=?');
  for(const v of db.prepare('SELECT project_id,id,revision,status FROM finance_versions').iterate()) {
    let previous:{value:any;digest:string}|undefined,revision:number|null=null;
    for(const row of changeIds.iterate(v.project_id ?? null,v.id ?? null)) {
      const c=readChange.get(row.rowid ?? null)!;
      const payload=JSON.parse(String(c.payload_json));
      const verifiedBefore=previous&&isDeepStrictEqual(payload.before,previous.value)?previous.digest:undefined;
      const afterDigest=financeDigest(payload.after);
      const beforeDigest=verifiedBefore??(payload.before?financeDigest(payload.before):null);
      if(c.after_sha256!==afterDigest||c.before_sha256!==beforeDigest)throw Error('Finance change hash mismatch');
      if(c.revision_before!==revision||(!previous&&c.operation!=='create'))throw Error('Finance change history mismatch');
      if(previous&&verifiedBefore===undefined&&(!payload.before||(
        !isDeepStrictEqual(payload.before.snapshot,previous.value.snapshot)&&
        financeDigest(payload.before.snapshot)!==financeDigest(previous.value.snapshot)
      )))throw Error('Finance change history mismatch');
      previous={value:payload.after,digest:afterDigest};
      revision=Number(c.revision_after);
    }
    if(!previous)throw Error('Finance version missing change evidence');
    if(revision!==v.revision||previous.value.status!==v.status||
      financeDigest(previous.value.snapshot)!==financeDigest(readFinanceSnapshot(db,String(v.project_id),String(v.id))))throw Error('Finance current snapshot mismatch');
  }
  if(db.prepare("SELECT 1 FROM finance_project_state s JOIN finance_versions v ON s.project_id=v.project_id AND s.approved_baseline_id=v.id WHERE v.status<>'frozen'").get())throw Error('Finance baseline is not frozen');
  if(db.prepare('PRAGMA table_info(finance_versions)').all().some(column=>column.name==='draft_access')){
    const invalid=db.prepare(`SELECT project_id FROM finance_versions GROUP BY project_id HAVING
      sum(status='draft' AND draft_access='shared')>1
      OR sum(draft_access='legacy_review')>0 AND (
        sum(draft_access='legacy_review')<2 OR sum(status='draft' AND draft_access='shared')>0)
      OR sum(status='frozen' AND draft_access<>'shared')>0`).get();
    if(invalid)throw Error('Finance shared draft state is inconsistent');
  }
  const receiptChange=db.prepare('SELECT version_id,after_sha256,revision_after FROM finance_changes WHERE id=? AND project_id=? AND actor_uid=?');
  for(const r of db.prepare('SELECT project_id,actor_uid,result_json FROM finance_receipts').iterate()) {
    const result=JSON.parse(String(r.result_json)),c=receiptChange.get(result.changeSetId,r.project_id,r.actor_uid);
    if(!c||c.version_id!==result.id||c.after_sha256!==result.snapshotSha256||c.revision_after!==result.revision)throw Error('Finance receipt evidence mismatch');
  }
}
