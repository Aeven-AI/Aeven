/** Entry point: registers the shell's one screen with React Native. */

import './src/polyfills'
import './src/errors'
import './src/dom/priority'
import { registerRootComponent } from 'expo'
import { LogBox } from 'react-native'
import { App } from './src/App'
import './src/native/store'

if (__DEV__) LogBox.ignoreAllLogs()
registerRootComponent(App)
