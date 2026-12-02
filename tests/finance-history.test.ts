import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {applyMigrations} from '../lib/migrations.ts';
import {financeDigest} from '../lib/finance-canonical.ts';
import {financeHistory,financeHistoryEntry,migrateFinanceHistory} from '../lib/finance-history.ts';

test('history migration retains exact images, stable keys, state-only operations and independent frozen checkpoint',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`CREATE TABLE finance_versions(project_id TEXT,id TEXT);
      INSERT INTO finance_versions VALUES('project','version');
      CREATE TABLE finance_changes(id TEXT,project_id TEXT,version_id TEXT,operation TEXT,revision_before INTEGER,
        revision_after INTEGER,before_sha256 TEXT,after_sha256 TEXT,payload_json TEXT);
      CREATE TRIGGER finance_changes_update_immutable BEFORE UPDATE ON finance_changes BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
    const draft={status:'draft',snapshot:{rows:[{key:'a',value:'1.00'},{key:'b',value:'0.100'},{key:'c',value:null}],metadata:{blank:null}}};
    const edited={status:'draft',snapshot:{rows:[{key:'c',value:'0.00'},{key:'a',value:'1.00'},{key:'d',value:null}],metadata:{}}};
    const scoped={...edited,currentVersionId:null};
    const active={...scoped,currentVersionId:'version'};
    const frozen={...active,status:'frozen'};
    const entries=[
      {op:'create',from:null,to:0,before:null,after:draft},
      {op:'save',from:0,to:1,before:draft,after:edited},
      {op:'activate',from:1,to:1,before:scoped,after:active},
      {op:'freeze',from:1,to:2,before:active,after:frozen}
    ];
    for(const [i,e] of entries.entries()){
      db.prepare('INSERT INTO finance_changes VALUES(?,?,?,?,?,?,?,?,?)').run(String(i),'project','version',e.op,e.from,e.to,
        e.before?financeDigest(e.before):null,financeDigest(e.after),JSON.stringify({before:e.before,after:e.after}));
    }
    const raw=()=>db.prepare('SELECT * FROM finance_changes ORDER BY rowid').all();
    const original=raw();
    const step={version:17,name:'history',up:migrateFinanceHistory};
    assert.throws(()=>applyMigrations(db,[{...step,up(db){step.up(db);throw Error('simulated interruption');}}]),/interruption/);
    assert.deepEqual(raw(),original);
    assert.throws(()=>db.exec("UPDATE finance_changes SET operation='broken'"),/immutable/);
    const corrupt=(value:string)=>{
      const guard=String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='finance_changes_update_immutable'").get()!.sql);
      db.exec('DROP TRIGGER finance_changes_update_immutable');
      db.prepare("UPDATE finance_changes SET payload_json=? WHERE id='2'").run(value);
      db.exec(guard);
    };
    corrupt(JSON.stringify({before:scoped,after:frozen}));
    const damaged=raw();
    assert.throws(()=>applyMigrations(db,[step]),/hash mismatch/);
    assert.deepEqual(raw(),damaged);
    corrupt(String(original[2].payload_json));
    applyMigrations(db,[step]);applyMigrations(db,[step]);
    assert.deepEqual(raw().map(r=>String(r.payload_json).slice(0,4)),['FH1C','FH1D','FH1D','FH1C']);
    const replay=[...financeHistory(db,'project','version')];
    for(const [i,e] of entries.entries()){
      assert.deepEqual(replay[i].payload,{before:e.before,after:e.after});
      assert.deepEqual(financeHistoryEntry(db,'project',String(i)),replay[i].payload);
    }
    corrupt('FH1Dinvalid');
    assert.throws(()=>financeHistoryEntry(db,'project','2'));
    assert.deepEqual(financeHistoryEntry(db,'project','3'),{before:active,after:frozen});
    assert.throws(()=>financeHistoryEntry(db,'different-project','3'),/missing/);
  }finally{db.close();}
});
