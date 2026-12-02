import { buildYfRecipe } from '../../src/traditional-timber/yf-recipe.mjs';
import { yfRuleBinding } from '../../src/traditional-timber/yf-rules.mjs';
import { compilePartGraphToSketchUpDsl } from '../../src/product-modeling/part-graph-compiler.mjs';

// Writes a public build_model DSL document to stdout; does not contact SketchUp.
const id='yf-qa';
const parameters={chi_mm:300,tile_detail:'surface'};
const recipe=buildYfRecipe({id,parameters});
const rolePath=process.argv.slice(2);
const details = rolePath.length === 1 && rolePath[0] === '--window-ridge';
const byId = new Map(recipe.parts.map(part => [part.id, part]));
const paths = details ? [
  [id+'-enclosure',id+'-front-opening-1'], [id+'-ridges',id+'-main-ridge']
] : [rolePath.length ? rolePath : [id+'-frame',id+'-main-column-0--1']];
const roots = paths.map(partPath => {
  let part = byId.get(id);
  const origin = [0,0,0];
  for (const step of partPath) {
    const edge = part.assembly?.children.find(child => (child.instance_id || child.part_id) === step);
    if (!edge) throw Error('Unknown original occurrence '+step);
    if (details && edge.transform) throw Error('Expected source placements by translation only.');
    if (details && edge.origin) edge.origin.forEach((distance,axis) => { origin[axis]+=distance; });
    part = byId.get(edge.part_id);
  }
  if (!part.assembly) throw Error('Select the semantic part wrapping the physical geometry.');
  return {part_id:part.id, instance_id:details ? partPath.at(-1) : 'yf-qa-selected', origin};
});
const graph={version:2,id:'yf-qa-graph',profile_id:'yf-qa-profile',units:'mm',coordinate_system:'part_local',
  product:{type:'traditional_timber',name:id},parts:recipe.parts,roots};
const doc=compilePartGraphToSketchUpDsl(graph,{version:1,profile_id:graph.profile_id,materials:recipe.materials},{includeReset:false});
for(const [i,root] of roots.entries()){
  const def=doc.operations.find(op=>op.op==='component_definition'&&op.name==='PG2_'+root.part_id);
  def.native_yf_dian={id,parameters,rule_binding:yfRuleBinding(),part_path:paths[i]};
}
process.stdout.write(JSON.stringify(doc));
