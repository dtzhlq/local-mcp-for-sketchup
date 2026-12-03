import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { finishReviewedHallStep } from '../scripts/traditional-timber/qa-yf-receipt.mjs';

// Replay the response shape from a committed whole-hall resize. The only
// callable operation here is server finalization of the original task.
{
  const task_id='task-hall', receipt_id='receipt-resize';
  const error={code:'MUTATION_RECOVERY_REQUIRED',next_action:{action:'resume_task_finalization'},details:{task_id,receipt_id}};
  const pending={task_id,state:'executing',error};
  const resumedRecords=[], resumedTasks=[];
  const options={applied:pending, pid:32, fixture:'/test/hall', start:{pid:32,fixture:'/test/hall'},
    review:{task_id,state:'approved'}, record:async value=>resumedRecords.push(value),
    resume:async id=>{resumedTasks.push(id);return {task_id:id,task_state:'completed',error:null};}};
  await finishReviewedHallStep(options);
  assert.equal(resumedRecords[0].original_receipt_id,receipt_id);
  await finishReviewedHallStep({...options,resumed:resumedRecords[0]});
  await finishReviewedHallStep({...options,applied:{...pending,state:'verifying',
    error:{...error,details:{task_id,receipt_id,task_state:'verifying'}}},resumed:resumedRecords[0]});
  await finishReviewedHallStep({...options,applied:{task_id,state:'completed',error:null}});
  for(const overrides of [
    {pid:33}, {fixture:'/test/other'}, {review:{state:'approved',task_id:'other'}},
    {resumed:{...resumedRecords[0],original_receipt_id:'different'}},
    {applied:{...pending,error:{...error,details:{task_id}}}},
    {applied:{...pending,error:{...error,code:'MUTATION_EXECUTION_FAILED'}}},
    {applied:{...pending,error:{...error,details:{task_id,receipt_id,task_state:'failed'}}}},
    {applied:{...pending,error:{...error,details:{task_id:'other',receipt_id}}}}
  ]) await assert.rejects(finishReviewedHallStep({...options,...overrides}));
  assert.deepEqual(resumedTasks,[task_id]);
  const stillPending={...pending,task_state:'executing'};
  await assert.rejects(finishReviewedHallStep({...options,resume:async()=>stillPending}),/Finalization is incomplete/);
  await assert.rejects(finishReviewedHallStep({...options,resume:async()=>({...stillPending,task_id:'other'})}),/different task/);
  assert.equal(resumedRecords.length,2);
}

const runner = 'scripts/traditional-timber/qa-native-yf.mjs';
const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yf-native-runner-')));
const run = promisify(execFile);
try {
  for (const stage of ['column','hall','details']) {
    const dir = path.join(temp,stage), qa = path.join(dir,'yf-qa');
    await fs.mkdir(dir);
    const host = spawn('ruby',['test/ruby/yf_qa_meter_probe.rb',dir,stage]);
    const stopped = once(host,'exit');
    try {
      let ready = false;
      for(let attempt=0; attempt<240; attempt++) {
        assert.equal(host.exitCode,null,'Ruby test observer failed');
        try { await fs.access(path.join(qa,'observer.json'));ready=true;break; }
        catch(err) { if(err.code !== 'ENOENT') throw err; }
        await delay(25);
      }
      assert(ready,'Ruby test observer did not start');
      const readStage = stage+'-read';
      const {stdout} = await run(process.execPath,[runner,dir,readStage],{timeout:15000});
      const report = JSON.parse(stdout);
      assert.equal(report.pid,host.pid);
      const measurements = JSON.parse(await fs.readFile(path.join(qa,readStage+'.json'),'utf8'));
      if(stage==='column') {
        assert(Math.abs(measurements.shaft.max_z_mm-8520)<1e-8);
        assert(Math.abs(measurements.shaft.diameter_mm-850)<1e-8);
      } else if(stage==='details'){
        assert.equal(measurements.window.bars.length,9);
        assert(Math.abs(measurements.ridge.body_width_mm-400)<1e-8);
        assert(Math.abs(measurements.ridge.course_pitch_mm-35)<1e-8);
        await fs.writeFile(path.join(dir,'offset-course'),'Offset only the physical course, keeping declared pitch unchanged');
        await assert.rejects(run(process.execPath,[runner,dir,readStage]),/Elevation difference/);
      } else {
        assert.equal(measurements.assemblies.length,7);
        assert.deepEqual(measurements.supports.map(s=>Math.round(s.gap_mm)),[0,0,0]);
        assert(measurements.supports.every(s=>Math.round(s.ludou_bottom.footprint_area_mm2)===40000));
        await fs.writeFile(path.join(dir,'offset-bearing'),'30 mm gap');
        await assert.rejects(run(process.execPath,[runner,dir,readStage]),/top to physical ludou underside/);
      }
      await assert.rejects(run(process.execPath,[runner,dir,readStage],{
        env:{...process.env,SKETCHUP_QA_PROTECTED_PID:String(host.pid)}
      }));
      const other = stage==='hall'?'column':'hall';
      await assert.rejects(run(process.execPath,[runner,dir,other+'-read']),/independent dedicated hosts/);
      await assert.rejects(fs.access(path.join(qa,'verified.json')),{code:'ENOENT'});
    } finally {
      host.kill();await stopped;
    }
  }
} finally {
  await fs.rm(temp,{recursive:true,force:true});
}
console.log('YF stage readback, world dimensions, supports, PID isolation and read-only journals passed against three stand-ins.');
