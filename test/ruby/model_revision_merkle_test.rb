# frozen_string_literal: true

require 'json'
require 'tmpdir'

repo_root = File.expand_path('../..', __dir__)
support_dir = File.join(__dir__, 'support')
ENV['HOME'] = Dir.mktmpdir('alma-model-revision-')
$LOAD_PATH.unshift(support_dir)
require File.join(repo_root, 'sketchup_plugin', 'alma_sketchup_mcp')

FakeRevisionTransformation = Struct.new(:values) do
  def to_a
    values
  end
end

FakeRevisionMaterial = Struct.new(:name)

class FakeRevisionAttributeDictionary
  attr_reader :name

  def initialize(name, entries)
    @name = name
    @entries = entries
  end

  def each_pair(&block)
    @entries.each_pair(&block)
  end
end

class FakeRevisionDefinition
  attr_reader :name, :persistent_id, :entities

  def initialize(name:, persistent_id:, entities: [], reference: nil)
    @name = name
    @persistent_id = persistent_id
    @entities = entities
    @reference = reference
  end

  def get_attribute(dictionary, key)
    return @reference if dictionary == 'AlmaSketchupMCP' && key == 'id'

    nil
  end

  def attribute_dictionaries
    nil
  end
end

class Sketchup::Group
  attr_reader :persistent_id, :entityID, :definition
  attr_accessor :name, :transformation

  def initialize(persistent_id:, definition:, name: '', transformation: nil, entity_id: persistent_id, reference: nil, material_name: nil, attributes: nil)
    @persistent_id = persistent_id
    @entityID = entity_id
    @definition = definition
    @name = name
    @reference = reference
    @material_name = material_name
    @attributes = attributes
    @transformation = transformation || FakeRevisionTransformation.new(identity_matrix)
  end

  def get_attribute(dictionary, key)
    return @reference if dictionary == 'AlmaSketchupMCP' && key == 'id'

    nil
  end

  def attribute_dictionaries
    return nil unless @attributes

    @attributes.map { |dictionary, entries| FakeRevisionAttributeDictionary.new(dictionary, entries) }
  end

  def hidden?
    false
  end

  def locked?
    false
  end

  def material
    @material_name && FakeRevisionMaterial.new(@material_name)
  end

  def layer
    nil
  end

  private

  def identity_matrix
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  end
end

class Sketchup::ComponentInstance
  attr_reader :persistent_id, :entityID, :definition
  attr_accessor :name, :transformation

  def initialize(persistent_id:, definition:, name: '', transformation: nil, entity_id: persistent_id, reference: nil, material_name: nil, attributes: nil)
    @persistent_id = persistent_id
    @entityID = entity_id
    @definition = definition
    @name = name
    @reference = reference
    @material_name = material_name
    @attributes = attributes
    @transformation = transformation || FakeRevisionTransformation.new(identity_matrix)
  end

  def get_attribute(dictionary, key)
    return @reference if dictionary == 'AlmaSketchupMCP' && key == 'id'

    nil
  end

  def attribute_dictionaries
    return nil unless @attributes

    @attributes.map { |dictionary, entries| FakeRevisionAttributeDictionary.new(dictionary, entries) }
  end

  def hidden?
    false
  end

  def locked?
    false
  end

  def material
    @material_name && FakeRevisionMaterial.new(@material_name)
  end

  def layer
    nil
  end

  private

  def identity_matrix
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  end
end

FakeRevisionModel = Struct.new(:entities)

def check!(condition, message)
  raise message unless condition
end

def empty_snapshot
  {
    'totals' => { 'groups' => 0, 'instances' => 1_000, 'faces' => 0, 'edges' => 0, 'vertices' => 0 },
    'materials' => [],
    'tags' => [],
    'scenes' => [],
    'classification_schemas' => [],
    'component_definition_summaries' => [],
    'image_references' => []
  }
end

empty_definition = FakeRevisionDefinition.new(name: 'Empty', persistent_id: 10, entities: [])
shared_children = 200.times.map do |index|
  Sketchup::ComponentInstance.new(persistent_id: 20_000 + index, definition: empty_definition, name: "child-#{index}")
end
shared_definition = FakeRevisionDefinition.new(name: 'Shared', persistent_id: 20, entities: shared_children)
root_instances = 1_000.times.map do |index|
  Sketchup::ComponentInstance.new(persistent_id: 100_000 + index, definition: shared_definition, name: "root-#{index}")
end
model = FakeRevisionModel.new(root_instances)

first = AlmaSketchupMCP.session_model_revision_report(model, empty_snapshot)
second = AlmaSketchupMCP.session_model_revision_report(model, empty_snapshot)

tests = 0
tests += 1; check!(first['strategy'] == 'definition-merkle.v2', 'revision strategy must be versioned')
tests += 1; check!(AlmaSketchupMCP::MODEL_REVISION_UNIQUE_ENTITY_LIMIT == 1_000_000, 'default unique-entity safety limit must cover the accepted real-model corpus')
tests += 1; check!(first['complete'] == true, 'shared-definition graph must be completely covered')
tests += 1; check!(first['recursive_total_seen'] == 201_000, 'logical occurrence count must expand shared definitions')
tests += 1; check!(first['recursive_indexed'] == 201_000, 'complete coverage must bind indexed count to logical count')
tests += 1; check!(first['unique_entities'] == 1_200, 'shared definition entities must be fingerprinted once')
tests += 1; check!(first['reachable_definitions'] == 2, 'reachable definitions must be counted once')
tests += 1; check!(first['model_revision'] == second['model_revision'], 'unchanged graph must produce a deterministic revision')
tests += 1; check!(first.values_at('model_revision','geometry_digest') == [
  'sha256:38bcd737ec6db8c27e84d0ee88d88d22103c56be967777eea9c3f18dbcf892fc',
  'sha256:c85c8e67e8fb6083426de7082db405aa01e30b918f35f19516a7db08dd7a4c06'
], 'definition-merkle.v2 must reproduce the earlier signed field representation')

reopened_definition_a = FakeRevisionDefinition.new(name: 'Reopened', persistent_id: 40, entities: [])
reopened_definition_b = FakeRevisionDefinition.new(name: 'Reopened', persistent_id: 40, entities: [])
reopened_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 40_001, entity_id: 501, definition: reopened_definition_a, name: 'stable-instance')
])
reopened_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 40_001, entity_id: 9_501, definition: reopened_definition_b, name: 'stable-instance')
])
reopened_revision_a = AlmaSketchupMCP.session_model_revision_report(reopened_a, empty_snapshot)
reopened_revision_b = AlmaSketchupMCP.session_model_revision_report(reopened_b, empty_snapshot)
tests += 1; check!(reopened_revision_a['model_revision'] == reopened_revision_b['model_revision'], 'process-local entityID drift must not change a persistent-identity model revision')

custom_reference_entity_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 801, reference: 'stable-custom-entity', definition: reopened_definition_a)
])
custom_reference_entity_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 9_801, reference: 'stable-custom-entity', definition: reopened_definition_b)
])
custom_reference_revision_a = AlmaSketchupMCP.session_model_revision_report(custom_reference_entity_a, empty_snapshot)
custom_reference_revision_b = AlmaSketchupMCP.session_model_revision_report(custom_reference_entity_b, empty_snapshot)
tests += 1; check!(custom_reference_revision_a['model_revision'] == custom_reference_revision_b['model_revision'], 'process-local entityID drift must not change a custom-reference entity revision')

permuted_definition_a = FakeRevisionDefinition.new(name: 'Permuted', persistent_id: 41, entities: [])
permuted_definition_b = FakeRevisionDefinition.new(name: 'Permuted', persistent_id: 41, entities: [])
permuted_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 41_001, entity_id: 601, definition: permuted_definition_a, name: 'first'),
  Sketchup::ComponentInstance.new(persistent_id: 41_002, entity_id: 602, definition: permuted_definition_a, name: 'second')
])
permuted_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 41_002, entity_id: 9_602, definition: permuted_definition_b, name: 'second'),
  Sketchup::ComponentInstance.new(persistent_id: 41_001, entity_id: 9_601, definition: permuted_definition_b, name: 'first')
])
permuted_revision_a = AlmaSketchupMCP.session_model_revision_report(permuted_a, empty_snapshot)
permuted_revision_b = AlmaSketchupMCP.session_model_revision_report(permuted_b, empty_snapshot)
tests += 1; check!(permuted_revision_a['model_revision'] == permuted_revision_b['model_revision'], 'enumeration order and process-local entityID drift must not change revision')

missing_identity_model = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 12_345, definition: reopened_definition_a, name: 'missing-stable-id')
])
missing_identity = AlmaSketchupMCP.session_model_revision_report(missing_identity_model, empty_snapshot)
tests += 1; check!(missing_identity['complete'] == false, 'missing persistent/custom entity identity must fail closed')
tests += 1; check!(missing_identity['blockers'].include?('entity_identity_unavailable'), 'missing stable identity blocker must be machine-readable')

duplicate_reference_model = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 20_001, reference: 'duplicate-ref', definition: reopened_definition_a),
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 20_002, reference: 'duplicate-ref', definition: reopened_definition_a)
])
duplicate_reference = AlmaSketchupMCP.session_model_revision_report(duplicate_reference_model, empty_snapshot)
tests += 1; check!(duplicate_reference['complete'] == false, 'duplicate fallback references must fail closed')
tests += 1; check!(duplicate_reference['blockers'].include?('duplicate_entity_identity'), 'duplicate stable identity blocker must be machine-readable')

cross_type_duplicate_reference_model = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: nil, entity_id: 21_001, reference: 'cross-type-ref', definition: reopened_definition_a),
  Sketchup::Group.new(persistent_id: nil, entity_id: 21_002, reference: 'cross-type-ref', definition: reopened_definition_a)
])
cross_type_duplicate_reference = AlmaSketchupMCP.session_model_revision_report(cross_type_duplicate_reference_model, empty_snapshot)
tests += 1; check!(cross_type_duplicate_reference['complete'] == false, 'duplicate fallback references across entity types must fail closed')
tests += 1; check!(cross_type_duplicate_reference['blockers'].include?('duplicate_entity_identity'), 'cross-type duplicate identity blocker must be machine-readable')

custom_definition_a = FakeRevisionDefinition.new(name: 'Custom Definition', persistent_id: nil, reference: 'definition-ref', entities: [])
custom_definition_b = FakeRevisionDefinition.new(name: 'Custom Definition', persistent_id: nil, reference: 'definition-ref', entities: [])
custom_definition_model_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 42_001, entity_id: 701, definition: custom_definition_a)
])
custom_definition_model_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 42_001, entity_id: 9_701, definition: custom_definition_b)
])
custom_definition_revision_a = AlmaSketchupMCP.session_model_revision_report(custom_definition_model_a, empty_snapshot)
custom_definition_revision_b = AlmaSketchupMCP.session_model_revision_report(custom_definition_model_b, empty_snapshot)
tests += 1; check!(custom_definition_revision_a['complete'] == true, 'unique custom definition reference must be accepted as stable identity')
tests += 1; check!(custom_definition_revision_a['model_revision'] == custom_definition_revision_b['model_revision'], 'custom definition reference must remain stable across process-local identity drift')

missing_definition_identity = FakeRevisionDefinition.new(name: 'Name Is Not Identity', persistent_id: nil, entities: [])
missing_definition_identity_model = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 43_001, definition: missing_definition_identity)
])
missing_definition_identity_revision = AlmaSketchupMCP.session_model_revision_report(missing_definition_identity_model, empty_snapshot)
tests += 1; check!(missing_definition_identity_revision['complete'] == false, 'definition name alone must not be accepted as stable identity')
tests += 1; check!(missing_definition_identity_revision['blockers'].include?('definition_identity_unavailable'), 'missing definition identity blocker must be machine-readable')

duplicate_definition_a = FakeRevisionDefinition.new(name: 'Duplicate A', persistent_id: 44, entities: [])
duplicate_definition_b = FakeRevisionDefinition.new(name: 'Duplicate B', persistent_id: 44, entities: [])
duplicate_definition_identity_model = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 44_001, definition: duplicate_definition_a),
  Sketchup::ComponentInstance.new(persistent_id: 44_002, definition: duplicate_definition_b)
])
duplicate_definition_identity_revision = AlmaSketchupMCP.session_model_revision_report(duplicate_definition_identity_model, empty_snapshot)
tests += 1; check!(duplicate_definition_identity_revision['complete'] == false, 'duplicate definition identity must fail closed')
tests += 1; check!(duplicate_definition_identity_revision['blockers'].include?('duplicate_definition_identity'), 'duplicate definition identity blocker must be machine-readable')

attribute_order_a = {
  'z_dictionary' => { 'second' => 2, 'first' => 1 },
  'a_dictionary' => { 'nested' => { 'b' => true, 'a' => false } }
}
attribute_order_b = {
  'a_dictionary' => { 'nested' => { 'a' => false, 'b' => true } },
  'z_dictionary' => { 'first' => 1, 'second' => 2 }
}
tests += 1; check!(AlmaSketchupMCP.revision_json(attribute_order_a) == AlmaSketchupMCP.revision_json(attribute_order_b), 'attribute dictionary/key enumeration order must not change canonical revision input')

material_model_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 45_001, definition: reopened_definition_a, material_name: 'Red')
])
material_model_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(persistent_id: 45_001, definition: reopened_definition_b, material_name: 'Blue')
])
tests += 1; check!(AlmaSketchupMCP.session_model_revision(material_model_a, empty_snapshot) != AlmaSketchupMCP.session_model_revision(material_model_b, empty_snapshot), 'material changes must change model revision')

attribute_model_a = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(
    persistent_id: 46_001,
    definition: reopened_definition_a,
    attributes: { 'Z' => { 'second' => 2, 'first' => 1 }, 'A' => { 'enabled' => true } }
  )
])
attribute_model_b = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(
    persistent_id: 46_001,
    definition: reopened_definition_b,
    attributes: { 'A' => { 'enabled' => true }, 'Z' => { 'first' => 1, 'second' => 2 } }
  )
])
attribute_model_changed = FakeRevisionModel.new([
  Sketchup::ComponentInstance.new(
    persistent_id: 46_001,
    definition: reopened_definition_b,
    attributes: { 'A' => { 'enabled' => true }, 'Z' => { 'first' => 1, 'second' => 3 } }
  )
])
attribute_revision_a = AlmaSketchupMCP.session_model_revision(attribute_model_a, empty_snapshot)
attribute_revision_b = AlmaSketchupMCP.session_model_revision(attribute_model_b, empty_snapshot)
attribute_revision_changed = AlmaSketchupMCP.session_model_revision(attribute_model_changed, empty_snapshot)
tests += 1; check!(attribute_revision_a == attribute_revision_b, 'attribute dictionary/key enumeration order must not change integrated revision')
tests += 1; check!(attribute_revision_a != attribute_revision_changed, 'attribute value changes must change model revision')

ring = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]
canonical_ring = AlmaSketchupMCP.revision_canonical_ring(ring)
tests += 1; check!(AlmaSketchupMCP.revision_canonical_ring(ring.rotate(2)) == canonical_ring, 'face loop start vertex drift must not change canonical ring')
tests += 1; check!(AlmaSketchupMCP.revision_canonical_ring(ring.reverse.rotate(1)) == canonical_ring, 'face loop enumeration direction drift must not change canonical ring')

face_geometry_a = {
  'type' => 'face',
  'normal' => [0, 0, 1],
  'outer_loop' => ring,
  'holes' => [[[2, 2, 0], [3, 2, 0], [3, 3, 0]], [[6, 6, 0], [7, 6, 0], [7, 7, 0]]]
}
face_geometry_b = {
  'holes' => [face_geometry_a['holes'][1].reverse.rotate(1), face_geometry_a['holes'][0].rotate(2)],
  'outer_loop' => ring.reverse.rotate(3),
  'normal' => [0, 0, 1],
  'type' => 'face'
}
canonical_face_a = AlmaSketchupMCP.revision_canonical_geometry_summary(face_geometry_a)
canonical_face_b = AlmaSketchupMCP.revision_canonical_geometry_summary(face_geometry_b)
tests += 1; check!(AlmaSketchupMCP.revision_json(canonical_face_a) == AlmaSketchupMCP.revision_json(canonical_face_b), 'face hole order and loop representation drift must not change canonical geometry')

edge_forward = { 'type' => 'edge', 'endpoints' => [[0, 0, 0], [10, 20, 30]], 'length_mm' => 37.416574 }
edge_reverse = { 'length_mm' => 37.416574, 'endpoints' => edge_forward['endpoints'].reverse, 'type' => 'edge' }
tests += 1; check!(AlmaSketchupMCP.revision_json(AlmaSketchupMCP.revision_canonical_geometry_summary(edge_forward)) == AlmaSketchupMCP.revision_json(AlmaSketchupMCP.revision_canonical_geometry_summary(edge_reverse)), 'edge endpoint direction drift must not change canonical geometry')
tests += 1; check!(AlmaSketchupMCP.revision_json(AlmaSketchupMCP.revision_canonical_geometry_summary(edge_forward)) != AlmaSketchupMCP.revision_json(AlmaSketchupMCP.revision_canonical_geometry_summary(edge_forward.merge('length_mm' => 40))), 'semantic geometry changes must still change canonical geometry')

zero_definition = FakeRevisionDefinition.new(name: 'SignedZero', persistent_id: 98701, entities: [])
zero_matrix = [0.8660254037844387, 0.49999999999999994, 0.0, 0.0,
               -0.49999999999999994, 0.8660254037844387, 0.0, 0.0,
               0.0, 0.0, 1.0, 0.0, 39.37007874015748, 47.24409448818898, 0.0, 1.0]
zero_instance = Sketchup::ComponentInstance.new(persistent_id: 98702, definition: zero_definition, transformation: FakeRevisionTransformation.new(zero_matrix.dup))
zero_model = FakeRevisionModel.new([zero_instance])
positive_zero_revision = AlmaSketchupMCP.session_model_revision_report(zero_model, empty_snapshot)
zero_instance.transformation.values[2] = -0.0
negative_zero_revision = AlmaSketchupMCP.session_model_revision_report(zero_model, empty_snapshot)
tests += 1; check!(positive_zero_revision['complete'] && negative_zero_revision['complete'], 'signed-zero normalization does not replace complete native graph coverage')
tests += 1; check!(positive_zero_revision['model_revision'] == negative_zero_revision['model_revision'], 'equal exact zero matrices must produce the same complete Merkle revision')
zero_instance.transformation.values[2] = 0.0.next_float
tests += 1; check!(AlmaSketchupMCP.session_model_revision(zero_model, empty_snapshot) != positive_zero_revision['model_revision'], 'the smallest nonzero transformation difference must still change the complete revision')
zero_instance.transformation.values[2] = 0.0
zero_instance.transformation.values[0] = zero_matrix[0].next_float
tests += 1; check!(AlmaSketchupMCP.session_model_revision(zero_model, empty_snapshot) != positive_zero_revision['model_revision'], 'nonzero one-ULP transformation differences must still change the complete revision')

root_instances.first.transformation = FakeRevisionTransformation.new(
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 25, 0, 0, 1]
)
changed = AlmaSketchupMCP.session_model_revision_report(model, empty_snapshot)
tests += 1; check!(changed['model_revision'] != first['model_revision'], 'instance transform changes must change the complete revision')
tests += 1; check!(changed['recursive_total_seen'] == first['recursive_total_seen'], 'transform changes must not corrupt logical counts')

bounded = AlmaSketchupMCP.model_revision_merkle_graph(model, empty_snapshot, unique_entity_limit: 100)
tests += 1; check!(bounded['complete'] == false, 'unique entity budget exhaustion must fail closed')
tests += 1; check!(bounded['blockers'].include?('unique_entity_limit_exceeded'), 'budget blocker must be stable and machine-readable')

cycle_definition = FakeRevisionDefinition.new(name: 'Cycle', persistent_id: 30, entities: [])
cycle_definition.entities << Sketchup::ComponentInstance.new(persistent_id: 30_001, definition: cycle_definition)
cycle_model = FakeRevisionModel.new([Sketchup::ComponentInstance.new(persistent_id: 30_002, definition: cycle_definition)])
cycle = AlmaSketchupMCP.model_revision_merkle_graph(cycle_model, empty_snapshot)
tests += 1; check!(cycle['complete'] == false, 'recursive definition cycles must fail closed')
tests += 1; check!(cycle['blockers'].include?('recursive_definition_cycle'), 'cycle blocker must be stable and machine-readable')

# Keep the legacy model cases above free of 2027 methods. The same revision
# entry point must cover each native desktop resource when the host exposes it.
class Sketchup::SectionPlane
  attr_accessor :persistent_id, :hatch_pattern
end

RevisionHatch = Struct.new(:name, :fill_color, :uv_scale, :rotation_angle,
                           :fill_pattern_file_name, :fill_texture_file_name,
                           :fill_texture_image, :pattern_bytes) do
  def save_fill_pattern_to_file(path)
    raise IOError, 'embedded pattern unreadable' unless pattern_bytes

    File.binwrite(path, pattern_bytes)
  end
end
color = Struct.new(:red, :green, :blue, :alpha).new(10, 20, 30, 255)
image = Struct.new(:width, :height, :bits_per_pixel, :data).new(1, 1, 24, 'abc')
wood = RevisionHatch.new('Wood', color, [1.0, 1.0], 0.0, 'source.pat', 'source.png', image, '*wood')
stone = RevisionHatch.new('Stone', color.dup, [1.0, 1.0], 0.0, '', '', nil, nil)
section = Sketchup::SectionPlane.new
section.persistent_id = 50_000
inner = FakeRevisionDefinition.new(name: 'Nested section', persistent_id: 50_001, entities: [section])
group = Sketchup::Group.new(persistent_id: 50_002, definition: inner)
instance = Sketchup::ComponentInstance.new(persistent_id: 50_003, definition: inner)
[group, instance].each do |entity|
  entity.singleton_class.class_eval do
    attr_accessor :hatch_pattern
    public :hatch_pattern, :hatch_pattern=
  end
end
material = Struct.new(:name, :hatch_pattern).new('Timber')
default_style = Struct.new(:hatch_pattern).new(stone.dup)
# The default style is a detached HatchPatternData without a library name.
default_style.hatch_pattern.singleton_class.undef_method(:name)
crs_fields = (AlmaSketchupMCP::CRS_TEXT_FIELDS + AlmaSketchupMCP::CRS_NUMERIC_FIELDS).map(&:to_sym)
crs = Struct.new(*crs_fields, :map_unit, :x_axis).new
crs.name = 'EPSG:27700'
crs.map_unit = Struct.new(:name, :conversion).new('metre', 1)
crs.x_axis = Struct.new(:x, :y).new(1.0, 0.0)
desktop = Struct.new(:entities, :hatch_patterns, :rendering_options, :materials, :crs_location, :georeferenced?)
                .new([group, instance], [wood, stone], default_style, [material], crs, false)
report = -> { AlmaSketchupMCP.session_model_revision_report(desktop, empty_snapshot) }
before = report.call
check!(before['complete'], 'native resources must be completely covered')
desktop.hatch_patterns.reverse!
tests += 1; check!(before == report.call, 'resource enumeration order must not affect revision')
[
  [wood, :pattern_bytes, '*wood2'], [image, :data, 'xyz'], [wood, :uv_scale, [2, 3]],
  [wood, :rotation_angle, 45.0], [wood.fill_color, :alpha, 100],
  [stone, :name, 'Unused stone'], [default_style.hatch_pattern, :rotation_angle, 90.0],
  [material, :hatch_pattern, wood], [group, :hatch_pattern, wood],
  [instance, :hatch_pattern, stone], [section, :hatch_pattern, wood],
  [crs, :northings, 100.25], [crs.map_unit, :conversion, 0.3048], [crs.x_axis, :y, 0.6],
  [desktop, :crs_location, nil]
].each do |object, field, changed_value|
  previous = object.public_send(field)
  object.public_send("#{field}=", changed_value)
  changed_report = report.call
  check!(changed_report['complete'] && changed_report['model_revision'] != before['model_revision'],
         "#{object.class} #{field} edit must change the complete revision")
  object.public_send("#{field}=", previous)
  tests += 1; check!(before == report.call, "restoring #{field} must restore the revision")
end
wood.pattern_bytes = nil
unreadable = report.call
tests += 1; check!(!unreadable['complete'] && unreadable['blockers'].include?('desktop_2027_resources_unavailable'),
                   'an unreadable embedded pattern must block guarded writes')

# Same stored graph exposed through the 2026 and 2027 desktop surfaces.
before_api = FakeRevisionModel.new(reopened_a.entities)
after_api = FakeRevisionModel.new(reopened_a.entities)
def after_api.crs_location; nil; end
def after_api.georeferenced?; false; end
def AlmaSketchupMCP.desktop_crs_data(_location); nil; end unless AlmaSketchupMCP.respond_to?(:desktop_crs_data)
old_report=AlmaSketchupMCP.session_model_revision_report(before_api,empty_snapshot)
new_report=AlmaSketchupMCP.session_model_revision_report(after_api,empty_snapshot,pre_desktop:true)
tests += 1; check!(new_report['complete'] && new_report['model_revision'] != old_report['model_revision'],'2027 full revision must cover its additional resources')
tests += 1; check!(new_report['pre_desktop_revision']==old_report['model_revision'] && new_report['geometry_digest']==old_report['geometry_digest'],'the complete 2026 checksum must be reproduced for unchanged native geometry')
altered=empty_snapshot.merge('materials'=>[{'name'=>'manual edit'}])
changed=AlmaSketchupMCP.session_model_revision_report(after_api,altered,pre_desktop:true)
tests += 1; check!(changed['pre_desktop_revision']!=old_report['model_revision'],'cross-version projection cannot remove material changes')

puts JSON.generate({
  ok: true,
  tests: tests,
  strategy: first['strategy'],
  unique_entity_limit: AlmaSketchupMCP::MODEL_REVISION_UNIQUE_ENTITY_LIMIT,
  logical_occurrences: first['recursive_total_seen'],
  unique_entities: first['unique_entities'],
  shared_definition_expansion_materialized: false,
  transform_change_detected: true,
  process_local_entity_id_ignored: true,
  custom_reference_entity_id_stable: true,
  enumeration_order_independent: true,
  missing_stable_identity_failed_closed: true,
  duplicate_fallback_identity_failed_closed: true,
  cross_type_duplicate_identity_failed_closed: true,
  custom_definition_identity_stable: true,
  missing_definition_identity_failed_closed: true,
  duplicate_definition_identity_failed_closed: true,
  attribute_order_independent: true,
  material_change_detected: true,
  attribute_change_detected: true,
  face_loop_order_independent: true,
  edge_direction_independent: true,
  semantic_geometry_change_detected: true,
  unique_limit_failed_closed: true,
  recursive_cycle_failed_closed: true
})
