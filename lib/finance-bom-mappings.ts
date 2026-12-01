import type {DatabaseSync} from 'node:sqlite';
import {invalid} from './contracts.ts';
import type {MaterialBom} from './finance-bom-model.ts';

export type HeaderMapping={key:string;system:string;client:string;category:string;bom:string;alternative:string;
  externalVersion:string|null;plant:string|null;usage:string|null;validFrom:string|null;validTo:string|null};
export type PositionMapping={key:string;owner:string;node:string};
export type BomMappings={headers:HeaderMapping[];nodes:PositionMapping[]};
export const mappingTables=['finance_bom_external_headers','finance_bom_external_nodes'];
const nonempty=(v:unknown)=>typeof v==='string'&&!!v.trim();
const triple=['system','client','part'] as const;
function externalKey(value:unknown){
  if(value==null)return null;
  if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3||
    !triple.every(k=>nonempty(value[k])))throw Error('Incomplete external material mapping '+JSON.stringify(value));
  return JSON.stringify(triple.map(k=>value[k]));
}
export function validateBomMappings(model:MaterialBom){
  const unique=new Set<string>();
  for(const m of model.materials){
    let key:string|null;
    try{key=externalKey(m.external);}catch(e){return invalid(m.key+' · '+(e as Error).message);}
    if(key&&unique.has(key))invalid('Duplicate external material '+key+' at '+m.key);
    if(key)unique.add(key);
  }
  const a=model.assembly,maps=a?.mappings;
  if(!maps)return;
  if(!Array.isArray(maps.headers)||!Array.isArray(maps.nodes)||!maps.headers.length||maps.headers.length+maps.nodes.length>50000)
    return invalid('Invalid assembly mapping set.');
  const revisions=new Set(a.revisions.map(r=>r.key)),positions=new Map(a.positions.map(p=>[p.key,p.owner]));
  const headers=new Set<string>(),nodes=new Set<string>();
  for(const h of maps.headers){
    const required=[h.system,h.client,h.category,h.bom,h.alternative],optional=[h.externalVersion,h.plant,h.usage,h.validFrom,h.validTo];
    const identity=JSON.stringify(['header',...required,h.externalVersion,h.plant,h.usage]);
    if(!revisions.has(h.key)||headers.has(h.key)||unique.has(identity)||!required.every(nonempty)||
      !optional.every(v=>v===null||nonempty(v))||h.validFrom&&h.validTo&&h.validTo<h.validFrom)invalid('Invalid or conflicting external header '+h.key);
    unique.add(identity);headers.add(h.key);
  }
  for(const p of maps.nodes){
    const identity=JSON.stringify(['node',p.owner,p.node]);
    if(!headers.has(p.owner)||positions.get(p.key)!==p.owner||!nonempty(p.node)||unique.has(identity)||nodes.has(p.key))
      invalid('Invalid or conflicting external position '+p.owner+' / '+p.key);
    unique.add(identity);nodes.add(p.key);
  }
  for(const rows of [maps.headers,maps.nodes])rows.sort((a,b)=>a.key<b.key?-1:1);
}

/** Run before DDL, including when upgrading a database with historical frozen records. */
export function preflightMaterialMappings(db:DatabaseSync){
  const seen=new Map<string,string>(),errors:string[]=[];
  for(const row of db.prepare('SELECT project_id,version_id,stable_key,record FROM finance_bom_materials ORDER BY project_id,version_id,stable_key').iterate()){
    const scope=[row.project_id,row.version_id],path=[...scope,row.stable_key].join('/');
    try{
      const external=externalKey(JSON.parse(String(row.record)).external);
      if(external===null)continue;
      const key=JSON.stringify([...scope,external]),first=seen.get(key);
      if(first)errors.push(path+' duplicates '+first+' '+external);else seen.set(key,path);
    }catch(e){errors.push(path+' '+(e as Error).message);}
  }
  if(errors.length)throw Error('External mapping preflight: '+errors.join('\n'));
}
export function createMappingSchema(db:DatabaseSync){
  preflightMaterialMappings(db);
  const scope='project_id,version_id';
  const json=(field:string,record='record')=>"json_extract("+record+",'$.external."+field+"')";
  db.exec('CREATE UNIQUE INDEX finance_external_material_identity ON finance_bom_materials('+scope+','+triple.map(k=>json(k)).join(',')+')');
  const isText=(k:string)=>"json_type(NEW.record,'$.external."+k+"') IS 'text' AND length(trim("+json(k,'NEW.record')+'))>0';
  db.exec(`CREATE TRIGGER finance_external_material_check BEFORE INSERT ON finance_bom_materials
    WHEN coalesce(json_type(NEW.record,'$.external'),'null')<>'null' AND NOT (
      json_type(NEW.record,'$.external')='object' AND (SELECT count(*) FROM json_each(NEW.record,'$.external'))=3 AND ${triple.map(isText).join(' AND ')})
    BEGIN SELECT RAISE(ABORT,'Incomplete external material identity'); END;
    CREATE UNIQUE INDEX finance_position_owner_key ON finance_bom_positions(project_id,version_id,owner,stable_key);
    CREATE TABLE finance_bom_external_headers(
      project_id TEXT NOT NULL,version_id TEXT NOT NULL,revision_id TEXT NOT NULL,
      system_id TEXT NOT NULL,client TEXT NOT NULL,category TEXT NOT NULL,bom_no TEXT NOT NULL,alternative TEXT NOT NULL,
      external_version TEXT,plant TEXT,usage TEXT,valid_from TEXT,valid_to TEXT,
      PRIMARY KEY(project_id,version_id,revision_id),
      FOREIGN KEY(project_id,version_id,revision_id) REFERENCES finance_bom_revisions(project_id,version_id,stable_key),
      CHECK(valid_from IS NULL OR valid_to IS NULL OR valid_to>=valid_from),
      CHECK(${['system_id','client','category','bom_no','alternative'].map(k=>'length(trim('+k+'))>0').join(' AND ')}),
      CHECK(${['external_version','plant','usage','valid_from','valid_to'].map(k=>'('+k+' IS NULL OR length(trim('+k+'))>0)').join(' AND ')}));
    CREATE UNIQUE INDEX finance_external_header_identity ON finance_bom_external_headers(project_id,version_id,
      system_id,client,category,bom_no,alternative,coalesce(external_version,''),coalesce(plant,''),coalesce(usage,''));
    CREATE TABLE finance_bom_external_nodes(
      project_id TEXT NOT NULL,version_id TEXT NOT NULL,revision_id TEXT NOT NULL,position_id TEXT NOT NULL,external_node TEXT NOT NULL CHECK(length(trim(external_node))>0),
      PRIMARY KEY(project_id,version_id,revision_id,position_id),UNIQUE(project_id,version_id,revision_id,external_node),
      FOREIGN KEY(project_id,version_id,revision_id,position_id) REFERENCES finance_bom_positions(project_id,version_id,owner,stable_key),
      FOREIGN KEY(project_id,version_id,revision_id) REFERENCES finance_bom_external_headers(project_id,version_id,revision_id));
    CREATE VIEW finance_external_material_v1 AS SELECT project_id,version_id AS case_version_id,stable_key AS material_id,
      ${json('system')} AS system_id,${json('client')} AS client,${json('part')} AS external_material_no FROM finance_bom_materials;
    CREATE VIEW finance_external_header_v1 AS SELECT r.project_id,r.version_id AS case_version_id,r.stable_key AS revision_id,r.definition AS definition_id,
      r.material AS parent_material_id,r.base AS base_yield,r.unit AS base_unit,
      h.system_id,h.client,h.category,h.bom_no,h.alternative,h.external_version,h.plant,h.usage,h.valid_from,h.valid_to
      FROM finance_bom_revisions r LEFT JOIN finance_bom_external_headers h ON (r.project_id,r.version_id,r.stable_key)=(h.project_id,h.version_id,h.revision_id);
    CREATE VIEW finance_external_position_v1 AS
      WITH RECURSIVE scopes(project_id,version_id,root_usage,product,market,period,revision_id) AS (
        SELECT u.project_id,u.version_id,u.stable_key,u.product,m.stable_key,u.period,b.child
        FROM finance_bom_usages u LEFT JOIN finance_markets m ON (m.project_id,m.version_id)=(u.project_id,u.version_id)
          AND (u.market=m.stable_key OR u.market IS NULL AND coalesce(json_extract(m.metadata_json,'$.productKey'),u.product)=u.product)
        JOIN finance_bom_bindings b ON (b.project_id,b.version_id,b.usage)=(u.project_id,u.version_id,u.stable_key)
          AND (b.market IS m.stable_key OR b.market IS NULL AND NOT EXISTS(SELECT 1 FROM finance_bom_bindings x
            WHERE (x.project_id,x.version_id,x.usage,x.market)=(u.project_id,u.version_id,u.stable_key,m.stable_key)))
        WHERE b.child IS NOT NULL
        UNION
        SELECT s.project_id,s.version_id,s.root_usage,s.product,s.market,s.period,p.child FROM scopes s JOIN finance_bom_positions p
          ON (p.project_id,p.version_id,p.owner)=(s.project_id,s.version_id,s.revision_id) WHERE p.child IS NOT NULL
      )
      SELECT p.project_id,p.version_id AS case_version_id,p.owner AS revision_id,p.stable_key AS position_id,p.slot,
        r.material AS parent_material_id,p.material AS child_material_id,r.base AS base_yield,r.unit AS base_unit,
        json_extract(p.record,'$.quantity') AS quantity,json_extract(p.record,'$.unit') AS unit,json_extract(p.record,'$.order') AS display_order,
        p.mode,p.child AS child_revision_id,s.root_usage,s.product,s.market,s.period,h.system_id,h.client,h.category,h.bom_no,h.alternative,
        n.external_node,n.position_id IS NOT NULL AS mapped
      FROM finance_bom_positions p JOIN finance_bom_revisions r ON (r.project_id,r.version_id,r.stable_key)=(p.project_id,p.version_id,p.owner)
      LEFT JOIN scopes s ON (p.project_id,p.version_id,p.owner)=(s.project_id,s.version_id,s.revision_id)
      LEFT JOIN finance_bom_external_headers h ON (p.project_id,p.version_id,p.owner)=(h.project_id,h.version_id,h.revision_id)
      LEFT JOIN finance_bom_external_nodes n ON (p.project_id,p.version_id,p.owner,p.stable_key)=(n.project_id,n.version_id,n.revision_id,n.position_id);`);
  for(const table of mappingTables){
    for(const action of ['INSERT','DELETE']){
      const row=action==='INSERT'?'NEW':'OLD';
      db.exec(`CREATE TRIGGER ${table}_${action} BEFORE ${action} ON ${table} WHEN NOT EXISTS(SELECT 1 FROM finance_versions
        WHERE project_id=${row}.project_id AND id=${row}.version_id AND status='draft' AND draft_access='shared')
        BEGIN SELECT RAISE(ABORT,'Read-only Case'); END;`);
    }
    db.exec(`CREATE TRIGGER ${table}_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'Replace Case records transactionally'); END`);
  }
}

export function writeAssemblyMappings(db:DatabaseSync,p:string,id:string,maps:BomMappings){
  const h=db.prepare('INSERT INTO finance_bom_external_headers VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const r of maps.headers)h.run(p,id,r.key,r.system,r.client,r.category,r.bom,r.alternative,r.externalVersion,r.plant,r.usage,r.validFrom,r.validTo);
  const n=db.prepare('INSERT INTO finance_bom_external_nodes VALUES(?,?,?,?,?)');
  for(const r of maps.nodes)n.run(p,id,r.owner,r.key,r.node);
}
export function readAssemblyMappings(db:DatabaseSync,p:string,id:string):BomMappings|undefined{
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='finance_bom_external_headers'").get())return;
  const query=(sql:string)=>db.prepare(sql+' WHERE project_id=? AND version_id=? ORDER BY key').all(p,id);
  const headers=query('SELECT revision_id AS key,system_id AS system,client,category,bom_no AS bom,alternative,external_version AS externalVersion,plant,usage,valid_from AS validFrom,valid_to AS validTo FROM finance_bom_external_headers') as HeaderMapping[];
  if(!headers.length)return;
  const nodes=query('SELECT position_id AS key,revision_id AS owner,external_node AS node FROM finance_bom_external_nodes') as PositionMapping[];
  return {headers,nodes};
}

/** Local maintenance API. Rows are scoped by the draft selected by the caller. */
export function applyOfflineMappings(model:MaterialBom,records:unknown){
  if(!Array.isArray(records)||!records.length||records.length>50000)return invalid('Supply a nonempty local mapping batch.');
  for(const row of records){
    if(!row||Object.keys(row).sort().join(',')!=='external,key,kind'||typeof row.key!=='string')return invalid('Invalid mapping row.');
    const value=row.external;
    if(row.kind==='material'){
      const material=model.materials.find(m=>m.key===row.key);
      if(!material)return invalid('Unknown Case material '+row.key);
      material.external=value;
      continue;
    }
    const a=model.assembly;
    if(!a)return invalid('Assembly mapping requires a local revision.');
    const maps=a.mappings??={headers:[],nodes:[]};
    if(row.kind==='header'){
      if(!a.revisions.some(r=>r.key===row.key))return invalid('Unknown Case header '+row.key);
      maps.headers=maps.headers.filter(h=>h.key!==row.key);
      if(value!==null){
        const fields=['system','client','category','bom','alternative','externalVersion','plant','usage','validFrom','validTo'];
        if(!value||Object.keys(value).some(k=>!fields.includes(k)))return invalid('Unknown header mapping field.');
        maps.headers.push({key:row.key,...Object.fromEntries(fields.map(k=>[k,value[k]??null]))} as HeaderMapping);
      }
    }else if(row.kind==='position'){
      const position=a.positions.find(p=>p.key===row.key);
      if(!position)return invalid('Unknown Case position '+row.key);
      maps.nodes=maps.nodes.filter(n=>n.key!==row.key);
      if(value!==null){
        if(!value||Object.keys(value).sort().join(',')!=='node,owner'||value.owner!==position.owner)return invalid('Wrong mapped header for '+row.key);
        maps.nodes.push({key:row.key,owner:position.owner,node:value.node});
      }
    }else return invalid('Unknown external mapping target.');
  }
  if(model.assembly?.mappings&&!model.assembly.mappings.headers.length&&!model.assembly.mappings.nodes.length)delete model.assembly.mappings;
  validateBomMappings(model);
}
