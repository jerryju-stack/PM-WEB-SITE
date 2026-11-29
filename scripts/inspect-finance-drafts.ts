import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';

const [file,...extra]=process.argv.slice(2);
if(!file||extra.length)throw Error('Usage: node --experimental-strip-types scripts/inspect-finance-drafts.ts <isolated SQLite copy>');
const db=new DatabaseSync(resolve(file),{readOnly:true});
try{
  db.exec('BEGIN');
  const schema=Number(db.prepare('SELECT coalesce(max(version),0) AS version FROM schema_migrations').get()?.version);
  if(schema<11)throw Error('The supplied copy has no Project Finance schema.');
  const projects=db.prepare(`SELECT p.id AS projectId,s.current_version_id AS currentVersionId,
    s.approved_baseline_id AS approvedBaselineId,coalesce(s.revision,0) AS stateRevision
    FROM projects p LEFT JOIN finance_project_state s ON s.project_id=p.id ORDER BY p.id`).all();
  const drafts=db.prepare(`SELECT v.id,v.name,v.parent_id AS parentId,v.revision,
    ${schema>=12?'v.draft_access':'NULL'} AS draftAccess,
    (SELECT count(*) FROM finance_changes c WHERE c.project_id=v.project_id AND c.version_id=v.id) AS changeCount,
    (SELECT max(sequence) FROM audit_events a WHERE a.resource='finance' AND a.resource_id=v.id) AS lastAuditSequence
    FROM finance_versions v WHERE v.project_id=? AND v.status='draft' ${schema>=13?'AND v.discarded_at IS NULL':''} ORDER BY v.created_at,v.id`);
  const counts={zero:0,one:0,multiple:0};
  const inventory=projects.map(project=>{
    const candidates=drafts.all(project.projectId!);
    counts[candidates.length===0?'zero':candidates.length===1?'one':'multiple']++;
    return {...project,drafts:candidates,
      needsSelection:schema<12?candidates.length>1:candidates.some(row=>row.draftAccess==='legacy_review')};
  });
  console.log(JSON.stringify({schema,counts,projects:inventory},null,2));
  db.exec('COMMIT');
}finally{db.close();}
