# frozen_string_literal: true
# A stand-in for the read-only observer protocol. All coordinates below are
# constructed in millimetres, converted to native inches before measurement.
require 'json'
require 'fileutils'
module Geom
  class Point
    def initialize(coords); @coords = coords; end
    def to_a; @coords; end
    def transform(t); Point.new(@coords.zip(t.origin.to_a).map(&:sum)); end
  end
  class Transformation
    attr_reader :origin
    def initialize(coords = [0,0,0]); @origin = Point.new(coords); end
    def *(other); Transformation.new(other.origin.transform(self).to_a); end
  end
end
module Sketchup
  Vertex = Struct.new(:position)
  Face = Struct.new(:vertices)
  Group = Class.new
  ComponentInstance = Struct.new(:name, :definition, :transformation, :persistent_id)
  Definition = Struct.new(:entities, :family, :get_procedure_parameters, :persistent_id) do
    def get_attribute(_dict, _name); family; end
    def procedural?; !family.nil?; end
  end
  class << self
    attr_accessor :active_model
    def version; '27.0.test'; end
  end
end
module UI
  def self.start_timer(*); @callback = Proc.new { yield }; true; end
  def self.tick; @callback.call; end
end
module AlmaSketchupMCP
  STATE_DIR = File.join(ARGV.fetch(0), 'state')
end
def part(name, family, entities, parameters = {}, origin = [0,0,0])
  @pid = (@pid || 100) + 2
  d = Sketchup::Definition.new(entities, family && 'alma.timber.yf_dian.' + family, parameters, @pid)
  t = Geom::Transformation.new(origin.map { |mm| mm / 25.4 })
  Sketchup::ComponentInstance.new(name, d, t, @pid + 1)
end
def column(key, height, diameter, center, params = {})
  vertices = [0,height].product([-1,1],[-1,1]).map do |z,x,y|
    coords = [x * diameter / 2.0, y * diameter / 2.0, z].map { |mm| mm/25.4 }
    Sketchup::Vertex.new(Geom::Point.new(coords))
  end
  shaft = part(key + '-shaft', nil, [Sketchup::Face.new(vertices)], {}, [*center,0])
  part(key, 'member.column', [shaft], params)
end
def measured_face(points)
  Sketchup::Face.new(points.map { |xyz| Sketchup::Vertex.new(Geom::Point.new(xyz.map { |v| v/25.4 })) })
end
dir,stage = ARGV
if stage == 'column'
  root = column('yf-qa-main-column-0--1', 8520, 850, [40,500], {'column_height_chi'=>28})
elsif stage=='details'
  bars=(0...9).map do |i|
    part("yf-qa-front-window-mullion-#{i}",nil,[measured_face([[0,0,0],[40,0,0],[20,0,2300]])],{},[i*400,0,0])
  end
  courses=(0...5).map do |i|
    width=i.zero? ? 16.0*400/9 : 400 * (1.0-0.2*i/4)
    shape=measured_face([[0,-width/2.0,0],[0,width/2.0,0],[100,width/2.0,5]])
    part("yf-qa-main-ridge-course-#{i}-1-0",nil,[shape],{},[-7000,0,15000+i*35])
  end
  @second_course=courses[2]
  roots=[part('yf-qa-front-opening-1','member.lattice_window',bars,{'bars'=>9}),
    part('yf-qa-main-ridge','member.tiled_ridge',courses,{'ridge_width_mm'=>400,'ridge_course_height_mm'=>35})]
else
  id = 'qa-yf-hall'
  children = [[0,-1,7920],[2,1,7800],[5,1,7920]].flat_map do |index,side,height|
    key = "#{id}-main-column-#{index}-#{side}"
    center = [index*2700, side*7137.6]
    base_vertices = [[-100,-100],[100,-100],[100,100],[-100,100]].map do |x,y|
      Sketchup::Vertex.new(Geom::Point.new([x/25.4,y/25.4,0]))
    end
    body = part(key+'-ludou-body',nil,[Sketchup::Face.new(base_vertices)])
    ludou = part(key+'-ludou',nil,[body])
    @first_body ||= body
    [column(key,height,717.75,center),part(key+'-bracket','member.bracket',[ludou],{},[*center,height])]
  end
  sections = %w[frame enclosure roof subsidiary ridges chiwei terminals].map do |name|
    part(id+'-'+name,'assembly.'+name,name=='frame' ? children : [])
  end
  root = part(id,'hall',sections,{'chi_mm'=>300,'tile_detail'=>'surface'})
end
fixture = File.join(dir,'fixture.skp')
Sketchup.active_model = Struct.new(:entities,:path).new(roots || [root],fixture)
File.write(File.join(dir,'startup.json'),JSON.generate({pid:Process.pid}))
File.write(File.join(dir,'ready.json'),JSON.generate({version:Sketchup.version,path:fixture,state:AlmaSketchupMCP::STATE_DIR}))
load File.expand_path('../../scripts/traditional-timber/qa-yf-measure.rb', __dir__)
if stage == 'hall'
  faces = Array.new(6) { Sketchup::Face.new([]) }
  output = part('generated ridge', nil, faces)
  sweep = part('ridge sweep', nil, [output])
  sweep.definition.family = 'follow_me'
  sample = AlmaYfNativeQA.linear_roof_programs([sweep])
  raise 'Nested sweep faces must be counted' unless sample == [{type:'follow_me', count:nil, output:6}]
end
loop do
  if @first_body && File.exist?(File.join(dir,'offset-bearing'))
    @first_body.transformation = Geom::Transformation.new([0,0,30.0/25.4])
  end
  if @second_course && File.exist?(File.join(dir,'offset-course'))
    @second_course.transformation=Geom::Transformation.new([-7000/25.4,0,15087/25.4])
  end
  UI.tick
  sleep 0.03
end
