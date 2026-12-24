Pod::Spec.new do |s|
  s.name = 'AevenMotion'
  s.version = '0.0.0'
  s.summary = 'Moves and fades views on the compositor.'
  s.author = 'Aeven'
  s.homepage = 'https://aeven.io'
  s.license = 'UNLICENSED'
  s.platforms = { :ios => '15.1' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'Expo'
  s.source_files = '**/*.{swift,h,mm}'
  s.public_header_files = 'TextFrames.h'
  # React Native's C++ headers and language settings, for the feature flags TextFrames.mm sets.
  install_modules_dependencies(s)
end
