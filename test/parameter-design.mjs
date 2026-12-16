import assert from 'node:assert/strict';
import { evaluateParameterDesign, parameterDesignHost } from '../src/parameter-design.mjs';
import { getRuntimeCapabilities } from '../src/capabilities.mjs';
import { prepareAgentGatewayCreationDsl } from '../src/agent-dsl-policy.mjs';

const capabilities = { ...getRuntimeCapabilities('queue'), plugin: { sketchup_version: '27.0.267' },
  native_procedures: { version:'native-procedures.v1',api_available:true,output_edit_guard:'native-output-baseline.v1',length_units:'mm',supported_types:['copy_along','follow_me','solid_tools'],instance_policies:['single','all'] } };
const document = {version:1,units:'mm',operations:[
  {op:'component_definition',name:'Source',size:[20,20,20]},
  {op:'component_definition',name:'Path',operations:[{op:'curve',id:'guide',name:'Guide',points:[[0,0,0],[600,0,0]]}]},
  {op:'component_definition',name:'Array',operations:[{op:'component_instance',id:'source',name:'Source',definition:'Source',origin:[0,0,0]},{op:'component_instance',id:'path',name:'Path',definition:'Path',origin:[0,0,0]}]},
  {op:'component_instance',id:'array',name:'Array',definition:'Array',origin:[0,0,0]}
]};
const inputs={modeling_mode:'native_parametric',code:JSON.stringify(document),parameter_design:{procedure_type:'copy_along',target_id:'array',parameters:{distribution:'count',count:4},editable_parameters:['count','distance'],invariants:['Template dimensions remain fixed.','Only the new array is affected.'],affected_scope:{target_id:'array',instance_policy:'single'},input_groups:['guide']}};
const evaluate = (change={},caps=capabilities,runtime='queue') => evaluateParameterDesign({inputs:{...inputs,...change},runtime,capabilities:caps});
const accepted=evaluate();
assert.equal(accepted.design.procedure_type,'copy_along');
assert.equal(accepted.host.classification,'native_available');
assert.equal(accepted.design.parameters.count,4);
assert.match(accepted.design.design_hash,/^sha256:/);
assert.ok(accepted.design.enforced_invariants.includes('refuse_changed_native_output'));
assert.equal(evaluate({modeling_mode:'static_geometry',parameter_design:undefined}).design,null);
assert.equal(evaluate({modeling_mode:undefined,parameter_design:undefined}).requires_choice,true);
const legacy={...capabilities,plugin:{sketchup_version:'26.2.242'},native_procedures:{api_available:false}};
assert.equal(evaluate({modeling_mode:undefined,parameter_design:undefined},legacy).requires_choice,false);
assert.equal(evaluate({modeling_mode:undefined,parameter_design:undefined},legacy).host.classification,'legacy');
for (const [caps,runtime,classification] of [[{},'queue','unknown'],[capabilities,'mock','mock'],[{...capabilities,native_procedures:{api_available:false}},'queue','native_unavailable'],[legacy,'queue','legacy']]) {
  assert.equal(parameterDesignHost(runtime,caps).classification,classification);
  assert.throws(()=>evaluate({},caps,runtime),{code:'OPERATION_NOT_ALLOWED'});
}
assert.equal(parameterDesignHost('queue',{sketchup_version:'2027.0.1',native_procedures:{api_available:true}}).native_available,true);
assert.throws(()=>evaluate({}, {...capabilities,native_procedures:{...capabilities.native_procedures,output_edit_guard:undefined}}),{code:'OPERATION_NOT_ALLOWED'});
for(const parameters of [{distribution:'count',count:1},{distribution:'count',count:10001},{distribution:'distance',distance:0},{distribution:'gap',gap:-1},{distribution:'count',count:4,arbitrary_ruby:'x'}]) assert.throws(()=>evaluate({parameter_design:{...inputs.parameter_design,parameters}}),{code:'INVALID_ARGUMENT'});
for(const patch of [{editable_parameters:['x']},{editable_parameters:[]},{invariants:[]},{input_groups:['source']},{input_groups:['guide','guide']},{target_id:'old'},{affected_scope:{target_id:'array',instance_policy:'all'}},{procedure_type:'arbitrary.family'},{ruby:'x'}]) assert.throws(()=>evaluate({parameter_design:{...inputs.parameter_design,...patch}}),{code:'INVALID_ARGUMENT'});
const extra=structuredClone(document); extra.operations.push({...extra.operations.at(-1),id:'extra'});
assert.throws(()=>evaluate({code:JSON.stringify(extra)}),{code:'INVALID_ARGUMENT'});
const shared=structuredClone(document); shared.operations[2].operations.push({...shared.operations[2].operations[1],id:'path-two'});
assert.throws(()=>evaluate({code:JSON.stringify(shared)}),{code:'INVALID_ARGUMENT'});
const oldRef=structuredClone(document); oldRef.operations[2].operations[0].definition='Old model definition';
assert.throws(()=>evaluate({code:JSON.stringify(oldRef)}),{code:'OPERATION_NOT_ALLOWED'});
assert.throws(()=>evaluate({code:JSON.stringify({...document,operations:[...document.operations,{op:'native_procedure_attach',target_id:'array',instance_policy:'single',procedure_type:'copy_along',parameters:{distribution:'count',count:4}}]})}),{code:'OPERATION_NOT_ALLOWED'});
assert.throws(()=>prepareAgentGatewayCreationDsl(JSON.stringify({version:1,units:'mm',operations:[{op:'native_procedure_attach',target_id:'old',instance_policy:'single',procedure_type:'copy_along',parameters:{distribution:'count',count:4}}]})),{code:'OPERATION_NOT_ALLOWED'});
assert.doesNotThrow(()=>prepareAgentGatewayCreationDsl(JSON.stringify({version:1,units:'mm',operations:[{op:'native_timber_bay',id:'bay',name:'Bay'}]})));
assert.equal(evaluateParameterDesign({inputs:{},runtime:'queue',capabilities,document:{operations:[{op:'native_timber_bay'}]}}).requires_choice,false);
console.log('parameter-design: supported contract, host routing, unchanged creation policy and unsafe-input rejection passed (offline)');
