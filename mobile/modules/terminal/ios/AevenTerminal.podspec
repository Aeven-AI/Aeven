system(File.join(__dir__, 'fetch-engine.sh'), exception: true) unless Dir.exist?(File.join(__dir__, '.engine/ghostty-vt.xcframework'))

Pod::Spec.new do |s|
  s.name = 'AevenTerminal'
  s.version = '0.0.0'
  s.summary = 'Draws a terminal screen with Ghostty\'s engine.'
  s.author = 'Aeven'
  s.homepage = 'https://aeven.io'
  s.license = 'UNLICENSED'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.vendored_frameworks = '.engine/ghostty-vt.xcframework'
  # The engine has no slice for a simulator on an Intel Mac.
  s.pod_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
  s.user_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
  s.frameworks = 'UIKit'
  s.swift_version = '5.9'
end
