// Fast, offline readback of the original rule geometry and occurrence patches.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {calculateTimberRecipe} from '../src/traditional-timber/native-rule-worker.mjs';
import {YF_NATIVE_ROOT,yfNativeRootChange} from '../src/traditional-timber/native-yf-dian.mjs';
import {yfRuleBinding,resolveYfParameters} from '../src/traditional-timber/yf-rules.mjs';
import {matrixFromTransform,multiplyMatrices,transformPoint,translationMatrix} from '../src/geometry-matrix.mjs';

const started=performance.now();
const ruby=(name,args=[],input='')=>{
  const file=fileURLToPath(new URL('./ruby/'+name,import.meta.url));
  const r=spawnSync('ruby',[file,...args],{input,encoding:'utf8',maxBuffer:4*1024*1024});
  assert.equal(r.status,0,r.stderr+r.stdout);
  return r.stdout;
};
const small=ruby('timber_procedures_test.rb',['-n','test_quick_two_windows_and_two_bearings']);
assert.match(small,/1 runs?, \d+ assertions, 0 failures, 0 errors, 0 skips/);
const id='feedback',kind='traditional_timber',rule_binding=yfRuleBinding();
const enclosure=id+'-enclosure',frame=id+'-frame';
const opening=n=>id+'-front-opening-'+n,beam=n=>id+'-mingfu-'+n+'-long-placed';
const bracket=n=>id+'-main-column-'+n+'-1-bracket';
const west={path:[enclosure,opening(0)],parameters:{bars:9}};
const beamEdit={path:[frame,beam(1)],parameters:{section_width_mm:520,section_height_mm:810}};
const edits=[beamEdit,...[1,5].map(n=>({path:[frame,bracket(n)],parameters:{cai_fen_mm:18}}))];
const source={task:{kind,id},rule_binding};
const edgeName=edge=>edge.instance_id??edge.part_id;
const near=(a,b,label)=>assert.ok(Math.abs(a-b)<0.01,label+' '+a+' / '+b);
const design=resolveYfParameters({chi_mm:300,tile_detail:'surface'});
let native={procedure_type:YF_NATIVE_ROOT,parameters:{...design,member_overrides:'[]',bay_change_actions:'[]'},
  yf_bay_edit:{source_id:id,rule_binding,from_pairs:2,rows:[],implicit_rows:[],applied_actions:[]}};
const plan=request=>yfNativeRootChange(source,native,request);
const calculate=(params,memberEdits={},bayReview)=>calculateTimberRecipe({id,kind,parameters:params,yf_member_edits:memberEdits,
  ...(bayReview?{yf_bay_edit:bayReview}:{})});
const graph=recipe=>new Map(recipe.parts.map(part=>[part.id,part]));
const children=part=>part.assembly.children;
function memberSlice(parts, keys) {
  const kept=new Map();
  function copy(id) {
    if(kept.has(id)) return;
    const part=parts.get(id);
    kept.set(id,part);
    for(const edge of part.assembly?.children??[]) copy(edge.part_id);
  }
  const trim=(group,selected)=>{
    const part=parts.get(group),edges=children(part).filter(edge=>selected.includes(edgeName(edge)));
    assert.equal(edges.length,selected.length,group);
    kept.set(group,{...part,assembly:{children:edges}});
    return edges;
  };
  trim(id,[frame,enclosure]);
  for(const [parent,names] of keys) for(const edge of trim(parent,names)) copy(edge.part_id);
  return {root_id:id,parts:[...kept.values()]};
}
const scenarios=[],expected=[],measurements=[];
let previousDesign,previousRecipe;
function inspect(name,parameters,rows,bars,beamSize,bayReview) {
  let raw;
  if (bayReview) {
    raw=calculate(parameters,{},bayReview);
    assert.deepEqual(raw.yf_bay_preview.conflicts,[],name+' must regenerate after the last topology decision');
    assert.deepEqual(raw.yf_bay_preview.retained,rows,name+' must apply the reviewed local values');
  } else {
    if (previousDesign!==parameters) {
      previousRecipe=calculate(parameters);
      previousDesign=parameters;
    }
    raw=previousRecipe;
  }
  const parts=graph(raw);
  const windows=Object.keys(bars), selectedBeam=rows.find(row=>row.parameters.section_width_mm)?.path[1]??beam(2);
  const keys=[[enclosure,windows],[frame,[selectedBeam,bracket(1)]]];
  const subset=memberSlice(parts,keys);
  const selected=[], dimensions={};
  for(const row of rows) {
    if(!keys.some(([group,names])=>group===row.path[0] && names.includes(row.path[1]))) continue;
    const placement=children(parts.get(row.path[0])).find(edge=>edgeName(edge)===row.path[1]);
    dimensions[placement.part_id]=row.parameters;
    selected.push(row);
  }
  const edited=selected.length?memberSlice(graph(calculate(parameters,dimensions)),keys):subset;
  scenarios.push({name,parameters,original:subset,edited,dimensions,rows:selected,structural:!!bayReview});
  // The same retained station becomes a corner of the three-bay hall.
  const footParts=parameters.side_bay_pairs===1?28:24;
  expected.push({stage:name,windows:bars,beam_mm:beamSize,
    bracket_foot_mm:footParts*(rows.some(r=>r.path[1]===bracket(1))?18:16.5),default_bracket_foot_mm:footParts*16.5});
  // Measure two column-head/seat contacts on each side of the actual middle bay.
  const frames=children(parts.get(frame));
  function endCenter(coords,top){
    const z=Math[top?'max':'min'](...coords.map(p=>p[2]));
    const end=coords.filter(p=>Math.abs(p[2]-z)<0.01);
    return [0,1].map(axis=>(Math.min(...end.map(p=>p[axis]))+Math.max(...end.map(p=>p[axis])))/2).concat(z);
  }
  const supports=[2,3].map(n=>{
    const col=id+'-main-column-'+n+'-1', seatEdge=frames.find(e=>edgeName(e)===bracket(n));
    const seat=parts.get(seatEdge.part_id),ludou=children(seat).find(e=>edgeName(e).endsWith('-ludou'));
    const body=children(parts.get(ludou.part_id)).find(e=>edgeName(e).endsWith('-body'));
    function mesh(partId) {
      const p=parts.get(partId);
      return parts.get(children(p)[0].part_id).shape.parameters.vertices;
    }
    function placed(vertices,edges) {
      return edges.reduceRight((points,e)=>{const m=multiplyMatrices(translationMatrix(e.origin??[0,0,0]),matrixFromTransform(e.transform));
        return points.map(point=>transformPoint(m,point));},vertices);
    }
    const columnEdge=frames.find(e=>edgeName(e)===col),shaft=children(parts.get(columnEdge.part_id)).find(e=>edgeName(e).endsWith('-shaft'));
    const points=placed(mesh(shaft.part_id),[columnEdge,shaft]);
    const top=endCenter(points,true),bottom=endCenter(placed(mesh(body.part_id),[seatEdge,ludou,body]),false);
    return {foot:endCenter(points,false)[0],gap_mm:Math.hypot(...top.map((v,i)=>v-bottom[i]))};
  });
  const span=supports[1].foot-supports[0].foot;
  near(span,parameters.middle_bay_chi*parameters.chi_mm,name+' measured central bay');
  for(const seat of supports) near(seat.gap_mm,0,name+' physical bearing');
  // Count north-slope members and measure tile placements and actual corner solids.
  const roof={};
  for(const kind of ['main','subsidiary']) {
    const prefix=id+'-'+kind, slope=children(parts.get(prefix+'-roof-north'));
    const end=slope.filter(e=>edgeName(e).includes('-tile-end-')).map(e=>e.origin[0]).sort((a,b)=>a-b);
    const pairs=end.slice(1).map((v,i)=>[end[i],v]).sort(([a,b],[c,d])=>Math.abs(a+b)-Math.abs(c+d));
    const block=parts.get(prefix+'-shengtou-1-1-geometry').shape.parameters;
    roof[kind]={rafter_segments:slope.filter(e=>edgeName(e).includes('-rafter-')).length,tile_ends:end.length,
      pitch_mm:pairs[0][1]-pairs[0][0],corner_top_mm:block.origin[2]+block.size[2]};
    near(roof[kind].pitch_mm,parameters.tile_pitch_chi*parameters.chi_mm,kind+' tile pitch');
  }
  const doors=children(parts.get(enclosure)).filter(e=>edgeName(e).includes('-front-opening-')).sort((a,b)=>a.origin[0]-b.origin[0]);
  assert.equal(doors.length,parameters.side_bay_pairs*2+1);
  assert.equal(edgeName(doors[parameters.side_bay_pairs]),opening(2));
  near(doors[parameters.side_bay_pairs].origin[0],0,'central door axis');
  doors.forEach((e,i)=>near(e.origin[0],-doors.at(-1-i).origin[0],'symmetric station'));
  measurements.push({name,span_mm:span,support_gaps_mm:supports.map(s=>s.gap_mm),roof});
}

const full=(a,b)=>({[opening(0)]:a,[opening(1)]:b});
const panels=(...rows)=>{native.parameters.member_overrides=JSON.stringify(rows);native.yf_bay_edit.rows=rows;};
const section=[520,810], standard=[412.5,693];
inspect('baseline',design,[],full(25,25),standard);
panels(west);
inspect('west window',design,[west],full(9,25),standard);
const framePlan=plan({changes:{member_patches:edits}});
const rows=JSON.parse(framePlan.patch.member_overrides);
assert.deepEqual(rows,[west,...edits]);
panels(...rows);
inspect('frame edit',design,rows,full(9,25),section);
const widthPlan=plan({changes:{middle_bay_chi:28}});
assert.deepEqual(widthPlan.patch,{middle_bay_chi:28});
const wider={...design,...widthPlan.patch};Object.assign(native.parameters,widthPlan.patch);
inspect('resize',wider,rows,full(9,25),section);
const remove={operation:'remove_bay_pair'};
assert.throws(()=>plan({structure_change:remove}),error=>{
  assert.deepEqual(error.details.yf_bay_change.conflicts.map(r=>[r.path,r.parameters]),[west,beamEdit,edits[2]].map(r=>[r.path,r.parameters]));
  return true;
});
const actions=[{...west,action:'relocate',to:[enclosure,opening(1)]},{...beamEdit,action:'remove'},{...edits[2],action:'remove'}];
const three=plan({structure_change:{...remove,member_actions:actions}});
assert.deepEqual(three.migration.resolved,actions);
const retained=three.migration.retained;
assert.deepEqual(new Map(retained.map(row=>[row.path[1],row.parameters])),new Map([[bracket(1),{cai_fen_mm:18}],[opening(1),{bars:9}]]));
const bayReview=patch=>({...native.yf_bay_edit,actions:patch.bay_change_actions??native.parameters.bay_change_actions});
inspect('reduced pair',{...wider,side_bay_pairs:1},retained,{[opening(1)]:9,[opening(3)]:25},standard,bayReview(three.patch));
Object.assign(native.parameters,three.patch);
Object.assign(native.yf_bay_edit,{from_pairs:1,applied_actions:actions,implicit_rows:retained,rows:[...retained,...rows]});
const restored=plan({structure_change:{operation:'insert_bay_pair'}});
assert.deepEqual(restored.migration.retained,retained);
inspect('restored pair',wider,restored.migration.retained,full(25,9),standard,bayReview(restored.patch));
Object.assign(native.parameters,restored.patch);
native.yf_bay_edit.from_pairs=2;
const roofPatch={rafter_spacing_chi:1.4,subsidiary_rafter_spacing_chi:1.2,tile_pitch_chi:1.25,wing_lift_fen:15};
assert.deepEqual(plan({changes:roofPatch}).patch,roofPatch);
inspect('roof edit',{...wider,...roofPatch},retained,full(25,9),standard,bayReview(roofPatch));
const last=measurements.at(-1),prev=measurements.at(-2);
for(const [kind,fen] of [['main',16.5],['subsidiary',15]]) {
  const a=prev.roof[kind],b=last.roof[kind];
  assert.ok(b.rafter_segments>0 && b.rafter_segments<a.rafter_segments);
  assert.ok(b.tile_ends>0 && b.tile_ends<a.tile_ends);
  near(b.corner_top_mm-a.corner_top_mm,(roofPatch.wing_lift_fen-design.wing_lift_fen)*fen,kind+' physical corner change');
}
const geometry=JSON.parse(ruby('yf_feedback_overlay.rb',[],JSON.stringify(scenarios)));
assert.deepEqual(geometry,expected);
console.log(JSON.stringify({mode:'offline rule and Procedure geometry instructions',elapsed_seconds:(performance.now()-started)/1000,
  one_bay_test:small.match(/1 runs?, \d+ assertions, 0 failures, 0 errors, 0 skips/)[0],geometry,measurements,
  removed_edit_paths:actions.map(item=>item.path),first_window_relocated_to:actions[0].to},null,2));
