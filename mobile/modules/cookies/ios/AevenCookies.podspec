Pod::Spec.new do |s|
  s.name = 'AevenCookies'
  s.version = '0.0.0'
  s.summary = 'Stores the cookies the moment they change.'
  s.author = 'Aeven'
  s.homepage = 'https://aeven.io'
  s.license = 'UNLICENSED'
  s.platforms = { :ios => '15.1' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
