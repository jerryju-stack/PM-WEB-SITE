import {createMappingSchema} from './finance-bom-mappings.ts';
import {migrateFinanceHistory} from './finance-history.ts';
import {createWorkbookStage} from './finance-workbook-stage.ts';
import {verifyFinanceEvidence} from './finance-integrity.ts';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {indexMissingHistory} from './history-index.ts';
import {addSharedFinanceDrafts,createFinanceSchema} from './finance-schema.ts';
import {createMaterialSchema,createAssemblySchema} from './finance-bom-storage.ts';
export type Migration = { version: number; name: string; up: (db: DatabaseSync) => void };
export const migrations: Migration[] = [{
  version: 1, name: 'resource_versions',
  up(db) {
    db.exec('ALTER TABLE projects ADD COLUMN version INTEGER NOT NULL DEFAULT 0; ALTER TABLE articles ADD COLUMN version INTEGER NOT NULL DEFAULT 0;');
  },
}, {
  version: 2, name: 'audit_and_attachment_recovery',
  up(db) {
    db.exec(`
      CREATE TABLE audit_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL,
        request_id TEXT NOT NULL, operation TEXT NOT NULL, resource TEXT NOT NULL, resource_id TEXT NOT NULL,
        occurred_at TEXT NOT NULL, versions TEXT NOT NULL, changes TEXT NOT NULL
      );
      CREATE INDEX audit_resource ON audit_events(resource,resource_id,sequence);
      ALTER TABLE attachments ADD COLUMN sha256 TEXT;
      CREATE TABLE file_jobs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('upload','delete')),
        created_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT
      );
      CREATE TRIGGER attachment_cleanup AFTER DELETE ON attachments BEGIN
        INSERT INTO file_jobs(id,kind,created_at) VALUES(OLD.id,'delete',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(id) DO UPDATE SET kind='delete',last_error=NULL;
      END;
      CREATE INDEX attachments_task ON attachments(task_id);
    `);
  },
}, {
  version: 3, name: 'permanent_account_identity',
  up(db) {
    db.exec(`CREATE TABLE identities (
      uid TEXT PRIMARY KEY, login_name TEXT UNIQUE, original_login TEXT NOT NULL,
      created_at TEXT NOT NULL, retired_at TEXT
    );
    CREATE TRIGGER immutable_identity BEFORE UPDATE OF uid ON identities BEGIN SELECT RAISE(ABORT,'Identity is immutable'); END;
    ALTER TABLE audit_events ADD COLUMN actor_uid TEXT REFERENCES identities(uid);
    ALTER TABLE attachments ADD COLUMN uploaded_uid TEXT REFERENCES identities(uid);`);
    const rows=db.prepare('SELECT id,data FROM users').all();
    for(const row of rows) {
      const user=JSON.parse(String(row.data));
      if(user.id!==row.id)throw Error('Identity migration rejected inconsistent user key');
      const uid=randomUUID();
      db.prepare('INSERT INTO identities(uid,login_name,original_login,created_at) VALUES(?,?,?,?)').run(uid,String(row.id),String(row.id),new Date().toISOString());
      db.prepare('UPDATE users SET data=? WHERE id=?').run(JSON.stringify({...user,uid,status:user.status===undefined?'active':user.status,authEpoch:0}),String(row.id));
    }
    // No historical login-name -> identity guess: old actor/upload evidence stays
    // untouched and the new identity columns intentionally remain NULL.
  },
}, {
  version:4,name:'project_capability_groups',
  up(db) {
    db.exec(`CREATE TABLE permission_groups(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,capabilities TEXT NOT NULL);
      CREATE TABLE project_members(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_uid TEXT NOT NULL REFERENCES identities(uid),group_id TEXT NOT NULL REFERENCES permission_groups(id),PRIMARY KEY(project_id,user_uid));
      CREATE INDEX members_user ON project_members(user_uid);
      CREATE TABLE project_access(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,cards TEXT NOT NULL CHECK(cards IN ('public','members')),timing TEXT NOT NULL CHECK(timing IN ('authenticated','members')),lessons TEXT NOT NULL CHECK(lessons IN ('authenticated','members')));
      INSERT INTO project_access SELECT id,'public','authenticated','authenticated' FROM projects;
      CREATE TRIGGER project_default_access AFTER INSERT ON projects BEGIN INSERT INTO project_access VALUES(NEW.id,'public','authenticated','authenticated'); END;
      ALTER TABLE articles ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT;
      ALTER TABLE articles ADD COLUMN created_uid TEXT REFERENCES identities(uid);`);
    const read=['timingRead','lessonsRead','membersRead'];
    const editor=[...read,'projectEdit','timingEdit','attachmentUpload','attachmentDelete','lessonCreate','lessonEdit','lessonDelete'];
    for(const [id,name,caps] of [['manager','Manager',[...editor,'projectCreate','projectDelete','membersManage']],['editor','Editor',editor],['viewer','Viewer',read],['engineering','Engineering',[...read,'attachmentUpload','lessonCreate','lessonEdit']]] as [string,string,string[]][])db.prepare('INSERT INTO permission_groups VALUES(?,?,?)').run(id,name,JSON.stringify(caps));
  },
}, {
  version:5,name:'timing_plan_versions',
  up(db) {
    db.exec(`CREATE TABLE timing_versions (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('baseline','version','final')), sequence INTEGER,
      name TEXT NOT NULL, reason TEXT NOT NULL, saved_at TEXT NOT NULL,
      actor_uid TEXT NOT NULL REFERENCES identities(uid), actor_name TEXT NOT NULL,
      revision INTEGER NOT NULL, project_version INTEGER NOT NULL,
      request_key TEXT NOT NULL, request_data TEXT NOT NULL, snapshot TEXT NOT NULL,
      UNIQUE(project_id,request_key), UNIQUE(project_id,sequence),
      CHECK((kind='version' AND sequence IS NOT NULL AND sequence>0) OR (kind<>'version' AND sequence IS NULL))
    );
    CREATE INDEX timing_versions_project ON timing_versions(project_id,saved_at);
    CREATE TRIGGER timing_version_readonly BEFORE UPDATE ON timing_versions BEGIN
      SELECT RAISE(ABORT,'Timing versions are read-only');
    END;`);
  },
}, {
  version:6,name:'timing_import_receipts',
  up(db) {
    db.exec(`CREATE TABLE timing_imports (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      actor_uid TEXT NOT NULL REFERENCES identities(uid), revision INTEGER NOT NULL,
      project_version INTEGER NOT NULL, expires_at TEXT NOT NULL, payload TEXT NOT NULL, result TEXT
    ); CREATE INDEX timing_imports_expiry ON timing_imports(expires_at);`);
  },
}, {
  version:7,name:'shared_timing_draft_and_lease',
  up(db) {
    db.exec(`ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE timing_drafts (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL UNIQUE,
        source_version TEXT, source_revision INTEGER NOT NULL, source_label TEXT NOT NULL,
        base_revision INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL,
        actor_uid TEXT NOT NULL REFERENCES identities(uid), actor_name TEXT NOT NULL, saved_at TEXT NOT NULL
      );
      CREATE TABLE timing_edit_leases (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, token TEXT NOT NULL,
        actor_uid TEXT NOT NULL REFERENCES identities(uid), actor_name TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE timing_archives (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('unadopted','previous')), sequence INTEGER,
        name TEXT NOT NULL, reason TEXT NOT NULL, saved_at TEXT NOT NULL,
        actor_uid TEXT NOT NULL REFERENCES identities(uid), actor_name TEXT NOT NULL,
        revision INTEGER NOT NULL, project_version INTEGER NOT NULL, snapshot TEXT NOT NULL,
        source_version TEXT, source_revision INTEGER NOT NULL
      );
      CREATE TRIGGER timing_archive_readonly BEFORE UPDATE ON timing_archives BEGIN SELECT RAISE(ABORT,'Timing archives are read-only'); END;
      CREATE TABLE timing_adoptions (
        draft_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        actor_uid TEXT NOT NULL REFERENCES identities(uid), lease_token TEXT NOT NULL,
        result TEXT NOT NULL, version_id TEXT REFERENCES timing_versions(id) ON DELETE CASCADE,
        source_version TEXT, source_revision INTEGER NOT NULL
      );
      ALTER TABLE timing_imports ADD COLUMN draft_id TEXT;
      ALTER TABLE timing_imports ADD COLUMN lease_token TEXT;`);
  },
}, {
  version:8,name:'timing_version_deletion_records',
  up(db){
    db.exec(`CREATE TABLE timing_version_deletions (
      version_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      deleted_at TEXT NOT NULL, actor_uid TEXT NOT NULL REFERENCES identities(uid)
    ); CREATE INDEX timing_version_deletions_project ON timing_version_deletions(project_id);`);
  },
}, {
  version:9,name:'history_metadata_and_content_index',
  up(db){
    db.exec(`CREATE INDEX timing_versions_page ON timing_versions(project_id,saved_at DESC,id DESC);
      CREATE INDEX timing_archives_page ON timing_archives(project_id,saved_at DESC,id DESC);
      CREATE TABLE timing_history_index(source TEXT NOT NULL CHECK(source IN ('version','archive')),id TEXT NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,digest TEXT NOT NULL,PRIMARY KEY(source,id));
      CREATE INDEX timing_history_digest ON timing_history_index(project_id,digest);
      CREATE TRIGGER timing_version_index_cleanup AFTER DELETE ON timing_versions BEGIN DELETE FROM timing_history_index WHERE source='version' AND id=OLD.id; END;
      CREATE TRIGGER timing_archive_index_cleanup AFTER DELETE ON timing_archives BEGIN DELETE FROM timing_history_index WHERE source='archive' AND id=OLD.id; END;`);
    indexMissingHistory(db);
  },
}, {
  version:10,name:'resource_card_projections',
  up(db){
    // Separate rows avoid fetching/decoding large body JSON for lists. Triggers cover all writers,
    // including derived Timing progress, legacy seed, attachment recovery and offline tools.
    for(const table of ['projects','articles']){
      const projection=table+'_cards';
      db.exec(`CREATE TABLE ${projection}(id TEXT PRIMARY KEY REFERENCES ${table}(id) ON DELETE CASCADE,summary TEXT NOT NULL,search_text TEXT NOT NULL,category TEXT NOT NULL,status TEXT NOT NULL);`);
      const fields=['title','description','category','date','startDate','owner','status','progress'];
      const summary=`json_object('id',NEW.id,${fields.map(k=>`'${k}',json_extract(NEW.data,'$.${k}')`).join(',')})`;
      const write=`INSERT INTO ${projection}(id,summary,search_text,category,status) VALUES(NEW.id,${summary},COALESCE(json_extract(NEW.data,'$.title'),'')||' '||COALESCE(json_extract(NEW.data,'$.description'),'')||' '||COALESCE(json_extract(NEW.data,'$.category'),''),COALESCE(json_extract(NEW.data,'$.category'),''),COALESCE(json_extract(NEW.data,'$.status'),'')) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,search_text=excluded.search_text,category=excluded.category,status=excluded.status;`;
      db.exec(`CREATE TRIGGER ${projection}_insert AFTER INSERT ON ${table} BEGIN ${write} END;
        CREATE TRIGGER ${projection}_update AFTER UPDATE OF data ON ${table} BEGIN ${write} END;`);
      // Backfill without updating resources or their versions/audit history.
      db.exec(`INSERT INTO ${projection} SELECT id,json_object('id',id,${fields.map(k=>`'${k}',json_extract(data,'$.${k}')`).join(',')}),COALESCE(json_extract(data,'$.title'),'')||' '||COALESCE(json_extract(data,'$.description'),'')||' '||COALESCE(json_extract(data,'$.category'),''),COALESCE(json_extract(data,'$.category'),''),COALESCE(json_extract(data,'$.status'),'') FROM ${table};
        CREATE INDEX ${projection}_category ON ${projection}(category,id);CREATE INDEX ${projection}_status ON ${projection}(status,id);`);
    }
  },
}, {
  version:11,name:'project_finance_contract',
  up:createFinanceSchema,
},{
  version:12,name:'one_shared_finance_draft',
  up:addSharedFinanceDrafts,
},{
  version:13,name:'discard_and_replace_shared_finance_draft',
  up(db){
    db.exec(`
      ALTER TABLE finance_versions ADD COLUMN discarded_at TEXT
        CHECK(discarded_at IS NULL OR (status='draft' AND draft_access='history'));
      DROP TRIGGER finance_draft_access_update;
      CREATE TRIGGER finance_draft_access_update BEFORE UPDATE OF draft_access ON finance_versions
        WHEN OLD.draft_access<>NEW.draft_access AND OLD.draft_access<>'legacy_review'
        AND NOT (OLD.draft_access='shared' AND NEW.draft_access='history' AND OLD.discarded_at IS NULL AND NEW.discarded_at IS NOT NULL)
        BEGIN SELECT RAISE(ABORT,'Finance draft access is immutable'); END;
      CREATE TRIGGER finance_draft_discard_guard BEFORE UPDATE OF discarded_at ON finance_versions
        WHEN OLD.discarded_at IS NOT NEW.discarded_at AND NOT
        (OLD.status='draft' AND OLD.draft_access='shared' AND NEW.draft_access='history' AND OLD.discarded_at IS NULL)
        BEGIN SELECT RAISE(ABORT,'Only a current shared finance draft can be discarded'); END;
    `);
  },
},{version:14,name:'case_material_purchase_selections',up:createMaterialSchema},
{version:15,name:'case_assembly_revisions_and_positions',up:createAssemblySchema},
{version:16,name:'case_external_bom_query_v1',up:createMappingSchema},
{version:17,name:'compact_finance_history',up(db){migrateFinanceHistory(db);verifyFinanceEvidence(db);}},
{version:18,name:'finance_workbook_staging',up:createWorkbookStage}];
/** Each migration and its marker commit together. Failed migrations can be retried on next open. */
export function applyMigrations(db: DatabaseSync, steps: Migration[] = migrations) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[];
  if (applied.some(row => !steps.some(step => step.version === row.version))) throw Error('数据库版本高于此应用支持的版本，请使用匹配的代码');
  for (const step of steps) {
    if (applied.some(row => row.version === step.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Recheck under the write lock, including when another startup completed this migration.
      if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(step.version)) {
        step.up(db);
        db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(step.version, step.name, new Date().toISOString());
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}
