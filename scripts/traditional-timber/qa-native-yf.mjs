import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SketchUpBridge } from '../../src/bridge.mjs';
import { QueueRuntime } from '../../src/queue-runtime.mjs';
import { registerTimberRuntime } from '../../src/traditional-timber/native-rule-runtime.mjs';
import { nativeYfSupported, YF_NATIVE_SECTIONS, YF_NATIVE_FAMILIES } from '../../src/traditional-timber/native-yf-dian.mjs';
import { finishReviewedHallStep } from './qa-yf-receipt.mjs';

// Run from a scheduler-owned, otherwise empty 2027 fixture. The Ruby observer
// on that process only measures geometry. Every mutation uses the product API.
const [directory,stage]=process.argv.slice(2);
assert(directory && ['column','hall','column-read','hall-read','hall-edits','hall-bays','hall-roof','hall-width-retention','hall-window-open','hall-window-read','hall-window-info','details','details-read'].includes(stage),
  'Usage: node scripts/traditional-timber/qa-native-yf.mjs FIXTURE_DIRECTORY column|hall|hall-window-open|hall-window-read|hall-window-info|hall-edits|hall-bays|hall-roof|hall-width-retention|details|column-read|hall-read|details-read');
const scenario=stage.split('-')[0], readonly=stage.endsWith('-read');
const root=await fs.realpath(directory), fixture=path.join(root,'fixture.skp'), state=path.join(root,'state'),qa=path.join(root,'yf-qa');
const read=async name=>JSON.parse(await fs.readFile(name,'utf8'));
const ready=await read(path.join(root,'ready.json')), startup=await read(path.join(root,'startup.json'));
assert.equal(ready.path,fixture);assert.equal(ready.state,state);assert.match(ready.version,/^27\./);
const pid=startup.pid;
assert(Number.isSafeInteger(pid)&&pid>0&&pid!==Number(process.env.SKETCHUP_QA_PROTECTED_PID));
process.kill(pid,0);
assert.equal((await read(path.join(qa,'observer.json'))).pid,pid,'Load qa-yf-measure.rb in this dedicated host first');
const auth=process.env.SKETCHUP_QA_AUTHORIZATION_REF;
if(!readonly) assert(auth?.trim(),'Pass the authorization reference for this dedicated fixture');
const write=async(name,value)=>{
  const target=path.join(qa,name+'.json'),temp=target+'.'+crypto.randomUUID();
  await fs.writeFile(temp,JSON.stringify(value,null,2)+'\n');
  await fs.rename(temp,target);
};
// Atomic no-replace link prevents two drivers from dispatching the same step.
async function recordOnce(name,value) {
  const target=path.join(qa,name+'.json'),temp=target+'.'+crypto.randomUUID();
  await fs.writeFile(temp,JSON.stringify(value)+'\n',{flag:'wx'});
  try { await fs.link(temp,target);return true; }
  catch(err) { if(err.code==='EEXIST')return false;throw err; }
  finally { await fs.rm(temp,{force:true}); }
}
const prior=async name=>read(path.join(qa,name+'.json')).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
async function probe(type) {
  const token=crypto.randomUUID(),target=path.join(qa,'response-'+token+'.json');
  await write('request',{token,pid,fixture,probe:type});
  const deadline=Date.now()+120_000;
  while(Date.now()<deadline){
    const result=await read(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(result) {
      assert.equal(result.pid,pid);
      assert(!result.error,result.error);
      assert.equal(result.source_path,fixture);
      return result;
    }
    await delay(250);
  }
  throw Error('Dedicated native observer did not complete the measurement within 120 seconds');
}
const near=(actual,expected,what)=>assert(Math.abs(actual-expected)<0.2,`${what}: ${actual}, expected ${expected} mm`);
function checkColumn(data,height,diameter) {
  near(data.shaft.max_z_mm,height,'shaft highest vertex');
  near(data.shaft.min_z_mm,0,'shaft lowest vertex');
  near(data.shaft.diameter_mm,diameter,'diameter of shaft bottom ring');
}
function checkHall(data) {
  assert.equal(data.root_family,'alma.timber.yf_dian.hall');
  assert.equal(data.parameters.tile_detail,'surface');
  assert.equal(data.parameters.chi_mm,300);
  assert.deepEqual(data.assemblies.map(e=>e.family).sort(),Object.values(YF_NATIVE_SECTIONS).map(s=>'alma.timber.yf_dian.assembly.'+s).sort());
  assert(data.assemblies.every(e=>e.procedural===true));
  assert.equal(new Set(data.assemblies.map(e=>e.definition_pid)).size,7);
  assert.equal(data.supports.length,3);
  for(const s of data.supports){
    assert.equal(s.column_family,'alma.timber.yf_dian.member.column');
    assert.equal(s.bracket_family,'alma.timber.yf_dian.member.bracket');
    assert(s.ludou_bottom.horizontal_faces>0 && s.ludou_bottom.footprint_area_mm2>0);
    near(s.gap_mm,0,s.column+' top to physical ludou underside');
  }
  near(data.supports[0].column_top_mm[2],7920,'corner column head');
  near(data.supports[1].column_top_mm[2],7800,'central column head');
  near(data.supports[2].column_top_mm[2],7920,'opposite corner column head');
}
function checkDetails(data,bars,width,pitch) {
  assert.equal(data.window.family,'alma.timber.yf_dian.member.lattice_window');
  assert.equal(data.ridge.family,'alma.timber.yf_dian.member.tiled_ridge');
  assert.equal(data.window.procedural,true);assert.equal(data.ridge.procedural,true);
  assert.equal(data.window.bars.length,bars);
  assert.equal(data.window.parameters.bars,bars);
  assert.equal(new Set(data.window.bars.map(bar=>bar.id)).size,bars);
  assert(data.window.bars.every(bar=>bar.height_mm>1000));
  assert(data.window.bars.every((bar,i)=>!i||bar.center_x_mm>data.window.bars[i-1].center_x_mm));
  assert.equal(data.ridge.parameters.ridge_width_mm,width);
  assert.equal(data.ridge.parameters.ridge_course_height_mm,pitch);
  near(data.ridge.body_width_mm,width,'Ridge body width extrapolated from first two tapered courses');
  near(data.ridge.top_width_mm,0.8*width,'Last course of the physically tapered ridge');
  near(data.ridge.foot_width_mm,16*width/9,'Physical width including the extended foot');
  near(data.ridge.course_pitch_mm,pitch,'Elevation difference at the same end of adjacent courses');
}
const status=await probe('status');
await recordOnce('scenario',{pid,fixture,scenario});
assert.deepEqual(await prior('scenario'),{pid,fixture,scenario},'Column and hall runs need independent dedicated hosts');
async function inspectWindowDefinition(window) {
  const timeoutMs=900000;
  const readQueue=new QueueRuntime({queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),
    processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations'),timeoutMs});
  const reader=new SketchUpBridge({queueRuntime:readQueue,agentContract:{rootDir:path.join(qa,'tasks')}});
  const id=window.definition_pid;
  assert.match(id,/^[1-9][0-9]*$/);
  const info=await reader.get_model_info({runtime:'queue',timeoutMs,desktop_2027:{procedure_definition_ids:[id]}});
  assert.equal(info.source_path,fixture);
  assert(info.component_definition_summaries.length>256);
  const catalog=info.native_procedures.find(d=>d.definition_persistent_id===id);
  const [row]=info.desktop_2027.procedure_definitions;
  assert.equal(row.definition_persistent_id,id);assert.equal(row.definition_name,catalog.definition_name);
  assert.equal(catalog.projection,'registered_family_reference');
  assert(!Object.hasOwn(catalog,'control_summary'));
  const native=row.native_procedure;
  assert.equal(native.procedure_type,'alma.timber.yf_dian.member.lattice_window');
  assert.equal(native.parameters.bars,window.bars,'Targeted native parameter differs from physical window bars');
  assert(native.control_summary.entities.length>0 && native.output_summary.direct_entity_count>0);
  assert(native.output_summary.faces>0 && native.output_summary.edges>0);
  await write('window-targeted-readback',{pid,fixture,definitions:info.component_definition_summaries.length,
    catalog,selected_definition:row,physical_window:window,query:{procedure_definition_ids:[id]}});
}
if(stage==='hall-window-info'){
  const data=await probe('hall-bays');await inspectWindowDefinition(data.openings[0]);
  console.log('Measured the selected native definition and compared its parameters to physical bars');process.exit(0);
}
if(stage==='hall-window-open'||stage==='hall-window-read'){
  const hall=await prior('verified');
  assert.equal(hall?.physical?.root_pid,status.native_yf_roots[0]?.pid,'Create and verify the dedicated hall first');
  if(stage==='hall-window-open'){
    if(!await prior('window-panel-open')){
      const requested=await probe('hall-window-open');
      await write('window-panel-open',requested);
    }
    console.log('Waiting for the native west window dialog. Enter 9 lattice bars and confirm.');
  } else {
    const receipt=await prior('window-panel-outcome');
    assert(receipt?.dialog_returned,receipt?.error||'Window dialog has not returned');
    assert.equal(receipt.source_path,fixture);assert.equal(receipt.pid,pid);
    const data=await probe('hall-bays');
    assert.equal(data.root_pid,hall.physical.root_pid);
    const counts=data.openings.map(o=>o.bars);
    assert.equal(counts[0],9);assert.equal(counts[4],25);
    await write('window-panel-verified',{pid,fixture,receipt,observed_counts:counts,root_pid:data.root_pid});
    await inspectWindowDefinition(data.openings[0]);
    console.log('Observed 9 west window bars and 25 east window bars after the native dialog');
  }
  process.exit(0);
}
if(readonly){
  const data=await probe(scenario);
  await write(stage,data);
  if(scenario==='hall') checkHall(data);
  else if(scenario==='details') checkDetails(data,...(data.window.parameters.bars===25?[25,270,27]:[9,400,35]));
  else if(data.parameters.column_height_chi===26) checkColumn(data,7920,717.75);
  else { assert.equal(data.parameters.column_height_chi,28);checkColumn(data,8520,850); }
  console.log(JSON.stringify({stage,pid,root_pid:data.root_pid,shafts:data.shaft??null,assemblies:data.assemblies?.length??null,evidence:qa}));
  process.exit(0);
}
if(!['hall-edits','hall-bays','hall-roof','hall-width-retention'].includes(stage) && await prior('verified')){
  const data=await probe(scenario);
  if(scenario==='column')checkColumn(data,8520,850);else if(scenario==='details')checkDetails(data,9,400,35);else checkHall(data);
  console.log(JSON.stringify({stage,pid,already_verified:true,evidence:qa}));process.exit(0);
}
await registerTimberRuntime(state);
const timeoutMs=scenario==='hall'?900_000:120_000;
const queue=new QueueRuntime({queueDir:path.join(state,'queue'),responseDir:path.join(state,'responses'),processingDir:path.join(state,'processing'),cancellationDir:path.join(state,'cancellations'),timeoutMs});
const bridge=new SketchUpBridge({queueRuntime:queue,agentContract:{rootDir:path.join(qa,'tasks')},approval:{stateDir:path.join(qa,'approval')},sessionContract:{stateDir:path.join(qa,'sessions')},
  executionPolicy:{allowed_runtimes:['queue'],allow_queue_mutation:true,allow_direct_expert_queue_mutation:scenario!=='hall',auto_approve_risks:[],
    development_model_auto_approval:{enabled:true,authorization_ref:auth,allowed_roots:[root],allowed_risks:['S1','S2','S3'],max_affected_instances:12,allow_save_model:false}}});
const opts={runtime:'queue',timeoutMs};
async function checkActiveFixture(live) {
  const identity=await live.get_active_model_identity({timeoutMs});
  assert.equal(identity.model_identity?.source_path,fixture,'The active document changed');
}
await checkActiveFixture(bridge);
const cap=(await bridge.get_capabilities(opts)).runtime;
assert.equal(cap.compatibility?.ok,true);assert(nativeYfSupported(cap,{kind:'traditional_timber'}));
assert(cap.native_procedures.registered_families.find(f=>f.id.endsWith('member.column')).parameters.column_diameter_mm);
const active=async(name,run)=>{
  // Journal before dispatch. A missing receipt after a timeout is resolved by
  // a read of this fixture; a failed/unknown native write is never replayed.
  assert(await recordOnce(name+'-start',{pid,fixture,at:new Date().toISOString()}),
    `Previous ${name} dispatch exists. Inspect ${scenario}-read and the stored receipt.`);
  try{return await run();}catch(err){await write(name+'-error',{message:err.message,code:err.code});throw err;}
};
async function smallBuild(name,code) {
  await active(name,async()=>{
    const result=await bridge.withFreshQueueMutationAuthorization({operation:'build_model',timeoutMs},async live=>{
      await checkActiveFixture(live);
      return live.build_model({...opts,code,snapshot_detail:false});
    });
    await write(name+'-receipt',{receipt_id:result.mutation_receipt?.receipt_id??null,
      response_kind:result.kind??null,committed_operations:result.operations_applied??null});
  });
}
  async function finishHallReceipt(label,applied) {
    await finishReviewedHallStep({applied, pid, fixture, start:await prior(label+'-start'),
      review:await prior(label+'-review'), resumed:await prior(label+'-resumed'),
      resume:async taskId=>{
        await checkActiveFixture(bridge);
        return bridge.resume_agent_task({task_id:taskId});
      },
      record:value=>write(label+'-resumed',value)});
  }
  async function reviewedHall(label,parameters,{reject=false}={}) {
    const init=await prior('verified');assert(init?.stage==='hall' && init.pid===pid);
    const existing=await prior(label+'-applied');
    if(existing && !reject) return finishHallReceipt(label,existing);
    assert(!await prior(label+'-start'),'Dispatch already started without an application receipt: '+label);
    const rootTarget='pid:'+init.physical.root_pid;
    let edit;
    if (Object.hasOwn(parameters,'member_patches') || Object.hasOwn(parameters,'middle_bay_chi')) {
      const creation=await prior('hall-create-result');
      const plan=await bridge.start_agent_task({intent:'modify_design_parameters',instruction:'按指定参数调整选中殿堂，保留其他构件。',idempotency_key:'qa-member-plan-'+label,
        inputs:{runtime:'queue',timeout_ms:timeoutMs,parameter_edit:{creation_task_id:creation.task_id,scope:'single',
          targets:[{entity_path:rootTarget}],changes:parameters}}});
      assert.equal(plan.task_state,'completed',JSON.stringify(plan.error));
      const stored=await bridge.taskStore.getTask(plan.task_id,{includePrivate:true});
      const [operation]=stored.private.native_assembly_change.operations;
      assert.equal(operation.entity_path,rootTarget);
      if (Object.hasOwn(parameters,'member_patches')) {
        const rows=JSON.parse(operation.parameters.member_overrides);
        const window=await prior('window-panel-verified');
        if (window) {
          const west=['qa-yf-hall-enclosure','qa-yf-hall-front-opening-0'];
          assert.equal(rows.find(row=>JSON.stringify(row.path)===JSON.stringify(west))?.parameters.bars,9,
            'Member review dropped the edited west window before applying');
        }
      } else {
        assert.deepEqual(operation.parameters,parameters,'A dimension change must only send the named dimensions');
      }
      await write(label+'-parameter-plan',{task_id:plan.task_id,parameters:operation.parameters});
      edit={native_assembly_plan:plan.task_id};
    } else {
      edit={targets:[{entity_path:rootTarget}],operations:[{op:'native_procedure_update',entity_path:rootTarget,
        instance_policy:'single',procedure_type:'alma.timber.yf_dian.hall',parameters}]};
    }
    const result=await bridge.start_agent_task({intent:'reviewed_existing_model_edit',instruction:'修改专用测试殿堂并保留其余构件。',
      idempotency_key:'qa-hall-'+label,inputs:{runtime:'queue',timeout_ms:timeoutMs,...edit,save_model:false}});
    await write(label+'-review',{task_id:result.task_id,state:result.task_state,error:result.error});
    if(reject){assert(result.error,JSON.stringify(result));return result.error;}
    assert.equal(result.task_state,'approved',JSON.stringify(result.error));
    const {session_contract}=await bridge.create_queue_handshake({timeoutMs});
    await checkActiveFixture(bridge);
    const applied=await active(label,()=>bridge.submit_agent_task_input({task_id:result.task_id,idempotency_key:'qa-apply-'+label,
      input:{session_contract}}));
    const receipt={task_id:applied.task_id,state:applied.task_state,error:applied.error};
    await write(label+'-applied',receipt);
    await finishHallReceipt(label,receipt);
  }

if(stage==='hall-edits') {
  const initial=await prior('verified');
  assert(initial?.stage==='hall' && initial.pid===pid,'Run the hall stage in this fixture first');
  const families=cap.native_procedures.registered_families.filter(f=>f.id.startsWith('alma.timber.yf_dian.'));
  assert.equal(families.length,19);
  const hall=families.find(f=>f.id.endsWith('.hall'));
  for(const key of ['rafter_spacing_chi','tile_pitch_chi','wing_lift_fen'])assert(hall.parameters[key]);
  const prefix='qa-yf-hall', rootTarget='pid:'+initial.physical.root_pid;
  const baseline=(await prior('member-baseline')) || await probe('hall-edits');
  if(!await prior('member-baseline')){
    near(baseline.bay_between_shafts_mm,8100,'initial central bay');
    baseline.member_checks.forEach(m=>near(m.beam_width_mm,412.5,'original beam width'));
    await write('member-baseline',baseline);
  }
  const localOverrides=[
    {path:[prefix+'-frame',prefix+'-mingfu-1-long-placed'],parameters:{section_width_mm:520,section_height_mm:810}},
    {path:[prefix+'-frame',prefix+'-main-column-1-1-bracket'],parameters:{cai_fen_mm:18}}
  ];
  // A later symmetry change removes this outer bracket. Apply its edit with
  // the other member edits, avoiding a redundant whole-hall regeneration.
  if(await prior('window-panel-verified'))localOverrides.push(
    {path:[prefix+'-frame',prefix+'-main-column-5-1-bracket'],parameters:{cai_fen_mm:18}});
  for(const [label,parameters,span] of [
    ['local-members',{member_patches:localOverrides},8100],
    ['resized-hall',{middle_bay_chi:28},8400]
  ]) {
    await reviewedHall(label,parameters);
    const data=await prior(label+'-physical') ?? await probe('hall-edits');
    assert.equal(data.pid,pid);
    assert.equal(data.source_path,fixture);
    assert.equal(data.root_pid,baseline.root_pid);
    checkHall(data);
    const panel = await prior('window-panel-verified');
    if (panel) {
      const front = await prior(label+'-front') ?? await probe('hall-bays');
      assert.equal(front.pid,pid);
      assert.equal(front.root_pid,baseline.root_pid);
      assert.deepEqual(front.openings.map(o=>o.bars), panel.observed_counts, label+' altered an unrelated physical window');
      await write(label+'-front',front);
    }
    assert.equal(data.window_family,'alma.timber.yf_dian.member.lattice_window');
    assert.equal(data.ridge_family,'alma.timber.yf_dian.member.tiled_ridge');
    near(data.bay_between_shafts_mm,span,'central bay between column feet');
    const [changed,sibling]=data.member_checks;
    near(changed.beam_width_mm,520,'edited beam width');
    near(changed.beam_height_mm,810,'edited beam height');
    assert(Math.abs(changed.bracket_base_area_mm2/baseline.member_checks[0].bracket_base_area_mm2-(18/16.5)**2)<0.001,'Measured area of edited ludou foot');
    near(sibling.beam_width_mm,baseline.member_checks[1].beam_width_mm,'adjacent beam width');
    near(sibling.bracket_base_area_mm2,baseline.member_checks[1].bracket_base_area_mm2,'adjacent bracket footprint');
    await write(label+'-physical',data);
  }
  await write('hall-edits-verified',{pid,fixture,root:rootTarget,registered_families:families.map(f=>f.id),
    measurements:['member-baseline','local-members-physical','resized-hall-physical']});
 } else if(stage==='hall-bays') {
  const before=await prior('pair-baseline') ?? await prior('paired-five') ?? await probe('hall-bays');
  assert.equal(before.pid,pid);assert.equal(before.source_path,fixture);
  if(!await prior('pair-baseline'))await write('pair-baseline',before);
  const id='qa-yf-hall', west=id+'-front-opening-0', target=id+'-front-opening-1';
  assert.equal(before.openings.length,5);
  const proof=async(label,n)=>{
    const data=await prior('paired-'+label) ?? await probe('hall-bays');
    assert.equal(data.pid,pid);assert.equal(data.source_path,fixture);
    assert.equal(data.root_pid,before.root_pid);
    assert.equal(data.openings.length,n);
    const central=data.openings[(n-1)/2];
    assert.equal(central.key,id+'-front-opening-2');
    near(central.center_x_mm,0,'central entrance axis');
    assert.equal(central.bars,0);
    for(let j=0;j<(n-1)/2;j++)near(data.openings[j].center_x_mm,-data.openings.at(-1-j).center_x_mm,'paired opening centers');
    data.support_gaps_mm.forEach(gap=>near(gap,0,'physical column head to ludou underside'));
    await write('paired-'+label,data);
    return data;
  };
  const params=JSON.parse(before.parameters.member_overrides);
  const ui=await prior('window-panel-verified');
  const w={path:[id+'-enclosure',west],parameters:{bars:9}};
  if(ui){
    assert.equal(ui.root_pid,before.root_pid);
    assert.equal(before.openings.find(o=>o.key===west).bars,9,'Earlier UI edit must survive resizing');
  }

  const b={path:[id+'-frame',id+'-main-column-5-1-bracket'],parameters:{cai_fen_mm:18}};
  const seeded=params.some(row=>JSON.stringify(row.path)===JSON.stringify(b.path) && row.parameters.cai_fen_mm===18);
  if(!ui||!seeded)await reviewedHall('pair-seed-overrides',{member_overrides:JSON.stringify([...params,...(ui?[]:[w]),...(seeded?[]:[b])])});
  assert.equal((await proof('five',5)).openings.find(o=>o.key===west).bars,9);
  const err=(await prior('pair-preview-review'))?.error ?? await reviewedHall('pair-preview',{side_bay_pairs:1},{reject:true});
  const report=err.details?.yf_bay_change;
  const beamPath=[id+'-frame',id+'-mingfu-1-long-placed'];
  const edgeBeam=params.find(row=>JSON.stringify(row.path)===JSON.stringify(beamPath));
  const affected=[w,b,...(edgeBeam?[edgeBeam]:[])];
  assert.deepEqual(report?.conflicts?.map(row=>row.path).sort(),affected.map(row=>row.path).sort(),
    'The deletion preview must list exactly the modified members it will affect');
  for(const member of affected) {
    const conflict=report.conflicts.find(row=>JSON.stringify(row.path)===JSON.stringify(member.path));
    assert.deepEqual(conflict.parameters,member.parameters,'The deletion preview must preserve the edited values');
  }
  await proof('refused',5);
  const actions=report.conflicts.map(r=>r.path.at(-1)===west?{path:r.path,parameters:r.parameters,action:'relocate',to:[id+'-enclosure',target]}:
    {path:r.path,parameters:r.parameters,action:'remove'});
  await reviewedHall('pair-reduce',{side_bay_pairs:1,bay_change_actions:JSON.stringify(actions)});
  assert.equal((await proof('three',3)).openings.find(o=>o.key===target).bars,9);
  await reviewedHall('pair-add',{side_bay_pairs:2});
  const after=await proof('five-restored',5);
  assert.equal(after.openings.find(o=>o.key===target).bars,9);
  assert.equal(after.openings.find(o=>o.key===west).bars,25);
  await write('hall-bays-verified',{pid,fixture,actions,samples:['paired-five','paired-refused','paired-three','paired-five-restored']});
} else if(stage==='hall-width-retention') {
  const baseline = await prior('width-retention-baseline') ?? {
    before:await probe('hall-bays'), beforeFeet:await probe('hall-edits')
  };
  const {before,beforeFeet}=baseline;
  assert.equal(before.pid,pid);assert.equal(before.source_path,fixture);
  assert.equal(beforeFeet.pid,pid);assert.equal(beforeFeet.root_pid,before.root_pid);
  if(!await prior('width-retention-baseline'))await write('width-retention-baseline',baseline);
  const panel = await prior('window-panel-verified');
  assert.equal(panel?.root_pid, before.root_pid);
  assert.deepEqual(before.openings.map(o=>o.bars), [9,25,0,25,25]);
  const current = before.parameters.middle_bay_chi;
  assert([27,28].includes(current));
  const next = current === 27 ? 28 : 27;
  await reviewedHall('verify-window-width-retention', {middle_bay_chi:next});
  const after = await probe('hall-bays');
  const afterFeet = await probe('hall-edits');
  assert.equal(after.root_pid, before.root_pid);
  assert.deepEqual(after.openings.map(o=>o.key), before.openings.map(o=>o.key));
  assert.deepEqual(after.openings.map(o=>o.bars), before.openings.map(o=>o.bars));
  near(beforeFeet.bay_between_shafts_mm, current*before.parameters.chi_mm, 'initial measured bay between shafts');
  near(afterFeet.bay_between_shafts_mm, next*after.parameters.chi_mm, 'edited measured bay between shafts');
  for (const sample of [before,after]) sample.support_gaps_mm.forEach(gap=>near(gap,0,'physical column head to ludou underside'));
  await write('width-retention-verified',{pid,fixture,root_pid:after.root_pid,before,after,
    measured_bays_mm:[beforeFeet.bay_between_shafts_mm,afterFeet.bay_between_shafts_mm]});
} else if(stage==='hall-roof') {
  const before = await prior('roof-baseline') ?? await probe('hall-roof');
  if (!await prior('roof-baseline')) await write('roof-baseline',before);
  const patch = {rafter_spacing_chi:1.4, subsidiary_rafter_spacing_chi:1.2, tile_pitch_chi:1.25, wing_lift_fen:15};
  await reviewedHall('roof-detail',patch);
  const after = await probe('hall-roof');
  await write('roof-detail-physical',after);
  assert.equal(after.root_pid,before.root_pid);
  for (const [key,value] of Object.entries(patch)) assert.equal(after.parameters[key],value);
  for (const [key,fen] of [['main',0.055],['subsidiary',0.05]]) {
    const prev = before[key], next = after[key], chi = before.parameters.chi_mm;
    assert(next.rafter_segments > 0 && next.rafter_segments < prev.rafter_segments,key+' physical rafter segments');
    assert(next.tile_ends > 0 && next.tile_ends < prev.tile_ends,key+' physical tile ends');
    near(prev.tile_pitch_mm,chi * before.parameters.tile_pitch_chi,key+' starting tile pitch');
    near(next.tile_pitch_mm,chi * patch.tile_pitch_chi,key+' edited tile pitch');
    near(next.corner_top_mm-prev.corner_top_mm,(patch.wing_lift_fen-before.parameters.wing_lift_fen)*chi*fen,key+' physical corner lift');
  }
  for (const sample of [before,after]) {
    assert(sample.tile_arrays.length > 0 && sample.tile_arrays.every(p => p.count >= 2 && p.count === p.output),
      'Expected a native Copy Along for the regular tile batches');
    assert(sample.ridge_sweeps.length > 0 && sample.ridge_sweeps.every(p => p.output > 0),
      'Expected native Follow Me for constant-section ridge courses');
  }
  await write('hall-roof-verified',{pid,fixture,before,after});
} else if(scenario==='details'){
  assert.equal(status.root_entities,0,'Expected an empty dedicated window/ridge fixture');
  const generator=fileURLToPath(new URL('./native-yf-dian-fixture.mjs',import.meta.url));
  const {stdout}=await promisify(execFile)(process.execPath,[generator,'--window-ridge'],{maxBuffer:3*1024*1024});
  await smallBuild('details-seed',stdout);
  const before=await probe('details');checkDetails(before,25,270,27);await write('details-before',before);
  const operations=[
    [before.window,{bars:9}],
    [before.ridge,{ridge_width_mm:400,ridge_course_height_mm:35}]
  ].map(([target,parameters])=>({op:'native_procedure_update',entity_path:'pid:'+target.pid,
    procedure_type:target.family,instance_policy:'single',parameters}));
  await smallBuild('details-edit',JSON.stringify({version:1,units:'mm',operations}));
  const after=await probe('details');checkDetails(after,9,400,35);
  assert.equal(before.window.pid,after.window.pid);assert.equal(before.ridge.pid,after.ridge.pid);
  await write('verified',{pid,fixture,before,after,stage});
} else if(scenario==='column'){
  if(status.native_yf_roots.length===0) {
    assert.equal(status.root_entities,0,'Expected an empty dedicated column fixture');
    const generator=fileURLToPath(new URL('./native-yf-dian-fixture.mjs',import.meta.url));
    const {stdout}=await promisify(execFile)(process.execPath,[generator],{maxBuffer:1024*1024});
    await smallBuild('column-seed',stdout);
  } else assert(await prior('column-seed-start'),'Dedicated column fixture already contains unrelated geometry');
  let before=await prior('column-before');
  if(!before) {
    before=await probe('column');checkColumn(before,7920,717.75);
    await write('column-before',before);
  }
  if(!await prior('column-edit-start')) {
    const op={op:'native_procedure_update',entity_path:'pid:'+before.root_pid,instance_policy:'single',procedure_type:'alma.timber.yf_dian.member.column',
      parameters:{column_height_chi:28,column_diameter_mm:850}};
    await smallBuild('column-edit',JSON.stringify({version:1,units:'mm',operations:[op]}));
  }
  const after=await probe('column');checkColumn(after,8520,850);
  assert.equal(after.root_pid,before.root_pid);
  await write('verified',{pid,fixture,before,after,stage});
} else {
  if(status.native_yf_roots.length===0){
    assert.equal(status.root_entities,0,'Expected an empty dedicated hall fixture');
    await active('hall-create',async()=>{
      const conn=await bridge.start_agent_task({intent:'discover',instruction:'Connect to the dedicated hall fixture.',inputs:{runtime:'queue',topic:'connect',timeout_ms:120000}});
      assert.equal(conn.task_state,'completed',JSON.stringify(conn.error));
      await checkActiveFixture(bridge);
      const task={version:1,kind:'traditional_timber',id:'qa-yf-hall',units:'mm',parameters:{chi_mm:300,tile_detail:'surface'},placement:{origin_mm:[0,0,0]}};
      const result=await bridge.start_agent_task({intent:'create_model',instruction:'用原营造法式规则创建完整五间十架椽殿堂及七个可编辑装配。',idempotency_key:'native-yf-surface-hall-v1',
        inputs:{runtime:'queue',connection_task_id:conn.task_id,timeout_ms:timeoutMs,task}});
      await write('hall-create-result',{task_id:result.task_id,state:result.task_state,error:result.error??null,next_action:result.next_action?.action??null});
      assert(!result.error,JSON.stringify(result.error));
      assert(['completed','awaiting_input'].includes(result.task_state),'Unexpected creation state '+result.task_state);
    });
  } else assert(await prior('hall-create-start'),'Expected this runner’s hall creation');
  const data=await probe('hall');checkHall(data);
  assert.deepEqual(Object.keys(data.physical_definition_counts).sort(),[...YF_NATIVE_FAMILIES].sort(),'Physically instantiated procedure families under the current root');
  const creation=await prior('hall-create-result');
  await write('hall-read',data);
  assert(creation && !creation.error && ['completed','awaiting_input'].includes(creation.state),
    'Native hall measured. Daily creation completion is unverified. Inspect hall-read.json and the creation journal.');
  await write('verified',{pid,fixture,stage,physical:data,creation});
}
const evidence = stage === 'hall-width-retention' ? 'width-retention-verified.json' :
  ['hall-edits','hall-bays','hall-roof'].includes(stage) ? stage+'-verified.json' : 'verified.json';
console.log(JSON.stringify({stage,pid,evidence:path.join(qa,evidence)}));
