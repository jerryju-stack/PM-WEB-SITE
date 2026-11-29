import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {reviewedTemplateSha} from '../lib/finance-cqa-attachments.ts';

const sourceConfig=process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json';
const run=JSON.parse(readFileSync(sourceConfig,'utf8'));
const review=mkdtempSync(resolve('.deploy/m03-review-')),directory=join(review,'data');
mkdirSync(directory);
const origin=new DatabaseSync(join(run.directory,'project-station.sqlite'),{readOnly:true});
try{
  const version=origin.prepare('SELECT revision FROM finance_versions WHERE project_id=? AND id=?').get(run.project,run.original);
  assert.equal(version?.revision,127);
  origin.prepare('VACUUM INTO ?').run(join(directory,'project-station.sqlite'));
  const uploads=join(directory,'uploads');
  mkdirSync(uploads);
  const rows=origin.prepare('SELECT a.id,a.sha256 FROM attachments a JOIN tasks t ON t.id=a.task_id WHERE t.project_id=? AND t.archived=0').all(run.project);
  for(const row of rows){
    assert.match(String(row.id),/^[A-Za-z0-9_-]+$/);
    const source=join(run.directory,'uploads',String(row.id));
    const path=existsSync(source)?source:row.sha256===reviewedTemplateSha?process.env.FINANCE_M03_WORKBOOK:null;
    if(path)copyFileSync(path,join(uploads,String(row.id)));
  }
}finally{origin.close();}

const server=spawn(process.execPath,['--experimental-strip-types','server.ts'],{
  env:{...process.env,DATA_DIR:directory,PORT:'0',COOKIE_SECURE:'0',FINANCE_PROTOTYPE:'0'},stdio:['ignore','pipe','inherit']
});
const stopped=once(server,'exit');
try{
  const port=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Local verification server timed out')),15000);
    server.once('error',reject);
    server.once('exit',code=>reject(Error('Local verification server stopped '+code)));
    server.stdout.on('data',bytes=>{
      const match=String(bytes).match(/127\.0\.0\.1:(\d+)/);
      if(match){clearTimeout(timeout);resolve(Number(match[1]));}
    });
  });
  const config=join(review,'run.json'),evidence=resolve(process.env.FINANCE_MANUFACTURING_EVIDENCE??join(review,'evidence'));
  writeFileSync(config,JSON.stringify({...run,directory,port,isolated:true},null,2));
  console.log('Isolated review',config);
  console.log('Manufacturing page http://127.0.0.1:'+port+'/projects/'+run.project+'/finance/operations?version='+run.original+'&period=year-2019');
  const checks=process.argv.slice(2);
  if(!checks.length){
    await stopped;
  }else{
    const child=spawn(process.execPath,['scripts/verify-finance-manufacturing-drilldown.mjs',...checks],{
      env:{...process.env,FINANCE_REVIEW_CASE:config,FINANCE_MANUFACTURING_EVIDENCE:evidence},stdio:'inherit'
    });
    assert.equal((await once(child,'exit'))[0],0);
    console.log('Evidence',evidence);
  }
}finally{
  if(server.exitCode===null){server.kill();await stopped;}
}
