system(File.join(__dir__, 'build-engine.sh'), exception: true) unless Dir.exist?(File.join(__dir__, '.engine/AevenWhisperEngine.xcframework'))

Pod::Spec.new do |s|
  s.name = 'AevenWhisper'
  s.version = '0.0.0'
  s.summary = 'Transcribes speech on the phone.'
  s.author = 'Aeven'
  s.homepage = 'https://aeven.io'
  s.license = 'UNLICENSED'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,mm,swift}'
  s.vendored_frameworks = '.engine/AevenWhisperEngine.xcframework'
  s.frameworks = 'Accelerate', 'Metal', 'MetalKit', 'Foundation'
  s.libraries = 'c++'
  s.pod_target_xcconfig = { 'HEADER_SEARCH_PATHS' => '"$(PODS_TARGET_SRCROOT)/.engine/headers"', 'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17' }
end
