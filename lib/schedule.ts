import {taskIndex} from './task-index.ts';
export type TimingData = {
  policy: 'input-dates-v3' | 'weekday-fs-v1'; statusDate: string;
  view?: {scale?:string; origin?:string; offset?:number; manualStart?:string|null; level?:string};
  sourceDate?: string; details: { values: (number|string)[]; taskIds: string[]; outline?:number; literalColumns?:number[] }[];
};
export function retainSourceReferences(data:TimingData, ids:ReadonlySet<string>):TimingData {
  return {...data,details:data.details.map(record=>({...record,taskIds:record.taskIds.filter(id=>ids.has(id))}))};
}
export type Task = {
  id: string; projectId: string; parentId: string | null; order: number;
  title: string; kind: 'summary' | 'task' | 'milestone'; owner: string;
  start: string | null; end: string | null; duration: number; progress: number;
  actualStart?: string|null; actualEnd?: string|null;
  source?: { row: string|number; status: string; note: string; summaryProgress?: number; summaryStart?: string|null };
  status: string; notes: string; predecessors: string[];
};
export const stages = ['Customer Mile Stone', 'RFQ Quotation', 'Project kick off', 'CV', 'DV', 'PV', 'PPAP', 'SOP'];
export const DAY = 86400000;
const inputError = (message: string) => Object.assign(Error(message), {status:400});
export function dateValue(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw inputError('日期格式应为 YYYY-MM-DD');
  const n = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== value || value < '2000-01-01' || value > '2100-12-31') throw inputError('日期应在 2000–2100 年内');
  return n;
}
export const iso = (n: number) => new Date(n).toISOString().slice(0, 10);
export const isWorkday = (n: number) => ![0, 6].includes(new Date(n).getUTCDay());
export function nextWorkday(value: string, strictly = false): string {
  let n = dateValue(value) + (strictly ? DAY : 0);
  while (!isWorkday(n)) n += DAY;
  const result = iso(n); dateValue(result); return result;
}
export function finish(start: string, duration: number): string {
  let n = dateValue(nextWorkday(start));
  let remaining=Math.max(0,duration-1);
  if(Number.isInteger(remaining)){const weeks=Math.floor(remaining/5);n+=weeks*7*DAY;remaining-=weeks*5;}
  for (; remaining > 0;) { n += DAY; if (isWorkday(n)) remaining--; }
  const result = iso(n); dateValue(result); return result;
}
export function workdays(start: string, end: string): number {
  let n = dateValue(start), stop = dateValue(end), count = 0;
  if (stop < n) throw inputError('结束日期不能早于开始日期');
  const weeks=Math.floor(((stop-n)/DAY+1)/7);count=weeks*5;n+=weeks*7*DAY;
  for (; n <= stop; n += DAY) if (isWorkday(n)) count++;
  return count;
}
export function template(projectId: string): Task[] {
  return stages.map((title, order) => ({ id: `${projectId}-stage-${order + 1}`, projectId, parentId: null, order, title, kind: 'summary', owner: '', start: null, end: null, duration: 0, progress: 0, status: '计划中', notes: '', predecessors: [] }));
}
// Decimal totals stay exact even for fractional input; no rounding at intermediate groups.
// These BigInts are transient calculation values and are never persisted or sent as JSON.
export type ProgressTotals = { weighted: bigint; weight: bigint; scale: number };
export const leafTotals = (task: Task, inputDates=false): ProgressTotals => {
  const weight = BigInt(inputDates?(task.start&&task.end?(task.kind==='milestone'?1:task.duration):0):Math.max(1,task.duration));
  const [mantissa, exponent = '0'] = String(task.progress).split('e');
  const decimalPlaces = mantissa.split('.')[1]?.length || 0;
  const power = Number(exponent) - decimalPlaces;
  const coefficient = BigInt(mantissa.replace('.', ''));
  return { weight, weighted: coefficient * weight * 10n ** BigInt(Math.max(0,power)), scale: Math.max(0,-power) };
};
export const sumTotals = (values: ProgressTotals[]): ProgressTotals => values.reduce((sum, value) => {
  const scale = Math.max(sum.scale, value.scale);
  return { weight: sum.weight + value.weight, scale,
    weighted: sum.weighted * 10n ** BigInt(scale-sum.scale) + value.weighted * 10n ** BigInt(scale-value.scale) };
}, { weight: 0n, weighted: 0n, scale: 0 });
export const progressPercent = (total: ProgressTotals): number => {
  if (!total.weight) return 0;
  const denominator = total.weight * 10n ** BigInt(total.scale);
  return Number((2n * total.weighted + denominator) / (2n * denominator));
};
export const projectProgress = (tasks: Task[], timing?:TimingData): number => progressPercent(sumTotals(tasks.filter(t => t.kind !== 'summary').map(t=>leafTotals(t,timing?.policy==='input-dates-v3'))));

export function projectStatus(tasks:Task[], progress:number, timing?:TimingData) {
  if (timing?.policy==='input-dates-v3') {
    const active=tasks.filter(t=>t.kind!=='summary'&&t.status!=='已取消');
    if(active.length && active.every(t=>t.status==='已完成'))return '已完成';
    return active.some(t=>t.progress>0||t.actualStart)?'进行中':'计划中';
  }
  return progress===100?'已完成':progress>0?'进行中':'计划中';
}

export function schedule(input: Task[], timing?: TimingData): Task[] {
  const reference = timing?.policy === 'input-dates-v3';
  function status(t:Task) {
    if (t.source?.status==='Cancelled') return '已取消';
    if (t.kind!=='summary' && t.source?.status==='Complete' && t.progress>=100 && !t.actualEnd) return '日期待核';
    if (!t.start || !t.end) return '未排期';
    if (t.progress===100) return '已完成';
    if (t.end<timing!.statusDate) return '逾期';
    return t.start>timing!.statusDate?'未开始':'进行中';
  }
  const tasks = structuredClone(input), index=taskIndex(tasks),byId=index.byId;
  const children = (id: string) => index.children.get(id)??[];
  if (byId.size !== tasks.length) throw inputError('任务编号重复');
  for (const t of tasks) {
    if (!t.title.trim() || t.title.length > 200) throw inputError('任务名称不能为空且最多 200 字');
    if (!['summary','task','milestone'].includes(t.kind)) throw inputError('任务类型无效');
    if (children(t.id).length) t.kind = 'summary';
    if (t.kind !== 'summary' && (!Number.isInteger(t.duration) || t.duration < 0 || t.duration > 2600)) throw inputError('工期应为 0–2600 个工作日');
    if (t.kind !== 'summary' && (!Number.isFinite(t.progress) || t.progress < 0 || t.progress > 100)) throw inputError('进度应在 0–100 之间');
    const seen = new Set([t.id]); let p = t.parentId;
    while (p) { if (seen.has(p)) throw inputError('任务层级不能循环'); seen.add(p); const parent = byId.get(p); if (!parent) throw inputError('父任务不存在'); if (parent.projectId !== t.projectId) throw inputError('父任务必须属于同一项目'); p = parent.parentId; }
    for (const d of [t.actualStart,t.actualEnd]) if (d != null) dateValue(d);
    if (t.actualStart && t.actualEnd && t.actualStart>t.actualEnd) throw inputError('实际结束不能早于实际开始');
    if (!reference && t.kind === 'summary' && t.predecessors.length) throw inputError('请在子任务上设置前置任务，汇总阶段不设置依赖');
    for (const id of t.predecessors) {
      const predecessor = byId.get(id);
      if (!predecessor || predecessor.projectId !== t.projectId) throw inputError('前置任务不存在或不属于本项目');
      if (!reference && (predecessor.kind === 'summary' || children(id).length)) throw inputError('前置任务须为普通任务或里程碑');
    }
    if (reference && t.kind!=='summary') {
      if(t.start) dateValue(t.start);
      if(t.end) dateValue(t.end);
      if(t.kind==='milestone' && t.start!==t.end) throw inputError('里程碑的计划日期须为同一天');
      t.duration=t.start && t.end && t.kind!=='milestone'?workdays(t.start,t.end):0;
      if(t.duration>2600)throw inputError('工期应为 0–2600 个工作日');
      t.status=status(t);
      continue;
    }
    if (t.kind !== 'summary' && t.start) t.start = nextWorkday(t.start);
    if (t.kind === 'milestone') t.duration = 0;
    else if (t.kind === 'task' && !t.duration) t.duration = 1;
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  function visit(t: Task) {
    if (visiting.has(t.id)) throw inputError('前置关系形成循环，请修改依赖');
    if (visited.has(t.id)) return;
    visiting.add(t.id);
    for (const id of t.predecessors) {
      const p = byId.get(id)!; visit(p);
      if (reference) continue;
      if (!p.end) throw inputError('请先为前置任务设置日期');
      const earliest = nextWorkday(p.end, true);
      if (!t.start || t.start < earliest) t.start = earliest;
    }
    if (!reference && t.kind !== 'summary') {
      t.end = t.start ? finish(t.start, t.duration) : null;
      t.status = t.progress === 100 ? '已完成' : t.status === '已暂停' ? '已暂停' : t.progress > 0 ? '进行中' : '计划中';
    }
    visiting.delete(t.id); visited.add(t.id);
  }
  tasks.filter(t => reference || t.kind !== 'summary').forEach(visit);
  const actualLeaves=new Map<string,Task[]>();
  function rollup(t: Task): ProgressTotals {
    const items = children(t.id);
    if (t.kind !== 'summary') return leafTotals(t,reference);
    const totals = items.map(rollup), dated = items.filter(x => x.start && x.end);
    t.start = dated.length ? dated.map(x => x.start!).sort()[0] : null;
    t.end = dated.length ? dated.map(x => x.end!).sort().at(-1)! : null;
    t.duration = t.start && t.end ? workdays(t.start, t.end) : 0;
    const total = sumTotals(totals);
    const participating = items.flatMap(x=>x.kind==='summary'?actualLeaves.get(x.id)??[]:x.source?.status==='Cancelled'?[]:[x]);
    actualLeaves.set(t.id,participating);
    const starts = participating.flatMap(x=>x.actualStart?[x.actualStart]:[]);
    if(t.source?.summaryStart) starts.push(t.source.summaryStart);
    if(reference || starts.length || participating.some(x=>x.actualEnd!==undefined) || t.actualStart!==undefined || t.actualEnd!==undefined) {
      t.actualStart=starts.sort()[0]??null;
      t.actualEnd=participating.length && participating.every(x=>x.progress>=100 && x.actualEnd)
        ? participating.map(x=>x.actualEnd!).sort().at(-1)! : null;
    }
    t.progress = reference && !t.actualEnd && t.source?.status==='In Progress' && t.source.summaryProgress!=null
      ? t.source.summaryProgress : progressPercent(total);
    t.status = t.progress === 100 ? '已完成' : t.progress > 0 ? '进行中' : '计划中';
    if(reference)t.status=status(t);
    return total;
  }
  tasks.filter(t => !t.parentId).forEach(rollup);
  return tasks;
}

/** Local preview for a failed inline edit; server scheduling remains authoritative. */
export function previewTaskEdit(task: Task, patch: Partial<Task>): Task {
  const value = { ...structuredClone(task), ...patch };
  if (value.kind === 'summary') return value;
  if (value.kind === 'milestone') { value.duration = 0; if (patch.end) value.start = nextWorkday(patch.end); }
  if (value.start) {
    value.start = nextWorkday(value.start);
    if (value.kind === 'task' && patch.end) value.duration = workdays(value.start, patch.end);
    if (value.kind === 'task') value.duration = Math.max(1,value.duration);
    value.end = finish(value.start,value.duration);
  } else value.end = null;
  return value;
}
