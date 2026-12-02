import { AgentContractError } from '../agent-contract.mjs';

export const TIMBER_BAY_OP = 'native_timber_bay';
export const TIMBER_BAY_FAMILIES = ['alma.timber.lattice_window','alma.timber.window_bay'];
export function timberBayCreationExample() {
  return { tool:'start_agent_task', arguments:{ intent:'create_model', instruction:'Create an editable timber bay with two shared windows.',
    idempotency_key:'replace-with-a-stable-creation-key', inputs:{ runtime:'queue', connection_task_id:'<discover/connect task ID>',
      code:JSON.stringify({version:1, units:'mm',operations:[{op:TIMBER_BAY_OP,id:'timber-bay',name:'中式开间',origin:[0,0,0],
        parameters:{bay_width_mm:3600,depth_mm:2400,width_mm:1000,height_mm:1200,bars:6}}]}) } } };
}
export function assertTimberBayRuntime(document,runtime,capabilities) {
  function visit(operations,nested) {
    for(const op of operations||[]) {
      if(op.op===TIMBER_BAY_OP) {
        if(nested) throw new AgentContractError('INVALID_ARGUMENT','A native timber bay must be a root creation operation.');
        if(runtime!=='queue'||capabilities?.native_procedures?.api_available!==true ||
          !capabilities.supported_operations?.includes(TIMBER_BAY_OP) ||
          !TIMBER_BAY_FAMILIES.every(id=>capabilities.native_procedures.registered_families?.some(f=>f.id===id && f.version===1))) {
          throw new AgentContractError('CAPABILITY_UNSUPPORTED','Creating a native timber bay requires the two registered timber families on SketchUp 2027.',
            {details:{runtime, required_families:TIMBER_BAY_FAMILIES, host_version:capabilities?.plugin?.sketchup_version ?? capabilities?.sketchup_version ?? null}});
        }
      }
      if(Array.isArray(op.operations))visit(op.operations,true);
    }
  }
  visit(document.operations,false);
}
