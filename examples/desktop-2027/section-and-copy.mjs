// Supply the SketchUp installation's "HatchPatterns/Default Hatching" folder.
import path from 'node:path';
export function sectionAndCopyFixture(hatchDir) {
  const stock = [
    { id:'desk27-stone', material:'Desk27 Stone Material', hatch:'Desk27 Stone', file:'NATURAL_STONE.skh', origin:[0,0,0], size:[900,600,300], color:'#949494' },
    { id:'desk27-wood', material:'Desk27 Wood Material', hatch:'Desk27 Wood', file:'WOOD_1.skh', origin:[300,100,300], size:[250,350,900], color:'#815839' }
  ];
  const dsl = {version:1, units:'mm', operations:[
    ...stock.flatMap(s=>[
      {op:'material', name:s.material, color:s.color},
      {op:'box', id:s.id, name:s.id, material:s.material, origin:s.origin, size:s.size},
      {op:'hatch_define', name:s.hatch, path:path.join(hatchDir,s.file), properties:s.id==='desk27-wood' ? {color:'#dfaa72',uv_scale:[16,16],rotation_degrees:30} : {color:s.color}},
      {op:'hatch_assign', target:{kind:'material',ref:s.material}, pattern:s.hatch},
      {op:'hatch_assign', target:{kind:'entity',ref:s.id}, pattern:s.hatch}
    ]),
    {op:'section_plane',id:'desk27-cut',name:'QA longitudinal section',origin:[0,200,0],normal:[0,1,0]},
    {op:'entities_copy',source_refs:['desk27-wood'],destination:{scope:'model'},translate_mm:[1100,0,0]}
  ]};
  const query = {hatch_targets:stock.flatMap(s=>[{kind:'entity',ref:s.id},{kind:'material',ref:s.material}]),
    collections:stock.map(s=>({scope:'output',ref:s.id}))};
  return {dsl, query};
}
