// Exercise the public schema, a batch on a host without the native surface, and
// actual transport parameter forwarding without opening SketchUp.
import assert from 'node:assert/strict';
import {SketchUpBridge} from '../src/bridge.mjs';
import {QueueRuntime} from '../src/queue-runtime.mjs';
import {ToolInputValidator} from '../src/tool-input-validator.mjs';
import {TOOL_REGISTRY} from '../src/tool-registry.mjs';
import {getRuntimeCapabilities} from '../src/capabilities.mjs';
import {sectionAndCopyFixture} from '../examples/desktop-2027/section-and-copy.mjs';

const {dsl,query} = sectionAndCopyFixture('/hatches');
const bridge = new SketchUpBridge();
const schema = new ToolInputValidator(TOOL_REGISTRY);
schema.validate('get_model_info',{runtime:'queue',desktop_2027:query});
assert.throws(()=>schema.validate('get_model_info',{runtime:'queue',desktop_2027:{collections:[{scope:'typo'}]}}));
await assert.rejects(bridge.build_model({runtime:'mock',code:JSON.stringify(dsl)}), e=>e.code==='OPERATION_NOT_ALLOWED');
let received;
const transport = new QueueRuntime();
transport.call = async (method,params)=>{received={method,params}; return {};};
await transport.getModelInfo({desktop_2027:query});
assert.deepEqual(received,{method:'get_model_info',params:{desktop_2027:query}});
const procedureQuery = {procedure_definition_ids: ['12', '23']};
schema.validate('get_model_info', {runtime:'queue',desktop_2027:procedureQuery});
assert.throws(() => schema.validate('get_model_info', {runtime:'queue',desktop_2027:{procedure_definition_ids:['0']}}));
assert.throws(() => schema.validate('get_model_info', {runtime:'queue',desktop_2027:{procedure_definition_ids:['12','12']}}));
await transport.getModelInfo({desktop_2027:procedureQuery});
assert.deepEqual(received, {method:'get_model_info',params:{desktop_2027:procedureQuery}});
const options={entity_names_filter:['Timber'],filter_mode:'and',tags_handling:'use_ifc_layers'};
await transport.importModel({path:'/site.ifc',options});
assert.deepEqual(received.params.options,options);
const descriptor=getRuntimeCapabilities('queue');
for(const op of [...dsl.operations.map(x=>x.op),'crs_set','crs_clear','hatch_update','hatch_remove'])assert.ok(descriptor.supported_operations.includes(op));
console.log('Desktop 2027 read schema, missing-API rejection, transport and registered operations passed.');
