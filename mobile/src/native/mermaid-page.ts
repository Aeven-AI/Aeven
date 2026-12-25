/**
 * What the hidden page behind `mermaid.tsx` runs. Mermaid sizes a diagram by measuring text in a browser, and leaves its
 * looks to a style sheet and its labels to HTML. `draw` hands over the same picture with nothing left to work out:
 * shapes with their own colours, and every line of text at its place.
 */
/** The name the page knows the app's text face by. */
export const TEXT_FACE = 'Aeven Text'

export const PAGE = `
const FACE = '${TEXT_FACE}';
const SVG = 'http://www.w3.org/2000/svg';
const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'fill-opacity', 'stroke-opacity', 'opacity', 'marker-start', 'marker-mid', 'marker-end', 'stop-color', 'stop-opacity'];
const PLAIN = { fill: 'rgb(0, 0, 0)', stroke: 'none', 'stroke-width': '1px', 'stroke-dasharray': 'none', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'fill-opacity': '1', 'stroke-opacity': '1', opacity: '1', 'marker-start': 'none', 'marker-mid': 'none', 'marker-end': 'none', 'stop-color': 'rgb(0, 0, 0)', 'stop-opacity': '1' };
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'stop', 'use', 'image']);
const HOLDERS = new Set(['g', 'defs', 'marker', 'linearGradient', 'radialGradient', 'clipPath', 'mask', 'symbol', 'svg', 'a', 'switch']);
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const round = (n) => Math.round(n * 100) / 100;
const pen = document.createElement('canvas').getContext('2d');
const face = (style) => Number(style.fontWeight) >= 500 ? 'GoogleSansFlex-Medium' : 'GoogleSansFlex-Regular';
const attributes = (node, more) => {
  let out = '';
  for (const { name, value } of node.attributes) if (!/^(?:class|style|id|xmlns.*|role|aria-.*|data-.*|font-.*|text-anchor|dominant-baseline|alignment-baseline|dx|dy|on.*)$/.test(name) && !PAINT.includes(name)) out += ' ' + name + '="' + escape(value) + '"';
  if (node.id !== '') out += ' id="' + escape(node.id) + '"';
  return out + (more ?? '');
};
const paint = (style) => PAINT.map((name) => {
  const value = style.getPropertyValue(name);
  return value === '' || value === PLAIN[name] ? '' : ' ' + name + '="' + escape(value.replace(/url\\("?[^#"]*(#[^")]+)"?\\)/, 'url($1)').replace(/px/g, '')) + '"';
}).join('');
const line = (text, x, y, style, color) => '<text x="' + round(x) + '" y="' + round(y) + '" style="fill:' + color + '" font-size="' + parseFloat(style.fontSize) + '" font-family="' + face(style) + '"' + (style.fontStyle === 'italic' ? ' font-style="italic"' : '') + '>' + escape(text) + '</text>';

/** The lines an HTML label breaks into, in the units of the drawing around it. */
function label(node) {
  const toDrawing = node.getScreenCTM().inverse();
  const at = (x, y) => new DOMPoint(x, y).matrixTransform(toDrawing);
  let out = '';
  const visit = (element) => {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (!/^(?:rgba\\(.*, 0\\)|transparent)$/.test(style.backgroundColor)) for (const box of element.getClientRects()) {
      const from = at(box.left, box.top), to = at(box.right, box.bottom);
      out += '<rect x="' + round(from.x) + '" y="' + round(from.y) + '" width="' + round(to.x - from.x) + '" height="' + round(to.y - from.y) + '" fill="' + style.backgroundColor + '"/>';
    }
    for (const child of element.childNodes) {
      if (child.nodeType === 1) { visit(child); continue; }
      if (child.nodeType !== 3 || child.data.trim() === '') continue;
      pen.font = style.font;
      const { fontBoundingBoxAscent: up } = pen.measureText('x');
      const range = document.createRange();
      let open;
      const close = () => { if (open !== undefined && open.text.trim() !== '') { const place = at(open.left, open.top); out += line(open.text.trimEnd(), place.x, place.y + up, style, style.color); } open = undefined; };
      for (let index = 0; index < child.data.length; index++) {
        range.setStart(child, index); range.setEnd(child, index + 1);
        const [box] = range.getClientRects();
        if (box === undefined || box.width === 0) continue;
        if (open !== undefined && Math.abs(open.top - box.top) > box.height / 2) close();
        if (open === undefined) { if (/\\s/.test(child.data[index])) continue; open = { left: box.left, top: box.top, text: '' }; }
        open.text += /\\s/.test(child.data[index]) ? ' ' : child.data[index];
      }
      close();
    }
  };
  for (const child of node.children) visit(child);
  return out;
}

/** The words of an SVG text, each run where the browser put it. */
function words(node) {
  let out = '', from = 0;
  const visit = (element) => {
    const style = getComputedStyle(element);
    for (const child of element.childNodes) {
      if (child.nodeType === 1) { visit(child); continue; }
      const text = child.nodeType === 3 ? child.data.replace(/\\s+/g, ' ') : '';
      if (text === '' || text === ' ' && node.getNumberOfChars() <= from) continue;
      const count = Math.min(text.length, node.getNumberOfChars() - from);
      if (count > 0 && text.trim() !== '' && style.visibility !== 'hidden') { const start = node.getStartPositionOfChar(from); out += line(text, start.x, start.y, style, style.fill); }
      from += Math.max(0, count);
    }
  };
  visit(node);
  const turned = node.getAttribute('transform');
  return turned === null ? out : '<g transform="' + escape(turned) + '">' + out + '</g>';
}

function flat(node) {
  const tag = node.localName;
  if (node.namespaceURI !== SVG) return '';
  const style = getComputedStyle(node);
  if (style.display === 'none' && tag !== 'defs' && node.closest('defs,marker') === null) return '';
  if (tag === 'foreignObject') {
    const place = node.getAttribute('transform');
    const out = label(node);
    return place === null ? out : '<g transform="' + escape(place) + '">' + out + '</g>';
  }
  if (tag === 'text') return words(node);
  if (SHAPES.has(tag)) return '<' + tag + attributes(node, paint(style)) + '/>';
  if (!HOLDERS.has(tag)) return '';
  const opacity = style.opacity === '1' ? '' : ' opacity="' + style.opacity + '"';
  const name = tag === 'a' || tag === 'switch' ? 'g' : tag;
  return '<' + name + attributes(node, opacity) + '>' + [...node.children].map(flat).join('') + '</' + name + '>';
}

const say = (message) => { window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
window.draw = async (id, chart) => {
  const room = document.createElement('div');
  document.body.append(room);
  try {
    const { svg } = await mermaid.render(id, chart, room);
    room.innerHTML = svg;
    const picture = room.querySelector('svg');
    const width = picture.getAttribute('width'), height = picture.getAttribute('height');
    say({ id, svg: '<svg xmlns="' + SVG + '" viewBox="' + picture.getAttribute('viewBox') + '"' + (width === null ? '' : ' width="' + width + '"') + (height === null ? '' : ' height="' + height + '"') + ' style="max-width:' + escape(picture.style.maxWidth || 'none') + '">' + [...picture.children].map(flat).join('') + '</svg>' });
  } catch (error) { say({ id, error: String(error?.message ?? error) }); }
  finally { room.remove(); }
};
Promise.all([document.fonts.load('400 16px "' + FACE + '"'), document.fonts.load('500 16px "' + FACE + '"')]).finally(() => { say({ ready: true }); });
`
