/** Form controls a browser draws itself: ranges, checkboxes, radios and selects. */

import { useRef, type ReactNode } from 'react'
import { ActionSheetIOS, Platform, Pressable, Text, View, type GestureResponderEvent } from 'react-native'
import { Picker } from '@react-native-picker/picker'
import * as Svg from 'react-native-svg'
import { compute, type Computed } from './computed'
import { dispatch, document, DomEvent, type DomElement } from './document'

export interface ControlProps { readonly element: DomElement; readonly style: Computed; readonly box: object; readonly props: Record<string, unknown>; readonly shared: object }

const number = (value: unknown, otherwise: number): number => { const read = Number(value); return value === undefined || value === '' || !Number.isFinite(read) ? otherwise : read }

function change(element: DomElement): void {
  dispatch(element, new DomEvent('input', { bubbles: true }))
  dispatch(element, new DomEvent('change', { bubbles: true }))
}

/** A slider: its rail and handle carry the styles the client gives the browser's own parts. */
export function Range({ element, box, props, shared }: ControlProps): ReactNode {
  const min = number(props['min'], 0)
  const max = Math.max(min, number(props['max'], 100))
  const value = Math.min(max, Math.max(min, number(props['value'] ?? element.fieldValue, number(props['defaultValue'], min))))
  element.fieldValue = String(value)
  const part = (name: string): Computed | undefined => { const node = element.node?.pseudo(name); return node === undefined ? undefined : compute(node) }
  const track = part('-webkit-slider-runnable-track')
  const thumb = part('-webkit-slider-thumb')
  const handle = typeof thumb?.box.width === 'number' ? thumb.box.width : 16
  const share = max === min ? 0 : (value - min) / (max - min)
  const latest = useRef({ min, max, handle, props })
  latest.current = { min, max, handle, props }
  const move = (event: GestureResponderEvent): void => {
    const now = latest.current
    if (now.props['disabled'] === true) return
    const frame = element.getBoundingClientRect()
    const room = Math.max(1, frame.width - now.handle)
    let next = now.min + Math.min(1, Math.max(0, (event.nativeEvent.pageX - frame.x - now.handle / 2) / room)) * (now.max - now.min)
    if (now.props['step'] !== 'any') { const step = number(now.props['step'], 1); next = Math.min(now.max, now.min + Math.round((next - now.min) / step) * step) }
    if (String(next) === element.fieldValue) return
    element.fieldValue = String(next)
    change(element)
    if (now.props['value'] === undefined) element.update?.()
  }
  return (
    <View
      {...shared} style={[box, { justifyContent: 'center' }]} collapsable={false}
      accessible accessibilityRole="adjustable" accessibilityValue={{ min: Math.round(min), max: Math.round(max), now: Math.round(value) }}
      onStartShouldSetResponder={() => props['disabled'] !== true} onMoveShouldSetResponder={() => props['disabled'] !== true}
      onResponderTerminationRequest={() => false} onResponderGrant={move} onResponderMove={move}
    >
      <View pointerEvents="none" style={[{ height: 4, borderRadius: 2 }, track?.box, { width: '100%', position: 'relative' }] as never}>
        <View style={[thumb?.box ?? { width: 16, height: 16, marginTop: -6, borderRadius: 8, backgroundColor: '#0075ff' }, { position: 'absolute', top: 0, left: `${share * 100}%`, marginLeft: -share * handle }] as never} />
      </View>
    </View>
  )
}

/** A checkbox or radio, as the browser draws it unless the client's styles replace its look. */
export function Check({ element, style, box, props, shared }: ControlProps): ReactNode {
  const { checked } = element
  const own = style.css['appearance'] === 'none' || style.css['-webkit-appearance'] === 'none'
  const after = element.node?.pseudo('after') ?? element.node?.pseudo('before')
  const access = { accessible: true, accessibilityRole: props['type'] === 'radio' ? 'radio' as const : 'checkbox' as const, accessibilityState: { checked: element.indeterminate ? 'mixed' as const : checked, disabled: props['disabled'] === true }, onAccessibilityTap: () => { element.click() } }
  if (own) return <View {...shared} {...access} style={box}>{after === undefined ? null : <View style={compute(after).box as never} />}</View>
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  const accent = style.css['accent-color']
  const filled = checked || element.indeterminate
  const paint = props['disabled'] === true ? dark ? '#5c5c5c' : '#b2b2b2' : accent !== undefined && accent !== 'auto' ? accent : dark ? '#99c8ff' : '#0075ff'
  const mark = dark && (accent === undefined || accent === 'auto') ? '#3b3b3b' : '#fff'
  const round = props['type'] === 'radio'
  const { width = 13, height = 13 } = style.box
  return (
    <View {...shared} {...access} style={[{ marginTop: 3, marginRight: 3, marginBottom: 3, marginLeft: 4 }, box] as never}>
      <Svg.Svg width={width as number} height={height as number} viewBox="0 0 13 13">
        <Svg.Rect x={0.5} y={0.5} width={12} height={12} rx={round ? 6 : 2} fill={filled && !round ? paint : dark ? '#3b3b3b' : '#fff'} stroke={filled ? paint : dark ? '#858585' : '#767676'} strokeWidth={1} />
        {round && checked ? <Svg.Circle cx={6.5} cy={6.5} r={3.5} fill={paint} /> : null}
        {!round && element.indeterminate ? <Svg.Path d="M3 6.5h7" stroke={mark} strokeWidth={2} /> : !round && checked ? <Svg.Path d="M2.8 6.8 5.4 9.4 10.3 3.6" stroke={mark} strokeWidth={2} fill="none" /> : null}
      </Svg.Svg>
    </View>
  )
}

export interface Option { readonly value: string; readonly label: string; readonly disabled: boolean }

/** A select: the closed field in the client's styles, and the phone's own list of choices. */
export function Select({ element, style, box, props, shared, options }: ControlProps & { options: readonly Option[] }): ReactNode {
  const value = props['value'] === undefined ? element.fieldValue === '' ? String(props['defaultValue'] ?? options[0]?.value ?? '') : element.fieldValue : String(props['value'])
  element.fieldValue = value
  const disabled = props['disabled'] === true
  const choose = (next: string): void => {
    if (next === value) return
    element.fieldValue = next
    change(element)
    if (props['value'] === undefined) element.update?.()
  }
  const arrow = style.css['appearance'] === 'none' && !(style.css['background-image'] ?? 'none').startsWith('url')
  const cover = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const
  return (
    <View {...shared} style={[box, { flexDirection: 'row', alignItems: 'center' }] as never} accessibilityState={{ disabled }}>
      <Text numberOfLines={1} style={[style.text, { flex: 1 }] as never}>{options.find(option => option.value === value)?.label ?? ''}</Text>
      {arrow ? null : <Svg.Svg width={12} height={12} viewBox="0 0 12 12"><Svg.Path d="M3 4.5L6 7.5L9 4.5" stroke="#969696" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg.Svg>}
      {disabled ? null : Platform.OS === 'ios'
        ? <Pressable style={cover} onPress={() => {
            ActionSheetIOS.showActionSheetWithOptions({ options: [...options.map(option => option.label), 'OK'], cancelButtonIndex: options.length, disabledButtonIndices: options.flatMap((option, index) => option.disabled ? [index] : []) }, (index) => { const option = options[index]; if (option !== undefined) choose(option.value) })
          }} />
        : <Picker mode="dialog" selectedValue={value} onValueChange={(next) => { choose(String(next)) }} style={[cover, { opacity: 0 }] as never}>{options.map(option => <Picker.Item key={option.value} label={option.label} value={option.value} enabled={!option.disabled} />)}</Picker>}
    </View>
  )
}
