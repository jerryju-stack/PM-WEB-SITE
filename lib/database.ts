import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { template, schedule, projectProgress, projectStatus, retainSourceReferences } from './schedule.ts';
import { applyMigrations } from './migrations.ts';
import type { Task, TimingData } from './schedule.ts';
import { audit } from './audit.ts';
import type { WriteContext } from './audit.ts';
export const passwordHash = (value: string, salt: string) => scryptSync(value, salt, 64).toString('hex');
export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'project-station.sqlite'));
  db.function('card_matches',{deterministic:true},(text,query)=>String(text??'').toLowerCase().includes(String(query??'').toLowerCase())?1:0);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id);
    CREATE TABLE IF NOT EXISTS dependencies (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, predecessor_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, PRIMARY KEY(task_id, predecessor_id));
    CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, name TEXT NOT NULL, size INTEGER NOT NULL, uploaded_by TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
  try { applyMigrations(db); } catch (error) { db.close(); throw error; }
  function transaction<T>(operation: () => T): T { db.exec('BEGIN IMMEDIATE'); try { const value = operation(); db.exec('COMMIT'); return value; } catch(e) { db.exec('ROLLBACK'); throw e; } }
  const statements=new Map<string,ReturnType<typeof db.prepare>>();
  const prepared=(sql:string)=>{let statement=statements.get(sql);if(!statement){statement=db.prepare(sql);statements.set(sql,statement);}return statement;};
  const tables = new Set(['settings','users','projects','articles']);
  const checked = (table: string) => { if (!tables.has(table)) throw Error('无效数据表'); return table; };
  const columns = (table: string) => table === 'projects' ? 'data,version,revision' : table === 'articles' ? 'data,version,project_id,created_uid' : 'data';
  const decode = (table: string, row: any): any => ({ ...JSON.parse(row.data), ...(['projects','articles'].includes(table) ? { version: Number(row.version) } : {}), ...(table === 'projects' ? { taskRevision: Number(row.revision) } : {}),...(table==='articles'?{projectId:row.project_id??null,createdUid:row.created_uid??null}:{}) });
  const all = (table: string): any[] => prepared(`SELECT ${columns(table)} FROM ${checked(table)} ORDER BY rowid`).all().map((row: any) => decode(table,row));
  const get = (table: string, id: string): any => { const row = prepared(`SELECT ${columns(table)} FROM ${checked(table)} WHERE id=?`).get(id) as any; return row ? decode(table,row) : null; };
  // Internal fixture/initialization and derived-field writer; HTTP resources use resourceWriter.
  const put = (table: string, item: any) => {
    if(table==='users') {
      const identity=prepared('SELECT uid FROM identities WHERE login_name=? AND retired_at IS NULL').get(item.id);
      if(identity) {
        if(item.uid&&item.uid!==identity.uid)throw Error('Account identity mismatch');
        item={...item,uid:identity.uid};
      } else {
        const uid=randomUUID();
        prepared('INSERT INTO identities(uid,login_name,original_login,created_at) VALUES(?,?,?,?)').run(uid,item.id,item.id,new Date().toISOString());
        item={...item,uid};
      }
      item={status:'active',authEpoch:0,...item};
    }
    const { version, taskRevision, ...data } = item;
    return prepared(`INSERT INTO ${checked(table)} (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(item.id, JSON.stringify(['projects','articles'].includes(table) ? data : item));
  };
  const remove = (table: string, id: string) => {
    if(table==='users')prepared('UPDATE identities SET login_name=NULL,retired_at=? WHERE login_name=?').run(new Date().toISOString(),id);
    return prepared(`DELETE FROM ${checked(table)} WHERE id=?`).run(id);
  };
  const tasks = (projectId: string): Task[] => prepared('SELECT data FROM tasks WHERE project_id=? AND archived=0 ORDER BY rowid').all(projectId).map((row: any) => JSON.parse(row.data));
  const revision = (id: string): number => Number((prepared('SELECT revision FROM projects WHERE id=?').get(id) as any)?.revision || 0);
  const timingData = (id:string): TimingData|undefined => {
    const row=prepared('SELECT value FROM meta WHERE key=?').get('timing-plan:'+id);
    return row?JSON.parse(String(row.value)):undefined;
  };
  function saveTasks(projectId: string, values: Task[], expected?: number, context?: WriteContext, committed?:()=>void, preserveRemoved=false, timing:TimingData|null|undefined=timingData(projectId)) {
    return transaction(() => {
      if (!get('projects',projectId)) throw Object.assign(Error('项目不存在'), { status: 404 });
      if (values.some(t => t.projectId !== projectId)) throw Error('任务必须属于本项目');
      if (expected !== undefined && revision(projectId) !== expected) throw Object.assign(Error('项目已被其他操作更新，请刷新后重试'), { status: 409 });
      const beforeProject=get('projects',projectId),beforeTasks = tasks(projectId), beforeRevision = revision(projectId);
      const beforeAttachments = prepared('SELECT a.* FROM attachments a JOIN tasks t ON a.task_id=t.id WHERE t.project_id=?').all(projectId) as any[];
      const hadLeaves = beforeTasks.some(t => t.kind !== 'summary');
      const normalized = schedule(values,timing??undefined), ids = new Set(normalized.map(t => t.id)),beforeById=new Map(beforeTasks.map(t=>[t.id,t]));
      if(prepared('SELECT 1 FROM tasks WHERE id IN(SELECT value FROM json_each(?)) AND project_id<>? LIMIT 1').get(JSON.stringify([...ids]),projectId))throw Error('任务 ID 属于其他项目');
      for (const t of normalized) prepared('INSERT INTO tasks(id,project_id,parent_id,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,data=excluded.data,archived=0').run(t.id,projectId,t.parentId,JSON.stringify(t));
      for (const old of beforeTasks) if (!ids.has(old.id)) {
        if(preserveRemoved) prepared('UPDATE tasks SET archived=1,parent_id=NULL,data=? WHERE id=?').run(JSON.stringify({...old,parentId:null,predecessors:[]}),old.id);
        else prepared('DELETE FROM tasks WHERE id=?').run(old.id);
      }
      prepared('DELETE FROM dependencies WHERE task_id IN (SELECT id FROM tasks WHERE project_id=?)').run(projectId);
      for (const t of normalized) for (const predecessor of t.predecessors) prepared('INSERT INTO dependencies VALUES(?,?)').run(t.id,predecessor);
      prepared('UPDATE projects SET revision=revision+1 WHERE id=?').run(projectId);
      const project = get('projects',projectId), leaves=normalized.filter(t=>t.kind!=='summary');
      if (leaves.length) { project.progress=projectProgress(normalized,timing??undefined); project.status=projectStatus(normalized,project.progress,timing??undefined); put('projects',project); }
      else if (hadLeaves) { project.progress=0;project.status='计划中';put('projects',project); }
      const versions = { projectId, revisionBefore: beforeRevision, revisionAfter: revision(projectId) };
      audit(db,context,'projects',projectId,beforeProject,get('projects',projectId),{...versions,version:beforeProject.version});
      for (const task of normalized) {
        const before = beforeById.get(task.id);
        if (JSON.stringify(before) !== JSON.stringify(task)) audit(db,context,'tasks',task.id,before,task,versions);
      }
      for (const task of beforeTasks) if (!ids.has(task.id)) audit(db,context,'tasks',task.id,task,null,versions);
      for (const row of beforeAttachments) if (!prepared('SELECT 1 FROM attachments WHERE id=?').get(row.id)) audit(db,context,'attachments',row.id,row,null,versions);
      if(timing) prepared('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run('timing-plan:'+projectId,JSON.stringify(retainSourceReferences(timing,ids)));
      else if(timing===null)prepared('DELETE FROM meta WHERE key=?').run('timing-plan:'+projectId);
      committed?.();
      return normalized;
    });
  }
  if (!prepared("SELECT value FROM meta WHERE key='initialized'").get()) {
    const legacy = join(directory, 'store.json');
    let seed: any;
    if (existsSync(legacy)) { copyFileSync(legacy, join(directory, `store.pre-sqlite-${Date.now()}.json`)); seed=JSON.parse(readFileSync(legacy,'utf8')); }
    else { const password=process.env.ADMIN_PASSWORD, salt=randomBytes(16).toString('hex');if(!password||password.length<10||password.length>1024){db.close();throw Error('新建数据库须通过 ADMIN_PASSWORD 设置 10–1024 位初始密码');}seed={settings:{title:'Project Station',description:'连接目标、计划与交付。',name:'项目经理',intro:'用清晰的方法连接想法与成果。',team:'透明沟通，共同负责，持续改进。'},users:[{id:'admin',name:'管理员',role:'admin',salt,hash:passwordHash(password,salt)}],projects:[],articles:[]};console.log('首次管理员账号已初始化：admin'); }
    transaction(() => {
      put('settings',{...seed.settings,id:'site',title:'Project Station'});
      for (const table of ['users','projects','articles']) for (const item of seed[table] || []) put(table,item);
      for (const project of seed.projects || []) for (const task of template(project.id)) prepared('INSERT INTO tasks(id,project_id,parent_id,data) VALUES(?,?,?,?)').run(task.id,project.id,null,JSON.stringify(task));
      prepared('INSERT INTO meta VALUES(?,?)').run('initialized','1');
    });
  }
  return { db, all, get, put, remove, tasks, revision, timingData, saveTasks, transaction, directory };
}

export type Store = ReturnType<typeof openStore>;
