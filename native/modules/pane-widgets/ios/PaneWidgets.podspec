require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'PaneWidgets'
  s.version        = package['version']
  s.summary        = package['description']
  s.license        = package['license']
  s.author         = 'Pane'
  s.homepage       = 'https://runpane.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/greenfield-inc/Pane.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # ExpoReactNativeFactoryProvider, to start React Native on a background launch (BackgroundStart.swift).
  s.dependency 'Expo'

  s.source_files = '*.swift'
  s.frameworks = 'WidgetKit', 'WatchConnectivity', 'ActivityKit'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }
end
