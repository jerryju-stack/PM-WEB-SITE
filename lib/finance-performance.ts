export type FinanceTimings=Map<string,number>;

export function timeFinance<T>(timings:FinanceTimings|undefined,phase:string,work:()=>T):T {
  if(!timings)return work();
  const start=performance.now();
  try{return work();}finally{recordFinanceTime(timings,phase,performance.now()-start);}
}

export function recordFinanceTime(timings:FinanceTimings,phase:string,elapsed=0) {
  timings.set(phase,(timings.get(phase)??0)+elapsed);
}

export function financeTimingHeader(timings:FinanceTimings) {
  return [...timings].map(([phase,ms])=>phase+';dur='+ms.toFixed(2)).join(', ');
}
