/** Entry point: registers the shell's one screen with React Native. */

import './src/polyfills'
import { registerRootComponent } from 'expo'
import { App } from './src/App'

registerRootComponent(App)
