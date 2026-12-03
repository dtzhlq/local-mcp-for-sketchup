import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { compileModelAccessibilityTask } from '../src/model-accessibility-tasks.mjs';
import { buildYfRecipe } from '../src/traditional-timber/yf-recipe.mjs';
import { hallLayout } from '../src/traditional-timber/frame.mjs';
import { subsidiaryLayout } from '../src/traditional-timber/subsidiary.mjs';
import { roofSurfaceLayout } from '../src/traditional-timber/roof.mjs';
import { YF_PARAMETER_RULES, yfRuleBinding, resolveYfParameters, yfUnits, defaultYfBayLayout } from '../src/traditional-timber/yf-rules.mjs';
import { genericProposalForObservedRoot } from '../src/traditional-timber/native-generic-edit.mjs';
import { validateNativeProcedureOperation } from '../src/native-procedures.mjs';
import { YF_NATIVE_ROOT, reviewYfBayParameters, attachYfSourceToCreation, nativeYfSupported, YF_NATIVE_FAMILIES, YF_NATIVE_SECTIONS } from '../src/traditional-timber/native-yf-dian.mjs';
const exec = promisify(execFile);
{
  const design=resolveYfParameters({chi_mm:300});
  const units=yfUnits(design), main=hallLayout(design,units);
  const ids=defaultYfBayLayout();
  assert.deepEqual(main.bayIds,ids.bay_ids);
  assert.deepEqual(main.stationIds,ids.station_ids);
  assert.equal(main.middleBayId,'2');
  assert.deepEqual(main.widths,[5400,5400,8100,5400,5400]);
  const wing=resolveYfParameters({...design,wing_lift_fen:0,rafter_spacing_chi:1.4,subsidiary_rafter_spacing_chi:1.1});
  for(const subsidiary of [false,true]) {
    const layout=subsidiary?subsidiaryLayout(design,units,main):main;
    const before=roofSurfaceLayout(units,layout,{subsidiary,parameters:design});
    const after=roofSurfaceLayout(units,layout,{subsidiary,parameters:wing});
    assert.equal(before.spacing,300*(subsidiary?0.875:0.925));
    assert.equal(after.spacing,300*(subsidiary?1.1:1.4));
    const corner=layout.ridgeHalf+before.outer;
    const z=roof=>roof.localPoint(corner,roof.outer)[2];
    assert(Math.abs(z(before)-z(after)-9.5*(subsidiary?units.subsidiary_fen:units.fen))<1e-8);
    assert.deepEqual(before.localPoint(0,layout.ey),after.localPoint(0,layout.ey));
  }
}
// The second host-aware preflight checks the original server-generated graph.
const brief = {version:1,kind:'traditional_timber',id:'cache-yf',units:'mm',parameters:{chi_mm:300,tile_detail:'surface'},placement:{origin_mm:[0,0,0]}};
{
  const initial = compileModelAccessibilityTask(brief);
  const checked = compileModelAccessibilityTask(brief,{},initial.preflight);
  assert.equal(checked.bundle,initial.bundle);
  assert.equal(checked.inputs.code,initial.inputs.code);
  assert.throws(()=>compileModelAccessibilityTask(brief,{availableOperations:[]},initial.preflight),/preflight failed/);
  assert.throws(()=>compileModelAccessibilityTask(brief,{existingIds:[brief.id]},initial.preflight),/preflight failed/);
  const changed = compileModelAccessibilityTask({...brief,parameters:{...brief.parameters,chi_mm:315}},{},initial.preflight);
  assert.notEqual(changed.bundle,initial.bundle);
}
const task={kind:'traditional_timber', id:'qa-dian', parameters:{chi_mm:300,tile_detail:'surface'}};
const baseline = buildYfRecipe({...task,memberEdits:{}});
const wider = buildYfRecipe({...task,parameters:{...task.parameters,middle_bay_chi:28},memberEdits:{}});
const changed = buildYfRecipe({...task,parameters:{...task.parameters,chi_mm:330},memberEdits:{}});
const compiled={inputs:{code:JSON.stringify({operations:[{op:'component_definition',name:'PG2_'+task.id}]})},
  preflight:{},bundle:{provenance:baseline.provenance,part_graph:{parts:baseline.parts}}};
const caps={native_procedures:{api_available:true,registered_families:YF_NATIVE_FAMILIES.map(id=>({id,version:1}))}};
assert(nativeYfSupported(caps,task));
assert(!nativeYfSupported(caps,{kind:'traditional_assembly'}));
assert(!nativeYfSupported({native_procedures:{...caps.native_procedures,registered_families:[]}},task));
attachYfSourceToCreation(compiled,task);
const metadata=JSON.parse(compiled.inputs.code).operations[0].native_yf_dian;
assert.deepEqual(metadata.rule_binding,yfRuleBinding());
assert.equal(metadata.rendering_version,baseline.provenance.rendering_version);
assert.equal(compiled.preflight.native_procedure.assemblies.length,7);
{
  const id=task.id, frame=id+'-frame', enclosure=id+'-enclosure';
  const window={path:[enclosure,id+'-front-opening-0'],parameters:{bars:9}};
  const bracket={path:[frame,id+'-main-column-5-1-bracket'],parameters:{cai_fen_mm:18}};
  const native={procedure_type:'alma.timber.yf_dian.hall',parameters:baseline.parameters,
    yf_bay_edit:{source_id:id,rows:[window,bracket],implicit_rows:[window,bracket],from_pairs:2,applied_actions:[]}};
  const reduced={side_bay_pairs:1};
  assert.throws(()=>reviewYfBayParameters(native,reduced),error=>error.code==='OPERATION_NOT_ALLOWED' &&
    error.details.yf_bay_change.conflicts.map(r=>r.path.at(-1)).sort().join() === [window,bracket].map(r=>r.path.at(-1)).sort().join());
  const moves=[{...window,action:'relocate',to:[enclosure,id+'-front-opening-1']},{...bracket,action:'remove'}];
  const resolved=reviewYfBayParameters(native,{...reduced,bay_change_actions:JSON.stringify(moves)});
  assert.deepEqual(resolved.removed_bays,['0','4']);assert.deepEqual(resolved.resolved,moves);
  assert.deepEqual(resolved.retained,[{path:moves[0].to,parameters:{bars:9}}]);
  assert.deepEqual(defaultYfBayLayout(3).bay_ids,['west3','0','1','2','3','4','east3']);
}
// An Agent member delta follows a native window edit, then a second Agent resizes the same hall.
const memberReplay = (() => {
  const root = 'pid:746498', id = task.id;
  const window = {path:[id+'-enclosure',id+'-front-opening-0'],parameters:{bars:9}};
  const beam = {path:[id+'-frame',id+'-mingfu-1-long-placed'],parameters:{section_height_mm:810}};
  const bracket = {path:[id+'-frame',id+'-main-column-1-1-bracket'],parameters:{cai_fen_mm:18}};
  const otherBracket = {...bracket,path:[id+'-frame',id+'-main-column-5-1-bracket']};
  const source = {task,rule_binding:yfRuleBinding(),rendering_version:baseline.provenance.rendering_version};
  const record = {entries:[{target:{entity_path:root},source}]};
  const initial = {...baseline.parameters,member_overrides:JSON.stringify([window,beam]),bay_change_actions:'[]'};
  function plan(parameters,changes) {
    const native = {procedure_type:YF_NATIVE_ROOT, parameters, yf_bay_edit:{source_id:id,rule_binding:yfRuleBinding(),
      from_pairs:2,rows:JSON.parse(parameters.member_overrides),implicit_rows:[],applied_actions:[]}};
    const adoption = {recursive_index:[{entity_path:root,persistent_id:root.slice(4),native_procedure:native}]};
    const request = {scope:'single',targets:[{entity_path:root}],changes};
    const [operation] = genericProposalForObservedRoot(record,request,adoption,YF_NATIVE_ROOT).operations;
    assert.equal(operation.entity_path,root);
    validateNativeProcedureOperation(operation);
    return operation.parameters;
  }
  const edit = plan(initial,{member_patches:[{...beam,parameters:{section_width_mm:520}},bracket,otherBracket]});
  const expected = [window,{...beam,parameters:{section_height_mm:810,section_width_mm:520}},bracket,otherBracket];
  assert.deepEqual(JSON.parse(edit.member_overrides),expected);
  assert.deepEqual(JSON.parse(initial.member_overrides),[window,beam]);
  const after = {...initial,...edit};
  const resize = plan(after,{middle_bay_chi:28});
  assert.deepEqual(resize,{middle_bay_chi:28});
  assert.deepEqual(JSON.parse(({...after,...resize}).member_overrides),expected);
  assert.deepEqual(plan(after,{member_patches:[{...window,parameters:{bars:11}}],middle_bay_chi:29}),
    {middle_bay_chi:29,member_overrides:JSON.stringify([{...window,parameters:{bars:11}},...expected.slice(1)])});
  const errorCode = error => error.code==='INVALID_ARGUMENT';
  for (const row of [{...beam,path:[id+'-frame',id+'-mingfu-1-long']},{...beam,parameters:{bars:4}},
      {...window,parameters:{bars:129}},{...window,parameters:{bars:3.5}}]) {
    assert.throws(()=>plan(after,{member_patches:[row]}),errorCode);
  }
  assert.throws(()=>plan(after,{member_patches:[]}),errorCode);
  assert.throws(()=>plan(after,{member_overrides:'[]'}),errorCode);
  // Low-level raw writes keep their prior full-replacement behavior.
  const raw = {member_overrides:'[]',side_bay_pairs:1};
  validateNativeProcedureOperation({op:'native_procedure_update',instance_policy:'single',entity_path:root,
    procedure_type:YF_NATIVE_ROOT,parameters:raw});
  const inventory = {from_pairs:2,source_id:id,rows:expected,implicit_rows:[],applied_actions:[]};
  const native = {procedure_type:YF_NATIVE_ROOT,parameters:after,yf_bay_edit:inventory};
  assert.deepEqual(reviewYfBayParameters(native,raw).retained,[]);
  assert.throws(()=>reviewYfBayParameters(native,{side_bay_pairs:1}),error=>
    error.details?.yf_bay_change?.conflicts.some(row=>row.path.at(-1)===window.path.at(-1) && row.parameters.bars===9));
  return {member_edit:edit,width_edit:resize};
})();
const proposed = {
  'qa-dian-main-column-0--1': {column_diameter_mm:850},
  'qa-dian-mingfu-1-long': {section_width_mm:520,section_height_mm:810},
  'qa-dian-main-column-bracket': {cai_fen_mm:18},
  'qa-dian-front-window': {bars:9},
  'qa-dian-main-ridge': {ridge_width_mm:400,ridge_course_height_mm:35}
};
const local=buildYfRecipe({...task,memberEdits:proposed});
function extents(part) {
  const coords=part.shape.parameters.vertices;
  return [0,1,2].map(axis=>[Math.min(...coords.map(p=>p[axis])),Math.max(...coords.map(p=>p[axis]))]);
}
const localParts = new Map(local.parts.map(p=>[p.id,p]));
const baseParts = new Map(baseline.parts.map(p=>[p.id,p]));
const barsOf=part=>part.assembly.children.filter(i=>i.instance_id?.includes('-mullion-'));
const localBars=barsOf(localParts.get('qa-dian-front-window')),originalBars=barsOf(baseParts.get('qa-dian-front-window'));
assert.equal(localBars.length,9);
assert.equal(originalBars.length,25);
assert.deepEqual(localBars[0].origin,originalBars[0].origin);
const millimetres=placement=>placement.origin;
assert(millimetres(localBars.at(-1)) && millimetres(originalBars.at(-1)));
assert(Math.abs(millimetres(localBars.at(-1))[0]-millimetres(originalBars.at(-1))[0])<1e-6);
const topOffset=local.anchors['main-ridge-top'][2]-baseline.anchors['main-ridge-top'][2];
assert(topOffset>0 && Number.isInteger(topOffset/(35-27)));
assert.notDeepEqual(localParts.get('qa-dian-main-ridge'),baseParts.get('qa-dian-main-ridge'));
assert.deepEqual(localParts.get('qa-dian-front-door'),baseParts.get('qa-dian-front-door'));
const body = localParts.get('qa-dian-main-column-0--1-shaft-geometry').shape.parameters.vertices.slice(0,20);
assert(Math.abs(Math.max(...body.map(v=>v[0]))-Math.min(...body.map(v=>v[0]))-850)<1e-8);
const moon=extents(localParts.get('qa-dian-mingfu-1-long-geometry'));
assert(Math.abs(moon[1][1]-moon[1][0]-520)<1e-8);
assert(Math.abs(moon[2][1]-moon[2][0]-810)<1e-8);
const dou='qa-dian-main-column-bracket-jiaohu-body-geometry';
const douBase=extents(baseParts.get(dou)),douLocal=extents(localParts.get(dou));
for(let i=0;i<3;i++)assert(Math.abs((douLocal[i][1]-douLocal[i][0])/(douBase[i][1]-douBase[i][0])-18/16.5)<1e-8);
assert.deepEqual(localParts.get('qa-dian-main-column-1--1-shaft-geometry'),baseParts.get('qa-dian-main-column-1--1-shaft-geometry'));
// Keep the original detailed tile meshes and their original placement
// transforms. The two test files omit unrelated roof branches to limit memory.
function originalTileSample(chi_mm) {
  const detailed=buildYfRecipe({id:'tile',parameters:{chi_mm,tile_detail:'detailed'}});
  const parts=new Map(detailed.parts.map(p=>[p.id,p]));
  const slope=parts.get('tile-main-roof-north');
  const tiles=slope.assembly.children.filter(edge=>parts.get(edge.part_id).role==='pan_tile').slice(0,2);
  assert.equal(tiles.length,2);
  const kept=new Map();
  function include(id) {
    if (kept.has(id)) return;
    const part=parts.get(id);
    kept.set(id,part);
    for(const edge of part.assembly?.children || []) include(edge.part_id);
  }
  for(const tile of tiles) include(tile.part_id);
  kept.set(slope.id,{...slope,assembly:{children:tiles}});
  return {root_id:slope.id,parts:[...kept.values()]};
}
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yf-native-'));
try {
  await Promise.all([['baseline',baseline],['wider',wider],['changed',changed],['local',local],['contract',{metadata,member_replay:memberReplay,families:YF_NATIVE_FAMILIES,fields:YF_PARAMETER_RULES,sections:YF_NATIVE_SECTIONS}]].map(([name,value])=>fs.writeFile(path.join(dir,name+'.json'),JSON.stringify(value))));
  for (const chi of [300,330]) await fs.writeFile(path.join(dir,'detailed-'+chi+'.json'),JSON.stringify(originalTileSample(chi)));
  const {stdout}=await exec('ruby',['test/ruby/yf_dian_rule_probe.rb',dir],{timeout:90000,maxBuffer:1024*1024});
  const report=JSON.parse(stdout);
  assert.equal(report.assemblies,7);
  assert.equal(report.attached_definitions,compiled.preflight.native_procedure.semantic_definitions);
  assert(report.attached_definitions>1000);
  console.log(JSON.stringify(report));
} finally { await fs.rm(dir,{recursive:true,force:true}); }
