/** Copy of the Notifications row in Settings › General. */

/** English dictionary; the other locales mirror its keys. */
export const en = {
  title: 'Notifications',
  description: 'Tell me on this device when a chat finishes, stops with an error, needs my answer, or a bot has a result.',
  blocked: 'Notifications for Æven are turned off in this device\'s settings.',
  info: 'Æven notifies you when a chat finishes or stops with an error, when it needs your answer, and when a bot has a result. Nothing is sent while one of your devices shows that chat. A notification names the chat, never its messages.',
  close: 'Close',
} as const

/** Keys of the row's copy. */
export type PushKey = keyof typeof en

/** Spanish dictionary. */
export const es: Record<PushKey, string> = {
  title: 'Notificaciones',
  description: 'Avísame en este dispositivo cuando un chat termine, se detenga con un error, necesite mi respuesta o un bot tenga un resultado.',
  blocked: 'Las notificaciones de Æven están desactivadas en los ajustes de este dispositivo.',
  info: 'Æven te avisa cuando un chat termina o se detiene con un error, cuando necesita tu respuesta y cuando un bot tiene un resultado. No se envía nada mientras uno de tus dispositivos muestra ese chat. Una notificación nombra el chat, nunca sus mensajes.',
  close: 'Cerrar',
}

/** Chinese dictionary. */
export const zh: Record<PushKey, string> = {
  title: '通知',
  description: '当对话完成、出错停止、需要我回复或机器人有结果时，在此设备上通知我。',
  blocked: '此设备的设置已关闭 Æven 的通知。',
  info: '当对话完成或出错停止、需要你回复，以及机器人有结果时，Æven 会通知你。你的任一设备正在显示该对话时不会发送。通知只写对话名称，不含消息内容。',
  close: '关闭',
}
