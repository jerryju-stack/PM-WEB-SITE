/** Runs the existing Project Station site with the isolated BOM v7 acceptance Case. */
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {openStore} from '../lib/database.ts';
import {financeService} from '../lib/finance.ts';
import {template} from '../lib/schedule.ts';
import {bomScenario} from '../tests/fixtures/finance-bom.ts';
import {flatAssemblyFixture,makeCommands,assembly as assemblyCommand} from '../tests/fixtures/finance-assemblies.ts';
import {inventoryBom} from '../lib/finance-bom-inventory.ts';

const root=resolve('.deploy/finance-bom-v7');
const wide=process.argv.includes('--wide-assemblies');
const assembly=wide||process.argv.includes('--assemblies')||process.argv.includes('--flat-assemblies');
const shared=assembly||process.argv.includes('--shared');
const index=process.env.BOM_REVIEW_RUN??join(root,assembly?'assemblies-run.json':shared?'shared-materials-run.json':'latest-run.json');
const port=Number(process.env.PORT??(assembly?18769:shared?18768:18767));
let run:{data:string;project:string;baseline:string;draft:string;credentials:string;port:number};
if(process.argv.includes('--reuse')){
  run=JSON.parse(readFileSync(index,'utf8'));
}else{
  mkdirSync(root,{recursive:true});
  const directory=mkdtempSync(join(root,'case-'));
  const data=join(directory,'data'),credentials=join(directory,'local-login.json'),project='bom-v7-check';
  const password=randomBytes(24).toString('base64url');
  process.env.ADMIN_PASSWORD=password;
  const store=openStore(data),finance=financeService(store),admin=store.get('users','admin');
  const context={actorId:admin.uid,actorUid:admin.uid,actorName:admin.name,requestId:'isolated-bom-v7-preview'};
  try{
    store.put('projects',{id:project,title:'BOM v7 · 双产品验收',description:'Isolated BOM acceptance fixture',
      owner:'Project Station',category:'Review',progress:0});
    store.saveTasks(project,template(project));
    const seed=finance.openSharedDraft(admin,project,{requestKey:'bom-seed',reason:'Seed BOM acceptance Case',snapshot:assembly?flatAssemblyFixture():bomScenario()},context);
    finance.freeze(admin,project,seed.id,{requestKey:'bom-approve',reason:'Approve fixture baseline',revision:seed.revision,stateRevision:0},context);
    let baseline=seed.id;
    let draft=finance.openSharedDraft(admin,project,{requestKey:'bom-open',reason:'Open acceptance draft'},context);
    if(shared){
      const s=finance.get(admin,project,draft.id).snapshot,body={requestKey:'bom-shared-migration',reason:'Migrate isolated acceptance draft',
        revision:draft.revision,effectivePeriod:{from:'year-1',to:'year-1'},changeSet:[{collection:'bomMigrate',review:inventoryBom(s).review}]};
      const preview=finance.preview(admin,project,draft.id,body,true);
      finance.save(admin,project,draft.id,{...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},context);
    }
    if(wide||process.argv.includes('--assemblies')){
      const v=finance.get(admin,project,draft.id);
      const body={requestKey:'seed-assemblies',reason:'Shared bracket batch and both product bindings',revision:v.revision,
        effectivePeriod:{from:'year-1',to:'year-1'},changeSet:makeCommands(v.snapshot)};
      const preview=finance.preview(admin,project,draft.id,body,true);
      finance.save(admin,project,draft.id,{...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},context);
    }
    if(wide){
      const v=finance.get(admin,project,draft.id),screws=v.snapshot.materialBom!.assembly!.positions.find(p=>p.key==='inner-screws')!;
      const changeSet=Array.from({length:40},(_,i)=>{
        const key=i?'repeated-'+i:screws.key;
        return assemblyCommand('position',key,{...screws,key,slot:'S'+i,quantity:'7.5'});
      });
      const body={requestKey:'wide-positions',reason:'Repeated screw position fixture',revision:v.revision,effectivePeriod:{from:'year-1',to:'year-1'},changeSet};
      const preview=finance.preview(admin,project,draft.id,body,true);
      finance.save(admin,project,draft.id,{...body,candidateSha256:preview.candidateSha256,previewCalculationVersion:preview.calculationVersion},context);
    }
    if(process.argv.includes('--assemblies')&&!wide){
      const version=finance.get(admin,project,draft.id);
      finance.freeze(admin,project,draft.id,{requestKey:'approve-shared-bracket',reason:'Approve both products at CNY 1150',revision:version.revision,
        stateRevision:finance.project(admin,project).stateRevision},context);
      baseline=draft.id;draft=finance.openSharedDraft(admin,project,{requestKey:'open-bracket-review',reason:'Review scope changes against shared bracket baseline'},context);
    }
    run={data,project,baseline,draft:draft.id,credentials,port};
    writeFileSync(credentials,JSON.stringify({id:'admin',password},null,2)+'\n');
    writeFileSync(index,JSON.stringify(run,null,2)+'\n');
  }finally{store.db.close();}
}
process.env.DATA_DIR=run.data;
process.env.PORT=String(run.port);
process.env.FINANCE_PROTOTYPE='0';
console.log('Draft: http://127.0.0.1:'+run.port+'/projects/'+run.project+'/finance/bom?version='+run.draft+'&product=fdm20');
console.log('Approved: http://127.0.0.1:'+run.port+'/projects/'+run.project+'/finance/bom?version='+run.baseline);
console.log('Local login file: '+run.credentials);
await import('../server.ts');
