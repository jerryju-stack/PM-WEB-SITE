import {parentPort,workerData} from 'node:worker_threads';
import {mapWorkbookStep} from './finance-case001-import.ts';
try{
  parentPort!.postMessage({ok:true,value:mapWorkbookStep(workerData)});
}catch(error:any){
  parentPort!.postMessage({ok:false,status:error?.status??400,error:String(error?.message??'Invalid Excel workbook')});
}
