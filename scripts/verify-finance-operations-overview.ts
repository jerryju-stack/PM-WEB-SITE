import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFinanceSnapshot} from '../lib/finance.ts';
import {calculateFinance} from '../lib/finance-calculation.ts';
import {operationsOverview} from '../lib/finance-operations-calculation.ts';
import {operationsEvidence} from '../lib/finance-operations-evidence.ts';
import {reviewedTemplateSha} from '../lib/finance-cqa-attachments.ts';
import type {Store} from '../lib/database.ts';

const config=process.env.FINANCE_REVIEW_CASE??'.deploy/finance-workbench-review/latest-run.json';
const {project,original,version,directory:origin}=JSON.parse(readFileSync(config,'utf8'));
const source=new DatabaseSync(join(origin,'project-station.sqlite'),{readOnly:true});
const directory=mkdtempSync(resolve('.deploy/m03-data-'));
const location=join(directory,'project-station.sqlite');
try{
  const revision=()=>source.prepare('SELECT revision FROM finance_versions WHERE id=? AND project_id=?').get(original,project)?.revision;
  assert.equal(revision(),127);
  source.prepare('VACUUM INTO ?').run(location);
  const db=new DatabaseSync(location,{readOnly:true});
  try{
    const store={db,directory} as Store;
    const snapshot=readFinanceSnapshot(db,project,original);
    assert.equal(operationsEvidence(store,project,snapshot),null);
    const upload=db.prepare('SELECT a.id FROM attachments a JOIN tasks t ON t.id=a.task_id WHERE t.project_id=? AND t.archived=0 AND a.sha256=?')
      .get(project,reviewedTemplateSha);
    assert.ok(upload,'Attach the original workbook to an active task on the source project before preparing its copy');
    const workbook=process.argv[2]??join(origin,'uploads',String(upload.id));
    assert.equal(createHash('sha256').update(readFileSync(workbook)).digest('hex'),reviewedTemplateSha);
    mkdirSync(join(directory,'uploads'));
    copyFileSync(workbook,join(directory,'uploads',String(upload.id)));
    const evidence=operationsEvidence(store,project,snapshot);
    assert.ok(evidence);
    assert.equal(operationsEvidence(store,'unrelated-project',snapshot),null);
    const report=calculateFinance(snapshot);
    const overview=(product:string|null,period='year-2019')=>operationsOverview(snapshot,report,period,product,evidence)!;
    const initial=overview(null);
    assert.deepEqual([initial.share,initial.direct,initial.weighted,initial.cost,initial.engineering,initial.volume],
      ['0.192','10864.50','2.7161','5663264.92','5076425.09','4000']);
    assert.deepEqual([initial.investment.line,initial.investment.tooling,initial.investment.tenThousands],
      ['3250000.00','1280000.00','453.00']);
    assert.equal(initial.investment.lines['ame-32'][3].range,'L32:L33');
    assert.equal(initial.investment.lines['ame-36'][4].value,'0.00');
    assert.equal(Object.keys(initial.investment.lines).length,5);
    assert.deepEqual(['outboard','center','double_buckle','single_buckle'].map(key=>overview(key).investment.tenThousands),
      ['266.67','150.33','24.00','12.00']);
    assert.equal(overview(null,'year-2027').direct,'0.00');
    assert.equal(overview(null,'year-2027').weighted,null);
    const noWorkbook=operationsOverview(snapshot,report,'year-2019',null,null)!;
    assert.equal(noWorkbook.investment.amount,null);
    const reviewed=readFinanceSnapshot(db,project,version);
    assert.equal(operationsOverview(reviewed,calculateFinance(reviewed),'year-2019',null,evidence)?.investment.amount,'4530000.00');
    assert.equal(revision(),127);
    console.log('CASE-001 original r127 and tooling review version: scoped labor, five physical lines, original quote reconciliation and attachment isolation passed');
  }finally{db.close();}
}finally{
  source.close();
  rmSync(directory,{recursive:true,force:true});
}
