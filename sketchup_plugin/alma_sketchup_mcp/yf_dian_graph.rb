# frozen_string_literal: true

require 'digest'
require 'json'

module AlmaSketchupMCP
  # A path names placements, including a placement of a shared definition.
  # Never change the shared source definition when replacing one occurrence.
  module YfDianGraph
    extend self

    def index(recipe)
      recipe.fetch('parts').to_h { |part| [part.fetch('id'), part] }
    end

    def occurrence(edge)
      edge['instance_id'] || edge.fetch('part_id')
    end

    def resolve(parts, root, path)
      current = parts.fetch(root)
      placement = nil
      path.each do |step|
        children = current.fetch('assembly').fetch('children')
        candidates = children.select { |child| occurrence(child) == step }
        raise ArgumentError, "Unknown or ambiguous YF occurrence #{step}" unless candidates.length == 1
        placement = candidates.first
        current = parts.fetch(placement.fetch('part_id'))
      end
      [current, placement]
    end

    def part_alias(path, part_id)
      'yf-local-' + Digest::SHA256.hexdigest(JSON.generate([path, part_id]))
    end

    # Replace one full subtree, including the reference's placement transform.
    # Only its ancestor chain is forked. Everything else retains its original
    # definition and transforms, also when ancestors repeat in the graph.
    def replace_subtrees(recipe, replacements)
      return [recipe, {}] if replacements.empty?
      source = index(recipe)
      root = recipe.fetch('root_id')
      additions = {}
      children = {}
      branches = {}
      replacements.each do |replacement|
        path = replacement.fetch(:path)
        raise ArgumentError, 'A member path must select a descendant' if path.empty?
        original, = resolve(source, root, path)
        changed = replacement.fetch(:recipe)
        updated = index(changed)
        selected, placement = resolve(updated, changed.fetch('root_id'), path)
        raise ArgumentError, 'The selected occurrence changed semantic role' unless selected['role'] == original['role']
        branch = branches
        path.each do |key|
          raise ArgumentError, 'Overlapping YF overrides' if branch.key?(:replacement)
          branch = (branch[key] ||= {})
        end
        raise ArgumentError, 'Duplicate or overlapping YF overrides' unless branch.empty?
        copy = lambda do |id|
          key = part_alias(path, id)
          next key if additions.key?(key)
          part = updated.fetch(id).merge('id' => key, 'yf_source_part_id' => updated.fetch(id).fetch('yf_source_part_id', id))
          part['yf_design'] ||= changed.fetch('parameters',{})
          part['yf_dimensions'] ||= changed.fetch('native_member_fields',{}).fetch(id,{})
          part['yf_dimension_overrides'] ||= changed.fetch('native_member_edits',{}).fetch(id,{})
          if part['assembly']
            refs = part['assembly'].fetch('children').map { |edge| edge.merge('part_id' => copy.call(edge.fetch('part_id')), 'instance_id' => occurrence(edge)) }
            part = part.merge('assembly' => part['assembly'].merge('children' => refs))
          end
          additions[key] = part
          key
        end
        key = copy.call(selected.fetch('id'))
        # Use a unique placement key for native control substitution. Keep the
        # original occurrence name and source IDs on the scoped definitions.
        children[key] = replacement[:definition] if replacement[:definition]
        branch[:replacement] = placement.merge('part_id' => key, 'instance_id' => path.last)
      end
      rewrite = lambda do |id, branch, path|
        base = source.fetch(id)
        edges = base.fetch('assembly').fetch('children').map do |edge|
          step = occurrence(edge)
          node = branch[step]
          next edge unless node
          next node[:replacement] if node.key?(:replacement)
          edge.merge('part_id' => rewrite.call(edge.fetch('part_id'), node, path + [step]), 'instance_id' => step)
        end
        key = path.empty? ? id : part_alias(path, '@ancestor')
        additions[key] = base.merge('id' => key, 'yf_source_part_id' => base.fetch('yf_source_part_id',id), 'assembly' => base['assembly'].merge('children' => edges))
        key
      end
      rewrite.call(root, branches, [])
      [recipe.merge('parts' => source.merge(additions).values), children]
    end
  end
end
