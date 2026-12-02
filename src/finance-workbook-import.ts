import {escapeHtml} from '/finance-view.js';
import type {FinanceApi} from '/finance-impact.js';
import type {financeService} from '../lib/finance.ts';
type Session=ReturnType<ReturnType<typeof financeService>['workbook']['get']>;
const h=escapeHtml;
async function hash(bytes:ArrayBuffer){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
function base64(bytes:ArrayBuffer){
  const raw=new Uint8Array(bytes),parts:string[]=[];
  for(let i=0;i<raw.length;i+=8192)parts.push(String.fromCharCode(...raw.subarray(i,i+8192)));
  return btoa(parts.join(''));
}
export function workbookDialog(dialog:HTMLDialogElement,api:FinanceApi,path:string,revision:number,actor:string,saved:()=>void){
  const host=dialog.querySelector<HTMLElement>('[data-workbook]')!;
  const storageKey='finance-workbook:'+actor+':'+path;
  host.innerHTML='<label>CASE-001 Excel workbook <input type="file" accept=".xlsx" data-file></label>'+
    '<p role="status" aria-live="polite"></p><div data-preview></div><div class="fin-actions">'+
    '<button type="button" class="small-btn" data-resume hidden>Resume preview</button>'+
    '<button type="button" class="small-btn" data-cancel hidden>Cancel import</button>'+
    '<button type="button" class="primary" data-confirm hidden>Confirm import</button></div>';
  const file=host.querySelector<HTMLInputElement>('[data-file]')!,message=host.querySelector<HTMLElement>('[role=status]')!;
  const preview=host.querySelector<HTMLElement>('[data-preview]')!,resume=host.querySelector<HTMLButtonElement>('[data-resume]')!;
  const cancel=host.querySelector<HTMLButtonElement>('[data-cancel]')!,confirm=host.querySelector<HTMLButtonElement>('[data-confirm]')!;
  let session:Session|undefined,busy=false,serial=0;
  const control=new AbortController();
  dialog.addEventListener('close',()=>{serial++;control.abort();},{once:true});
  const call=(suffix:string,body?:unknown,method?:string)=>api(path+suffix,body,method,control.signal);
  function show(s:Session){
    session=s;sessionStorage.setItem(storageKey,s.id);
    const complete=s.status==='confirmed',ready=s.status==='ready';
    cancel.hidden=complete;confirm.hidden=!ready;resume.hidden=complete||ready||s.received.length!==s.chunkCount;
    file.disabled=busy||ready;
    if(complete){sessionStorage.removeItem(storageKey);message.textContent='Workbook already confirmed · revision '+s.result.revision;return;}
    if(!ready){
      message.textContent=s.preview?.blocking?s.preview.message:s.received.length===s.chunkCount?
        'Preview '+s.step+' / '+s.steps.length+' · '+s.steps[s.step]:'Uploaded '+s.received.length+' / '+s.chunkCount+' batches. Select the same file to continue.';
      return;
    }
    const p=s.preview;
    message.textContent='Ready to confirm · draft revision '+s.revision+' · '+p.changes.length+' changed records';
    const table=(headers:string[],rows:string)=>'<div class="fin-table-scroll"><table><thead><tr>'+headers.map(t=>'<th>'+h(t)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
    const row=(cells:unknown[])=>'<tr>'+cells.map(v=>'<td>'+h(String(v??'—'))+'</td>').join('')+'</tr>';
    preview.innerHTML='<p>'+h(p.products.join(', '))+'<br>'+h(p.markets.join(', '))+'<br>'+h(p.periods.join(', '))+'</p>'+
      table(['Metric','Unit','Saved draft','Workbook'],p.metrics.map((m:any)=>row([m.metric,m.unit,m.before,m.after])).join(''))+
      '<details><summary>Sources and changes ('+p.changes.length+')</summary><div data-changes></div><div class="fin-actions">'+
      '<button type="button" class="small-btn" data-prev>Previous</button><button type="button" class="small-btn" data-next>Next</button></div></details>'+
      '<details><summary>Calculation issues ('+p.issues.length+')</summary>'+p.issues.map((i:any)=>'<p>'+h(i.outputId)+' · '+h(i.message)+'</p>').join('')+'</details>'+
      p.notes.map((note:string)=>'<p>'+h(note)+'</p>').join('');
    const prev=preview.querySelector<HTMLButtonElement>('[data-prev]')!,next=preview.querySelector<HTMLButtonElement>('[data-next]')!;
    let offset=0;
    function page(){
      preview.querySelector('[data-changes]')!.innerHTML=table(['Record','Before','Workbook','Unit','Source'],p.changes.slice(offset,offset+40)
        .map((c:any)=>row([c.key,c.before,c.after,c.unit,c.source])).join(''));
      prev.disabled=offset===0;next.disabled=offset+40>=p.changes.length;
    }
    prev.onclick=()=>{offset-=40;page();};next.onclick=()=>{offset+=40;page();};page();
  }
  async function perform(run:(valid:()=>boolean)=>Promise<void>){
    if(busy)return;
    const generation=++serial,valid=()=>generation===serial&&dialog.open;
    busy=true;file.disabled=true;resume.disabled=true;confirm.disabled=true;
    try{await run(valid);}
    catch(e){if(valid())message.textContent=(e as Error).message;}
    finally{if(valid()){busy=false;file.disabled=session?.status==='ready';resume.disabled=false;confirm.disabled=false;}}
  }
  async function process(s:Session,valid:()=>boolean){
    while(valid()&&s.status==='upload'&&s.received.length===s.chunkCount){
      message.textContent='Processing '+(s.step+1)+' / '+s.steps.length+' · '+s.steps[s.step];
      s=await call('/'+s.id+'/advance',{step:s.step});if(valid())show(s);
    }
  }
  file.onchange=()=>void perform(async valid=>{
    const picked=file.files?.[0];if(!picked)return;
    if(picked.size>20*1024*1024)throw Error('Select an Excel workbook up to 20 MiB.');
    const fileSha256=await hash(await picked.arrayBuffer());
    let s:Session=await call('',{revision,fileSha256,fileSize:picked.size});
    if(!valid())return;show(s);
    const received=new Set(s.received.map(r=>Number(r.ordinal)));
    for(let i=0;i<s.chunkCount&&s.status==='upload'&&valid();i++){
      if(received.has(i))continue;
      const bytes=await picked.slice(i*s.chunkSize,(i+1)*s.chunkSize).arrayBuffer();
      s=await call('/'+s.id+'/batch',{ordinal:i,sha256:await hash(bytes),bytes:base64(bytes)});if(valid())show(s);
    }
    await process(s,valid);file.value='';
  });
  resume.onclick=()=>void perform(valid=>process(session!,valid));
  cancel.onclick=async()=>{
    if(!session)return;
    serial++;cancel.disabled=true;
    try{
      await call('/'+session.id,{},'DELETE');sessionStorage.removeItem(storageKey);session=undefined;busy=false;
      preview.replaceChildren();message.textContent='Import cancelled. The shared draft retains its saved revision.';
      file.value='';file.disabled=false;cancel.hidden=true;confirm.hidden=true;resume.hidden=true;
    }catch(e){message.textContent=(e as Error).message;}finally{cancel.disabled=false;}
  };
  confirm.onclick=()=>void perform(async valid=>{
    const s=session!;
    const result=await call('/'+s.id+'/confirm',{revision:s.revision,candidateSha256:s.candidateSha256,fileSha256:s.fileSha256,mappingVersion:s.mappingVersion});
    sessionStorage.removeItem(storageKey);
    if(valid()){dialog.close();saved();}
    return result;
  });
  const prior=sessionStorage.getItem(storageKey);
  if(prior)void perform(async valid=>{
    try{const s=await call('/'+encodeURIComponent(prior));if(valid())show(s);}
    catch(error){if((error as any).status===404||(error as any).status===410)sessionStorage.removeItem(storageKey);throw error;}
  });
}
