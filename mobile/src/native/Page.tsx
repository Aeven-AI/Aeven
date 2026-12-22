/** The room the client is drawn in: the window, less the keyboard while that is up. */

import { useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { KeyboardEvents } from 'react-native-keyboard-controller'
import { DomEvent, window } from '../dom/document'
import { coverFoot } from '../dom/env'

export function Page({ children }: { children: ReactNode }): ReactNode {
  const [foot, setFoot] = useState(0)
  useEffect(() => {
    const cover = (points: number): void => { coverFoot(points); setFoot(points); window.dispatchEvent(new DomEvent('resize')) }
    const up = KeyboardEvents.addListener('keyboardWillShow', (event) => { cover(event.height) })
    const down = KeyboardEvents.addListener('keyboardWillHide', () => { cover(0) })
    return () => { up.remove(); down.remove() }
  }, [])
  return <View style={{ flex: 1, paddingBottom: foot }}>{children}</View>
}
