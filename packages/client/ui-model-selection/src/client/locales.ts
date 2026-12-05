/**
 * `model` namespace dictionaries.
 *
 * The model and effort LISTS are the shared popupSelect shell's, so their
 * search/loading/empty/retry copy belongs to `ui-commands`; this namespace owns
 * the seat's chooser and trigger, plus the rows the shell renders for this
 * feature.
 *
 * `trigger.selectAria` intentionally matches `trigger.fallback` but remains a
 * separate key: the visible fallback label and the accessible name of
 * an unset trigger are free to diverge per locale, and folding it into
 * `trigger.aria` would announce the degenerate "Select model, current Select
 * model".
 */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'command.description': '选择本会话使用的模型',
  'option.loadError': '目录加载失败：{message}',
  'trigger.fallback': '选择模型',
  'trigger.loading': '正在加载模型…',
  'trigger.selectAria': '选择模型',
  'trigger.aria': '选择模型，当前 {model}',
  'trigger.ariaEffort': '选择模型，当前 {model}，推理等级 {effort}',
  'trigger.tooltip': '模型与推理等级',
  'menu.aria': '模型与推理等级',
  'menu.model': '模型',
  'menu.effort': '推理等级',
  'effort.providerDefault': 'Default',
  'error.title': '选择失败',
  'error.close': '关闭',
  'error.dismiss': '好的',
  'blocked.composer': '当前模型不可用，请先选择模型',
  'switched.title': '{model} 在此不可用',
  'switched.description': '本对话已切换到 {model}。',
  'settings.placement.title': '模型选择器位置',
  'settings.placement.description': '设置模型选择器的显示位置',
  'settings.placement.menu': '在菜单中',
  'settings.placement.composer': '在输入框中',
} satisfies Record<string, string>

/** The model namespace key union. */
export type ModelKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'command.description': 'Select the model for this conversation',
  'option.loadError': 'Catalog failed to load: {message}',
  'trigger.fallback': 'Select model',
  'trigger.loading': 'Loading models…',
  'trigger.selectAria': 'Select model',
  'trigger.aria': 'Select model, current {model}',
  'trigger.ariaEffort': 'Select model, current {model}, reasoning effort {effort}',
  'trigger.tooltip': 'Model & effort',
  'menu.aria': 'Model and reasoning effort',
  'menu.model': 'Model',
  'menu.effort': 'Effort',
  'effort.providerDefault': 'Default',
  'error.title': 'Selection failed',
  'error.close': 'Close',
  'error.dismiss': 'OK',
  'blocked.composer': 'This model is unavailable — select one to continue',
  'switched.title': "{model} isn't available here",
  'switched.description': 'This conversation now uses {model}.',
  'settings.placement.title': 'Model selector location',
  'settings.placement.description': 'Sets where the model selector appears',
  'settings.placement.menu': 'In menu',
  'settings.placement.composer': 'In composer',
} satisfies Record<ModelKey, string>

/** Spanish dictionary, checked complete against the zh key set. */
export const es = {
  'command.description': 'Elige el modelo de esta conversación',
  'option.loadError': 'No se pudo cargar el catálogo: {message}',
  'trigger.fallback': 'Elegir modelo',
  'trigger.loading': 'Cargando modelos…',
  'trigger.selectAria': 'Elegir modelo',
  'trigger.aria': 'Elegir modelo, actual {model}',
  'trigger.ariaEffort': 'Elegir modelo, actual {model}, esfuerzo de razonamiento {effort}',
  'trigger.tooltip': 'Modelo y esfuerzo',
  'menu.aria': 'Modelo y esfuerzo de razonamiento',
  'menu.model': 'Modelo',
  'menu.effort': 'Esfuerzo',
  'effort.providerDefault': 'Predeterminado',
  'error.title': 'La selección falló',
  'error.close': 'Cerrar',
  'error.dismiss': 'Aceptar',
  'blocked.composer': 'Este modelo no está disponible: elige uno para continuar',
  'switched.title': '{model} no está disponible aquí',
  'switched.description': 'Esta conversación ahora usa {model}.',
  'settings.placement.title': 'Ubicación del selector de modelo',
  'settings.placement.description': 'Define dónde aparece el selector de modelo',
  'settings.placement.menu': 'En el menú',
  'settings.placement.composer': 'En el cuadro de texto',
} satisfies Record<ModelKey, string>
