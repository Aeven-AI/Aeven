/** Copy of the Notifications row in Settings › General. */

/** English dictionary; the other locales mirror its keys. */
export const en = {
  title: 'Notifications',
  description: 'Know when a chat finishes or needs you.',
  blocked: 'Turned off in this device\'s settings.',
  info: 'Æven notifies you when a chat finishes or stops with an error, when it needs your answer, and when a bot has a result. Nothing is sent while one of your devices shows that chat. A notification names the chat, never its messages.',
  close: 'Close',
} as const

/** Keys of the row's copy. */
export type PushKey = keyof typeof en

/** Spanish dictionary. */
export const es: Record<PushKey, string> = {
  title: 'Notificaciones',
  description: 'Entérate cuando un chat termine o te necesite.',
  blocked: 'Desactivadas en los ajustes de este dispositivo.',
  info: 'Æven te avisa cuando un chat termina o se detiene con un error, cuando necesita tu respuesta y cuando un bot tiene un resultado. No se envía nada mientras uno de tus dispositivos muestra ese chat. Una notificación nombra el chat, nunca sus mensajes.',
  close: 'Cerrar',
}

/** Chinese dictionary. */
export const zh: Record<PushKey, string> = {
  title: '通知',
  description: '对话完成或需要你时通知你。',
  blocked: '已在此设备的设置中关闭。',
  info: '当对话完成或出错停止、需要你回复，以及机器人有结果时，Æven 会通知你。你的任一设备正在显示该对话时不会发送。通知只写对话名称，不含消息内容。',
  close: '关闭',
}
