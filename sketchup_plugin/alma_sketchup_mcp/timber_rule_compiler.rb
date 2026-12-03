# frozen_string_literal: true

require 'digest'
require 'json'
require 'tmpdir'

module AlmaSketchupMCP
  module TimberRuleCompiler
    extend self
    MAX_RECIPE_BYTES = 96 * 1024 * 1024
    MAX_REQUEST_BYTES = 2 * 1024 * 1024

    def compile(request)
      input = JSON.generate(request)
      raise ArgumentError, 'Timber source exceeds 2 MiB' if input.bytesize > MAX_REQUEST_BYTES
      raise ArgumentError, 'Unknown timber rule kind' unless %w[traditional_assembly traditional_timber].include?(request['kind'])
      descriptor = File.join(AlmaSketchupMCP::STATE_DIR, 'timber-rule-runtime.json')
      raise 'Configure the SketchUp 2027 service bundle to install its local timber rules.' unless File.file?(descriptor)
      config = JSON.parse(File.binread(descriptor, 32_768))
      worker = File.realpath(config.fetch('worker'))
      executable = File.realpath(config.fetch('executable'))
      unless config['version'] == 1 && File.basename(worker) == 'native-rule-worker.mjs' &&
             File.file?(executable) && Digest::SHA256.file(worker).hexdigest == config['worker_sha256']
        raise 'The configured timber rules changed. Reconfigure the matching service bundle.'
      end
      key = [worker, config['worker_sha256'], Digest::SHA256.hexdigest(input)]
      return @cached_recipe if key == @cached_key

      recipe = Dir.mktmpdir('sketchup-timber-') do |dir|
        source = File.join(dir, 'request.json')
        output = File.join(dir, 'recipe.json')
        errors = File.join(dir, 'errors.txt')
        File.binwrite(source, input)
        pid = Process.spawn({ 'NODE_OPTIONS' => nil, 'NODE_PATH' => nil }, [executable, executable], worker,
                            in: source, out: output, err: errors)
        deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 90
        until (exit_state = Process.waitpid2(pid, Process::WNOHANG))
          if Process.clock_gettime(Process::CLOCK_MONOTONIC) >= deadline
            Process.kill('KILL', pid)
            Process.waitpid(pid)
            raise 'Local timber rule calculation exceeded 90 seconds.'
          end
          sleep 0.03
        end
        raise "Timber rule calculation failed: #{File.read(errors, 4096)}" unless exit_state.last.success?
        raise 'Invalid timber recipe size' unless File.size(output).between?(2, MAX_RECIPE_BYTES)
        JSON.parse(File.binread(output))
      end
      raise 'Invalid timber recipe root' unless recipe['root_id'] == request['id'] && recipe['parts'].is_a?(Array)
      @cached_recipe = deep_freeze(recipe)
      @cached_key = key
      @cached_recipe
    end

    def deep_freeze(value)
      case value
      when Array then value.each { |item| deep_freeze(item) }
      when Hash then value.each_value { |item| deep_freeze(item) }
      end
      value.freeze
    end
    private :deep_freeze
  end
end
