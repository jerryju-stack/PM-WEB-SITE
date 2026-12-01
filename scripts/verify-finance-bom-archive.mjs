import {DatabaseSync,backup} from 'node:sqlite';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../lib/database.ts';
import {accountService} from '../lib/accounts.ts';
import {policy} from '../lib/policy.ts';
const run=JSON.parse(readFileSync('.deploy/finance-workbench-review/latest-run.json','utf8'));
const root=resolve('.deploy/bom-materials-trials');
mkdirSync(root,{recursive:true});
const copy=mkdtempSync(join(root,'archive-'));
const db=new DatabaseSync(join(run.directory,'project-station.sqlite'),{readOnly:true});
try{await backup(db,join(copy,'project-station.sqlite'));}finally{db.close();}
cpSync(join(run.directory,'uploads'),join(copy,'uploads'),{recursive:true});
const store=openStore(copy);
try{
  const admin=store.get('users','admin'),ctx={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'bom-reader-fixture'};
  run.reader={id:'bom-reader-'+randomUUID().slice(0,8),password:randomUUID()};
  const reader=accountService(store).create(admin,{...run.reader,role:'viewer'},ctx);
  policy(store).setMember(admin,run.project,reader.id,'finance-reader',ctx);
}finally{store.db.close();}
const manifest=join(copy,'run.json'),env={...process.env,PORT:'0',DATA_DIR:copy,COOKIE_SECURE:'0',FINANCE_REVIEW_CASE:manifest};
const server=spawn(process.execPath,['server.ts'],{env,stdio:['ignore','pipe','inherit']});
try{
  const port=await new Promise((ok,fail)=>{server.once('exit',()=>fail(Error('Server exited')));server.stdout.on('data',d=>{const m=/Local: http:\/\/127\.0\.0\.1:(\d+)/.exec(String(d));if(m)ok(Number(m[1]));});});
  writeFileSync(manifest,JSON.stringify({...run,directory:copy,isolated:true,port}));
  const child=spawn(process.execPath,['scripts/verify-finance-bom-scope.mjs','--preview'],{env,stdio:'inherit'});
  process.exitCode=(await once(child,'exit'))[0]??1;
}finally{server.kill();}
