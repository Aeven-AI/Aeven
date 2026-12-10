/**
 * The Chrome DevTools Protocol commands `@aeven/browser-engine` sends, answered inside a phone web view that has no
 * DevTools session (WKWebView, Android WebView): each command becomes a function body the mobile shell runs in the
 * page, so the engine's locators, readers, pointer, and timings drive the phone's browser as they drive the desktop
 * guest and Chrome.
 *
 * The bodies run as the shell's own injected script, which a page's Content-Security-Policy does not govern, and
 * never call `eval`, which it would. Page objects a command hands back by reference live in a per-document table
 * (`window.__avnCdp`); a navigation replaces the document and with it every reference.
 *
 * Mouse and key input is dispatched as DOM events, so `isTrusted` is false: a page that acts only on trusted input,
 * or only on touch events, does not react. Frames, file uploads, and JavaScript dialogs are not reachable.
 */

/** The per-document table and helpers every body starts with. */
const PRELUDE = `
var R = window.__avnCdp;
if (!R) { R = { objects: new Map(), next: 0, nodes: new Map(), nodeIds: new WeakMap(), nextNode: 0, hover: null, down: null }; Object.defineProperty(window, '__avnCdp', { value: R }); }
function put(value) { var id = String(++R.next); R.objects.set(id, value); return id; }
function get(id) { if (!R.objects.has(id)) throw new Error('the page object is gone; the page may have navigated'); return R.objects.get(id); }
function nodeId(node) { var id = R.nodeIds.get(node); if (id === undefined) { id = ++R.nextNode; R.nodeIds.set(node, id); R.nodes.set(id, node); } return id; }
function remote(value, byValue) {
  var type = typeof value;
  if (byValue) { if (value === undefined) return { type: 'undefined' }; return { type: type, value: JSON.parse(JSON.stringify(value)) }; }
  if (value === null || (type !== 'object' && type !== 'function')) return { type: type, value: value };
  return { type: type, objectId: put(value) };
}
function fail(error) { return { exceptionDetails: { text: error && error.message ? String(error.message) : String(error), exception: { description: String(error) } } }; }
function scrollFrom(start, dx, dy) {
  function takes(element) {
    // The body's overflow belongs to the viewport unless the root element sets its own.
    if (element === document.body && getComputedStyle(document.documentElement).overflowY === 'visible') return false;
    var style = getComputedStyle(element);
    if (dy !== 0 && /(auto|scroll|overlay)/.test(style.overflowY) && (dy > 0 ? element.scrollTop + element.clientHeight < element.scrollHeight - 1 : element.scrollTop > 0)) return true;
    return dx !== 0 && /(auto|scroll|overlay)/.test(style.overflowX) && (dx > 0 ? element.scrollLeft + element.clientWidth < element.scrollWidth - 1 : element.scrollLeft > 0);
  }
  var node = start;
  while (node && node !== document.documentElement && !takes(node)) node = node.parentElement;
  (node && node !== document.documentElement ? node : (document.scrollingElement || document.documentElement)).scrollBy({ left: dx, top: dy, behavior: 'instant' });
}
function deepActive() { var element = document.activeElement; while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement; return element; }
function editable(element) {
  if (!element) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
  if (element instanceof HTMLInputElement) return !element.readOnly && !element.disabled && !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test(element.type);
  return false;
}
`

/**
 * The tail that turns a run's value into a CDP evaluation result.
 * @param byValue - whether the value is returned as JSON rather than as a reference.
 * @param awaitPromise - whether a promise is awaited first.
 * @returns statements that return the result.
 */
function resultTail(byValue: boolean, awaitPromise: boolean): string {
  const settle = `function (value) { try { return { result: remote(value, ${String(byValue)}) }; } catch (error) { return fail(error); } }`
  return awaitPromise ? `return Promise.resolve(value).then(${settle}, fail);` : `return (${settle})(value);`
}

/** Expressions already classified, so a repeated one is not compiled again. */
const forms = new Map<string, string>()
/** How many classified expressions are kept. */
const FORM_CACHE_LIMIT = 64

/**
 * The function body that runs one `Runtime.evaluate` expression and returns its value. CDP evaluates a program and
 * answers its completion value; a body can only return, so an expression returns itself and a program (statements,
 * like the overlay installer `if (...) { ... } true`) runs for its effect.
 * @param expression - the CDP expression.
 * @returns the body.
 */
function bodyOf(expression: string): string {
  const known = forms.get(expression)
  if (known !== undefined) return known
  const asExpression = `return (\n${expression}\n)`
  let body: string
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- compiled only to tell an expression from a program in this page; never called
    void new Function(asExpression)
    body = asExpression
  } catch {
    try {
      // oxlint-disable-next-line typescript/no-implied-eval -- the same check for a program
      void new Function(expression)
      body = expression
    } catch (error) {
      // Neither parses: the page answers with the syntax error at once instead of failing to run the script at all.
      body = `throw new SyntaxError(${JSON.stringify(error instanceof Error ? error.message : String(error))});`
    }
  }
  if (forms.size >= FORM_CACHE_LIMIT) forms.clear()
  forms.set(expression, body)
  return body
}

/**
 * The page script of one evaluation.
 * @param params - the `Runtime.evaluate` parameters the engine sends.
 * @returns the body.
 */
function evaluateBody(params: { expression?: unknown; returnByValue?: unknown; awaitPromise?: unknown }): string {
  return `${PRELUDE}
var value;
try { value = (function () { ${bodyOf(String(params.expression))}
})(); } catch (error) { return fail(error); }
${resultTail(params.returnByValue === true, params.awaitPromise === true)}`
}

/** One argument of `Runtime.callFunctionOn`. */
interface CallArgument { readonly value?: unknown; readonly objectId?: string }

/**
 * The page script of one function call.
 * @param params - the `Runtime.callFunctionOn` parameters the engine sends.
 * @returns the body.
 */
function callBody(params: {
  objectId?: unknown
  functionDeclaration?: unknown
  arguments?: unknown
  returnByValue?: unknown
  awaitPromise?: unknown
}): string {
  const args = (Array.isArray(params.arguments) ? params.arguments as CallArgument[] : []).map(arg =>
    typeof arg.objectId === 'string' ? `get(${JSON.stringify(arg.objectId)})` : 'value' in arg ? JSON.stringify(arg.value ?? null) : 'undefined')
  const self = typeof params.objectId === 'string' ? `get(${JSON.stringify(params.objectId)})` : 'undefined'
  return `${PRELUDE}
var value;
try { value = (${String(params.functionDeclaration)}
).apply(${self}, [${args.join(', ')}]); } catch (error) { return fail(error); }
${resultTail(params.returnByValue === true, params.awaitPromise === true)}`
}

/**
 * Mouse input as DOM events: hover transitions, press and focus, the click a release completes, and wheel scrolling.
 * A wheel scrolls the nearest ancestor that can still move in its direction, else the page, as a browser chains
 * scrolling, and at once: the engine returns when two samples 50 ms apart agree, and WebKit's smooth scroll may not
 * have moved by the first.
 */
const MOUSE_BODY = `
var x = p.x, y = p.y, target = document.elementFromPoint(x, y);
while (target && target.shadowRoot) { var inner = target.shadowRoot.elementFromPoint(x, y); if (!inner || inner === target) break; target = inner; }
if (!target) target = document.body || document.documentElement;
var bits = p.modifiers || 0, button = p.button === 'right' ? 2 : p.button === 'middle' ? 1 : 0;
function init(extra) {
  var options = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: button, buttons: p.buttons || 0, detail: p.clickCount || 0, altKey: !!(bits & 1), ctrlKey: !!(bits & 2), metaKey: !!(bits & 4), shiftKey: !!(bits & 8) };
  for (var key in extra) options[key] = extra[key];
  return options;
}
function pointer(type, on, extra) { if (typeof PointerEvent !== 'function') return true; var options = init(extra); options.pointerId = 1; options.pointerType = 'mouse'; options.isPrimary = true; return on.dispatchEvent(new PointerEvent(type, options)); }
function mouse(type, on, extra) { return on.dispatchEvent(new MouseEvent(type, init(extra))); }
switch (p.type) {
  case 'mouseMoved': {
    var previous = R.hover && R.hover.isConnected ? R.hover : null;
    if (previous !== target) {
      if (previous) { pointer('pointerout', previous, { relatedTarget: target }); mouse('mouseout', previous, { relatedTarget: target }); mouse('mouseleave', previous, { bubbles: false, relatedTarget: target }); }
      pointer('pointerover', target, { relatedTarget: previous }); mouse('mouseover', target, { relatedTarget: previous }); mouse('mouseenter', target, { bubbles: false, relatedTarget: previous });
      R.hover = target;
    }
    pointer('pointermove', target); mouse('mousemove', target);
    return {};
  }
  case 'mousePressed': {
    var proceed = pointer('pointerdown', target);
    proceed = mouse('mousedown', target) && proceed;
    if (proceed && button === 0) {
      var focusable = target.closest ? target.closest('input, textarea, select, button, a[href], summary, [tabindex], [contenteditable=""], [contenteditable="true"]') : null;
      if (focusable && typeof focusable.focus === 'function') focusable.focus({ preventScroll: true });
      else { var active = deepActive(); if (active && active !== document.body && typeof active.blur === 'function' && !active.contains(target)) active.blur(); }
    }
    R.down = target;
    return {};
  }
  case 'mouseReleased': {
    pointer('pointerup', target); mouse('mouseup', target);
    var pressed = R.down; R.down = null;
    if (pressed && pressed.isConnected && (pressed === target || pressed.contains(target) || target.contains(pressed))) {
      if (button === 0) { mouse('click', target); if ((p.clickCount || 1) === 2) mouse('dblclick', target); }
      else if (button === 2) mouse('contextmenu', target);
      else mouse('auxclick', target);
    }
    return {};
  }
  case 'mouseWheel': {
    var scrolls = typeof WheelEvent !== 'function' || target.dispatchEvent(new WheelEvent('wheel', Object.assign(init({}), { deltaX: p.deltaX || 0, deltaY: p.deltaY || 0, deltaMode: 0 })));
    if (scrolls) scrollFrom(target, p.deltaX || 0, p.deltaY || 0);
    return {};
  }
}
return {};
`

/** Text insertion at the focused editor, through the editing command a keyboard would run. */
const INSERT_BODY = `
var element = deepActive();
if (!element) return {};
var inserted = false;
try { inserted = document.execCommand('insertText', false, text); } catch (error) { inserted = false; }
if (!inserted && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
  var prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  var setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
  var start = null, end = null;
  try { start = element.selectionStart; end = element.selectionEnd; } catch (error) { start = null; }
  var current = element.value;
  if (start === null || end === null) setter.call(element, current + text);
  else { setter.call(element, current.slice(0, start) + text + current.slice(end)); try { element.setSelectionRange(start + text.length, start + text.length); } catch (error) { /* no selection on this input type */ } }
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}
return {};
`

/**
 * One key as DOM events plus the default action a keyboard would take where the page does not cancel it: a line
 * break or form submission for Enter, deletion, focus moves for Tab, caret moves in a text field, and scrolling.
 */
const KEY_BODY = `
var element = deepActive() || document.body || document.documentElement;
var bits = p.modifiers || 0, command = (bits & 2) || (bits & 4);
var init = { key: p.type === 'char' ? p.text : p.key, code: p.code || '', keyCode: p.windowsVirtualKeyCode || 0, which: p.windowsVirtualKeyCode || 0, bubbles: true, cancelable: true, composed: true, altKey: !!(bits & 1), ctrlKey: !!(bits & 2), metaKey: !!(bits & 4), shiftKey: !!(bits & 8) };
if (p.type === 'keyUp') { element.dispatchEvent(new KeyboardEvent('keyup', init)); return {}; }
function scrollPage(dx, dy) { scrollFrom(element === document.body || element === document.documentElement ? document.elementFromPoint(innerWidth / 2, innerHeight / 2) : element, dx, dy); }
if (p.type === 'char') {
  var charCode = p.text.charCodeAt(0);
  init.charCode = charCode; init.keyCode = charCode; init.which = charCode;
  if (!element.dispatchEvent(new KeyboardEvent('keypress', init))) return {};
  if (p.text === '\\r') {
    if (element instanceof HTMLTextAreaElement) document.execCommand('insertLineBreak') || document.execCommand('insertText', false, '\\n');
    else if (element.isContentEditable) document.execCommand('insertParagraph');
    else if (element instanceof HTMLInputElement && element.form && editable(element)) { if (typeof element.form.requestSubmit === 'function') element.form.requestSubmit(); else element.form.submit(); }
    else if (element instanceof HTMLButtonElement || element instanceof HTMLAnchorElement || element.getAttribute('role') === 'button' || element.getAttribute('role') === 'link') element.click();
    return {};
  }
  if (editable(element)) document.execCommand('insertText', false, p.text);
  else if (p.text === ' ') { if (element instanceof HTMLButtonElement || element.getAttribute('role') === 'button' || (element instanceof HTMLInputElement && /^(checkbox|radio|button|submit|reset)$/.test(element.type))) element.click(); else scrollPage(0, (bits & 8 ? -0.8 : 0.8) * innerHeight); }
  return {};
}
if (!element.dispatchEvent(new KeyboardEvent('keydown', init))) return {};
var field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
function moveCaret(to) { try { var position = Math.max(0, Math.min(field.value.length, to)); if (bits & 8) field.setSelectionRange(Math.min(field.selectionStart, position), Math.max(field.selectionEnd, position)); else field.setSelectionRange(position, position); } catch (error) { /* this input type has no caret */ } }
function tabbables() { return Array.prototype.filter.call(document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"]'), function (candidate) { return !candidate.disabled && candidate.tabIndex >= 0 && candidate.getClientRects().length > 0 && !(candidate instanceof HTMLInputElement && candidate.type === 'hidden'); }); }
if (command && /^[acx]$/i.test(p.key)) {
  if (p.key.toLowerCase() === 'a') { if (field) field.select(); else document.execCommand('selectAll'); }
  else document.execCommand(p.key.toLowerCase() === 'c' ? 'copy' : 'cut');
  return {};
}
switch (p.key) {
  case 'Backspace': if (editable(element)) document.execCommand(command ? 'deleteWordBackward' : 'delete') || document.execCommand('delete'); return {};
  case 'Delete': if (editable(element)) document.execCommand('forwardDelete'); return {};
  case 'Tab': { var list = tabbables(), index = list.indexOf(element), next = list[index === -1 ? 0 : (index + (bits & 8 ? -1 : 1) + list.length) % list.length]; if (next) next.focus(); return {}; }
  case 'Enter': return {};
  case 'Escape': if (element !== document.body && typeof element.blur === 'function' && field) element.blur(); return {};
  case 'ArrowLeft': case 'ArrowRight': {
    var forward = p.key === 'ArrowRight';
    if (field) { var from = forward ? field.selectionEnd : field.selectionStart; moveCaret(command ? (forward ? field.value.length : 0) : from + (forward ? 1 : -1)); }
    else if (element.isContentEditable) window.getSelection().modify(bits & 8 ? 'extend' : 'move', forward ? 'forward' : 'backward', command ? 'lineboundary' : 'character');
    else scrollPage(forward ? 40 : -40, 0);
    return {};
  }
  case 'ArrowUp': case 'ArrowDown': {
    var down = p.key === 'ArrowDown';
    if (element instanceof HTMLTextAreaElement || element.isContentEditable) window.getSelection().modify(bits & 8 ? 'extend' : 'move', down ? 'forward' : 'backward', 'line');
    else if (!field) scrollPage(0, down ? 40 : -40);
    return {};
  }
  case 'Home': case 'End': {
    var end = p.key === 'End';
    if (field) moveCaret(end ? field.value.length : 0);
    else if (element.isContentEditable) window.getSelection().modify(bits & 8 ? 'extend' : 'move', end ? 'forward' : 'backward', 'lineboundary');
    else scrollPage(0, end ? 1e9 : -1e9);
    return {};
  }
  case 'PageUp': case 'PageDown': if (!editable(element)) scrollPage(0, (p.key === 'PageDown' ? 0.8 : -0.8) * innerHeight); return {};
}
return {};
`

/**
 * The page's accessible elements in document order, as `Accessibility.getFullAXTree` nodes: interactive elements,
 * headings, labelled images, and elements with an explicit role, each with the role, name, value, and states a
 * snapshot lists. Hidden elements are left out. One more node than the engine lists tells it the tree was cut off.
 */
const AX_BODY = `
var LIMIT = 201;
var selector = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role], [contenteditable=""], [contenteditable="true"], [tabindex]:not([tabindex="-1"]), h1, h2, h3, h4, h5, h6, img[alt]:not([alt=""]), iframe';
var implicit = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button', IMG: 'img', IFRAME: 'iframe', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading' };
var inputRoles = { checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox', button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button' };
function text(value) { return String(value || '').replace(/\\s+/g, ' ').trim(); }
function visible(element) {
  if (element.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
  if (element.getClientRects().length === 0) return false;
  var style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}
function roleOf(element) {
  var explicit = text(element.getAttribute('role')).split(' ')[0];
  if (explicit) return explicit;
  if (element instanceof HTMLInputElement) return inputRoles[element.type] || 'textbox';
  if (element.isContentEditable) return 'textbox';
  return implicit[element.tagName] || 'generic';
}
function nameOf(element) {
  var labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) { var joined = labelledBy.split(/\\s+/).map(function (id) { var label = document.getElementById(id); return label ? label.textContent : ''; }).join(' '); if (text(joined)) return text(joined); }
  if (text(element.getAttribute('aria-label'))) return text(element.getAttribute('aria-label'));
  if (element.labels && element.labels.length > 0) { var labels = Array.prototype.map.call(element.labels, function (label) { return label.innerText; }).join(' '); if (text(labels)) return text(labels); }
  if (element instanceof HTMLImageElement) return text(element.alt);
  if (element instanceof HTMLInputElement && /^(button|submit|reset)$/.test(element.type)) return text(element.value);
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return text(element.getAttribute('placeholder') || element.title);
  return text(element.innerText || element.textContent || element.title);
}
function valueOf(element) {
  if (element instanceof HTMLInputElement) return element.type === 'password' ? element.value.replace(/./g, '•') : /^(checkbox|radio|button|submit|reset|image|file)$/.test(element.type) ? undefined : element.value;
  if (element instanceof HTMLTextAreaElement) return element.value;
  if (element instanceof HTMLSelectElement) { var option = element.selectedOptions[0]; return option ? text(option.textContent) : ''; }
  if (element.isContentEditable) return text(element.innerText);
  return undefined;
}
var nodes = [];
var all = document.querySelectorAll(selector);
for (var index = 0; index < all.length && nodes.length < LIMIT; index++) {
  var element = all[index];
  if (!visible(element)) continue;
  var properties = [];
  if (editable(element)) properties.push({ name: 'editable', value: { value: element.isContentEditable ? 'richtext' : 'plaintext' } });
  var checked = element.getAttribute('aria-checked');
  if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')) checked = element.indeterminate ? 'mixed' : String(element.checked);
  if (checked !== null && checked !== undefined) properties.push({ name: 'checked', value: { value: checked } });
  if (element.disabled === true || element.getAttribute('aria-disabled') === 'true') properties.push({ name: 'disabled', value: { value: true } });
  var node = { ignored: false, backendDOMNodeId: nodeId(element), role: { value: roleOf(element) }, name: { value: nameOf(element) }, properties: properties };
  var value = valueOf(element);
  if (value !== undefined) node.value = { value: value };
  nodes.push(node);
}
return { nodes: nodes };
`

/** The two ways the shell answers a command: run a body in the page, or capture the page as an image. */
export interface MobilePage {
  /**
   * Run one function body in the page.
   * @param body - statements ending in a return; a returned promise is awaited.
   * @returns the returned value, as JSON.
   */
  run(body: string): Promise<unknown>
  /**
   * The page's visible area as a JPEG.
   * @returns the image, base64.
   */
  screenshot(): Promise<string>
  /** The main frame's identity, and the load the page is on, which a navigation advances. */
  frame(): { readonly id: string; readonly loaderId: string; readonly url: string }
}

/** The engine's frame commands reach the top document only. */
const NO_FRAMES = 'the phone browser cannot act inside frames; use the top page'

/**
 * Answer one CDP command for the engine.
 * @param page - the guest's page.
 * @param method - the CDP method.
 * @param params - its parameters.
 * @returns the CDP result.
 * @throws {Error} for a method the phone browser cannot answer.
 */
export async function sendCdp(page: MobilePage, method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    // Domains the engine enables to receive events; the shell reports those events anyway.
    case 'Page.enable':
    case 'Runtime.enable':
    case 'Accessibility.enable':
    case 'Emulation.setFocusEmulationEnabled':
    case 'Page.addScriptToEvaluateOnNewDocument':
      return {}
    case 'Page.getFrameTree': {
      const frame = page.frame()
      return { frameTree: { frame: { id: frame.id, loaderId: frame.loaderId, url: frame.url } } }
    }
    case 'Runtime.evaluate':
      if (params.contextId !== undefined) throw new Error(NO_FRAMES)
      return await page.run(evaluateBody(params))
    case 'Runtime.callFunctionOn':
      return await page.run(callBody(params))
    case 'Runtime.releaseObject':
      return await page.run(`${PRELUDE} R.objects.delete(${JSON.stringify(String(params.objectId))}); return {};`)
    case 'DOM.resolveNode':
      return await page.run(`${PRELUDE} var node = R.nodes.get(${JSON.stringify(Number(params.backendNodeId))});
return node && node.isConnected ? { object: { type: 'object', subtype: 'node', objectId: put(node) } } : { object: {} };`)
    case 'DOM.describeNode':
      return await page.run(`${PRELUDE} var node = get(${JSON.stringify(String(params.objectId))});
if (node instanceof HTMLIFrameElement || node instanceof HTMLFrameElement) throw new Error(${JSON.stringify(NO_FRAMES)});
return { node: { backendNodeId: nodeId(node), nodeName: node.nodeName } };`)
    case 'Page.createIsolatedWorld':
      throw new Error(NO_FRAMES)
    case 'Input.dispatchMouseEvent':
      return await page.run(`${PRELUDE} var p = ${JSON.stringify(params)}; ${MOUSE_BODY}`)
    case 'Input.insertText':
      return await page.run(`${PRELUDE} var text = ${JSON.stringify(typeof params.text === 'string' ? params.text : '')}; ${INSERT_BODY}`)
    case 'Input.dispatchKeyEvent':
      return await page.run(`${PRELUDE} var p = ${JSON.stringify(params)}; ${KEY_BODY}`)
    case 'Accessibility.getFullAXTree':
      return await page.run(`${PRELUDE} ${AX_BODY}`)
    case 'Page.captureScreenshot':
      return { data: await page.screenshot() }
    case 'Page.handleJavaScriptDialog':
      throw new Error('the phone browser shows JavaScript dialogs to the person; ask them to answer it')
    case 'DOM.setFileInputFiles':
    case 'Page.setInterceptFileChooserDialog':
      throw new Error('the phone browser cannot attach files')
    default:
      throw new Error(`${method} is not available in the phone browser`)
  }
}

/**
 * The page script `executeJavaScript` runs: one expression or program, its value awaited and returned as JSON.
 * @param code - the code.
 * @returns the body.
 */
export function executeBody(code: string): string {
  return evaluateBody({ expression: code, returnByValue: true, awaitPromise: true })
}
