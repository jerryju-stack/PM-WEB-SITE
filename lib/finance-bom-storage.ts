import {mappingTables,readAssemblyMappings,writeAssemblyMappings} from './finance-bom-mappings.ts';
import type {DatabaseSync} from 'node:sqlite';
import type {MaterialBom} from './finance-bom-model.ts';

const collections=['materials','quotes','selections','usages'] as const;
export const assemblyCollections=['revisions','positions','bindings'] as const;
export const assemblyTables=assemblyCollections.map(c=>'finance_bom_'+c);
export const materialTables=collections.map(c=>'finance_bom_'+c);
function bomTables(db:DatabaseSync){
  const scope='project_id,version_id';
  const fk=(fields:string,table:string,targets='stable_key')=>
    'FOREIGN KEY('+scope+','+fields+') REFERENCES finance_'+table+'('+scope+','+targets+')';
  const col=(name:string,path=name)=>name+' TEXT GENERATED ALWAYS AS (json_extract(record,\'$.'+path+'\')) STORED';
  function table(name:string,columns:string[],constraints:string[]){
    db.exec('CREATE TABLE finance_bom_'+name+'(project_id TEXT NOT NULL,version_id TEXT NOT NULL,stable_key TEXT NOT NULL,record TEXT NOT NULL,'+
      [...columns,'CHECK(stable_key IS json_extract(record,\'$.key\'))','PRIMARY KEY('+scope+',stable_key)',
        'FOREIGN KEY('+scope+') REFERENCES finance_versions(project_id,id)',...constraints].join(',')+')');
    for(const op of ['INSERT','UPDATE','DELETE']){
      const ref=op==='INSERT'?'NEW':'OLD';
      db.exec('CREATE TRIGGER bom_'+name+'_'+op+' BEFORE '+op+' ON finance_bom_'+name+
        ' WHEN NOT EXISTS(SELECT 1 FROM finance_versions WHERE id='+ref+'.version_id AND project_id='+ref+'.project_id AND status=\'draft\' AND draft_access=\'shared\')'+
        ' BEGIN SELECT RAISE(ABORT,\'Read-only Case\'); END');
    }
    db.exec('CREATE TRIGGER bom_'+name+'_scope BEFORE UPDATE OF project_id,version_id ON finance_bom_'+name+' BEGIN SELECT RAISE(ABORT,\'Immutable Case scope\'); END');
    db.exec('CREATE TRIGGER bom_'+name+'_record BEFORE UPDATE OF record,stable_key ON finance_bom_'+name+' BEGIN SELECT RAISE(ABORT,\'Replace Case records transactionally\'); END');
  }
  return {table,col,fk,scope};
}
export function createMaterialSchema(db:DatabaseSync){
  db.exec('ALTER TABLE finance_versions ADD COLUMN bom_fingerprint TEXT');
  const {table,col,fk,scope}=bomTables(db);
  table('materials',[col('catalog'),col('part'),col('unit')],['CHECK(catalog IS NOT NULL AND unit IS NOT NULL)','UNIQUE('+scope+',catalog,part)']);
  const common=[col('material'),col('condition'),col('period')],quoteScope='stable_key,material,condition,period';
  table('quotes',[...common,col('source'),col('series'),col('revision'),col('base_qty','baseQuantity'),col('valid_from','from'),col('valid_to','to')],[
    "CHECK(base_qty NOT GLOB '*[^0-9.]*' AND base_qty NOT GLOB '*.*.*' AND base_qty GLOB '[0-9]*' AND json_type(record,'$.revision')='integer' AND CAST(revision AS INTEGER)>0)",
    'CHECK(material IS NOT NULL AND condition IS NOT NULL AND period IS NOT NULL AND source IS NOT NULL AND base_qty IS NOT NULL AND CAST(base_qty AS REAL)>0 AND valid_from IS NOT NULL AND (valid_to IS NULL OR valid_to>=valid_from))',
    'UNIQUE('+scope+','+quoteScope+')','UNIQUE('+scope+',series,revision)',fk('material','bom_materials'),fk('period','periods'),fk('source','sources')]);
  table('selections',[...common,col('quote')],['CHECK(quote IS NOT NULL AND material IS NOT NULL AND condition IS NOT NULL AND period IS NOT NULL)',
    fk('quote,material,condition,period','bom_quotes',quoteScope),'UNIQUE('+scope+',material,condition,period)','UNIQUE('+scope+',stable_key,material,period)']);
  table('usages',[col('material'),col('parent','parentMaterial'),col('product'),col('market'),col('period'),col('selection'),col('source')],[
    'CHECK(material IS NOT NULL AND product IS NOT NULL AND period IS NOT NULL AND source IS NOT NULL)',fk('stable_key','inputs'),
    fk('material','bom_materials'),fk('parent','bom_materials'),fk('product','products'),fk('market','markets'),fk('period','periods'),fk('source','sources'),
    fk('selection,material,period','bom_selections','stable_key,material,period')]);
  db.exec('CREATE INDEX finance_usage_material ON finance_bom_usages(project_id,version_id,material)');
  db.exec(`CREATE TRIGGER finance_bom_fingerprint_guard BEFORE UPDATE OF bom_fingerprint ON finance_versions
    WHEN OLD.bom_fingerprint IS NOT NEW.bom_fingerprint AND (OLD.draft_access<>'shared' OR OLD.bom_fingerprint IS NOT NULL)
    BEGIN SELECT RAISE(ABORT,'Immutable migration evidence'); END;`);
  for(const op of ['INSERT','UPDATE']){
    db.exec(`CREATE TRIGGER bom_projected_price_${op} BEFORE ${op} ON finance_inputs
      WHEN NEW.metric_key='p08.part_price' AND EXISTS(SELECT 1 FROM finance_versions WHERE
        project_id=NEW.project_id AND id=NEW.version_id AND bom_fingerprint IS NOT NULL)
      BEGIN SELECT RAISE(ABORT,'Material prices are read-only quote projections'); END`);
  }
  db.exec(`CREATE TRIGGER bom_usage_period BEFORE INSERT ON finance_bom_usages WHEN NOT EXISTS (
      SELECT 1 FROM finance_inputs i LEFT JOIN finance_bom_selections s ON
        (s.project_id,s.version_id,s.stable_key)=(NEW.project_id,NEW.version_id,NEW.selection)
      LEFT JOIN finance_bom_quotes q ON (q.project_id,q.version_id,q.stable_key)=(s.project_id,s.version_id,s.quote)
      WHERE (i.project_id,i.version_id,i.stable_key)=(NEW.project_id,NEW.version_id,NEW.stable_key)
        AND i.metric_key='p08.part_quantity' AND i.product_key=NEW.product AND i.market_key IS NEW.market AND i.period_key=NEW.period
        AND (NEW.selection IS NULL OR (q.valid_from<=i.effective_from AND (q.valid_to IS NULL OR q.valid_to>=i.effective_to)))
    ) BEGIN SELECT RAISE(ABORT,'Usage outside selected quote validity or parent scope'); END;
    CREATE TRIGGER bom_usage_anchor BEFORE UPDATE ON finance_inputs WHEN EXISTS (
      SELECT 1 FROM finance_bom_usages WHERE (project_id,version_id,stable_key)=(OLD.project_id,OLD.version_id,OLD.stable_key)
    ) BEGIN SELECT RAISE(ABORT,'Replace material usage transactionally'); END;`);
}
export function createAssemblySchema(db:DatabaseSync){
  const {table,col,fk,scope}=bomTables(db);
  db.exec('ALTER TABLE finance_versions ADD COLUMN bom_assembly_version INTEGER CHECK(bom_assembly_version = 1)');
  table('revisions',[col('definition'),col('revision'),col('material'),col('base'),col('unit'),col('source')],[
    'CHECK(definition IS NOT NULL AND material IS NOT NULL AND source IS NOT NULL AND unit IS NOT NULL AND base IS NOT NULL AND CAST(base AS REAL)>0 AND CAST(revision AS INTEGER)>0)',
    'UNIQUE('+scope+',definition,revision)','UNIQUE('+scope+',stable_key,material)',fk('material','bom_materials'),fk('source','sources')]);
  const choice=[col('child'),col('mode'),col('condition')];
  table('positions',[col('owner'),col('slot'),col('material'),col('source'),...choice],[
    "CHECK(owner IS NOT NULL AND slot IS NOT NULL AND material IS NOT NULL AND source IS NOT NULL AND mode IS NOT NULL AND mode IN ('make','buy'))",
    'UNIQUE('+scope+',owner,slot)',fk('owner','bom_revisions'),fk('child,material','bom_revisions','stable_key,material'),fk('material','bom_materials'),fk('source','sources')]);
  table('bindings',[col('usage'),col('market'),...choice],[
    "CHECK(usage IS NOT NULL AND mode IS NOT NULL AND mode IN ('make','buy'))",fk('usage','bom_usages'),fk('market','markets'),fk('child','bom_revisions')]);
  db.exec(`CREATE UNIQUE INDEX finance_binding_scope ON finance_bom_bindings(project_id,version_id,usage,coalesce(market,''));
    CREATE INDEX finance_position_material ON finance_bom_positions(project_id,version_id,material);
    CREATE INDEX finance_position_child ON finance_bom_positions(project_id,version_id,child);
    CREATE INDEX finance_binding_child ON finance_bom_bindings(project_id,version_id,child);
    CREATE TRIGGER finance_binding_material BEFORE INSERT ON finance_bom_bindings WHEN NEW.child IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM finance_bom_usages u JOIN finance_bom_revisions r USING(project_id,version_id,material)
        WHERE (u.project_id,u.version_id,u.stable_key,r.stable_key)=(NEW.project_id,NEW.version_id,NEW.usage,NEW.child))
      BEGIN SELECT RAISE(ABORT,'Invalid bound assembly material'); END;`);
}
export function readMaterialBom(db:DatabaseSync,p:string,id:string,fingerprint:string,assemblyVersion?:number):MaterialBom{
  const records=(names:readonly string[])=>names.map(c=>[c,db.prepare('SELECT record FROM finance_bom_'+c+' WHERE project_id=? AND version_id=? ORDER BY stable_key').all(p,id).map(r=>JSON.parse(String(r.record)))]);
  const mappings=assemblyVersion?readAssemblyMappings(db,p,id):undefined;
  return {fingerprint,...Object.fromEntries(records(collections)),...(assemblyVersion?{assembly:{version:1,...(mappings?{mappings}:{}),...Object.fromEntries(records(assemblyCollections))}}:{})} as MaterialBom;
}
export function clearMaterialBom(db:DatabaseSync,p:string,id:string){
  for(const table of [...materialTables,...assemblyTables,...mappingTables].reverse())db.prepare('DELETE FROM '+table+' WHERE project_id=? AND version_id=?').run(p,id);
}
export function writeMaterialBom(db:DatabaseSync,p:string,id:string,bom:MaterialBom){
  db.prepare('UPDATE finance_versions SET bom_fingerprint=? WHERE project_id=? AND id=?').run(bom.fingerprint,p,id);
  db.prepare('UPDATE finance_versions SET bom_assembly_version=? WHERE project_id=? AND id=?').run(bom.assembly?.version??null,p,id);
  for(const c of [...collections,...assemblyCollections]){
    const insert=db.prepare('INSERT INTO finance_bom_'+c+'(project_id,version_id,stable_key,record) VALUES(?,?,?,?)');
    const rows=c==='revisions'||c==='positions'||c==='bindings'?bom.assembly?.[c]??[]:bom[c];
    for(const row of rows)insert.run(p,id,row.key,JSON.stringify(row));
  }
  if(bom.assembly?.mappings)writeAssemblyMappings(db,p,id,bom.assembly.mappings);
}
