import {createHash} from 'node:crypto';

export function canonicalFinance(value:any):string {
  if(Array.isArray(value))return '['+value.map(canonicalFinance).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalFinance(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export const financeDigest=(v:any)=>createHash('sha256').update(canonicalFinance(v)).digest('hex');
