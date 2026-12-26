"""
Make the slanted cuts of the app's text font: `python3 mobile/scripts/slant-fonts.py` (needs fontTools).

Google Sans Flex ships here as two upright cuts. A browser and Android slant the letters themselves for italic text;
iOS does not, so the app carries the same slant as font files: every outline sheared by a quarter of its height, the
slant a browser gives a face without an italic. Run it again whenever the upright files change.
"""
import math
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.otBase import BaseTable

SLANT = 0.25
FONTS = Path(__file__).resolve().parent.parent / 'assets' / 'fonts'


def anchors(value):
    """Every anchor of a positioning table, however deep."""
    if isinstance(value, BaseTable):
        if type(value).__name__.endswith('Anchor') and hasattr(value, 'XCoordinate'):
            yield value
        for child in vars(value).values():
            yield from anchors(child)
    elif isinstance(value, (list, tuple)):
        for child in value:
            yield from anchors(child)


def slant(cut: str) -> None:
    font = TTFont(FONTS / f'GoogleSansFlex-{cut}.ttf')
    glyf = font['glyf']
    for name in font.getGlyphOrder():
        glyph = glyf[name]
        if glyph.isComposite():
            # Its parts are slanted themselves; only where they stand moves.
            for part in glyph.components:
                part.x = round(part.x + SLANT * part.y)
        elif glyph.numberOfContours > 0:
            glyph.coordinates.transform(((1, 0), (SLANT, 1)))
            glyph.coordinates.toInt()
        glyph.recalcBounds(glyf)
        # A renderer places an outline by its left side bearing, which follows the outline's new left edge.
        advance, _bearing = font['hmtx'][name]
        font['hmtx'][name] = (advance, getattr(glyph, 'xMin', 0))
    if 'GPOS' in font:
        for anchor in anchors(font['GPOS'].table):
            anchor.XCoordinate = round(anchor.XCoordinate + SLANT * anchor.YCoordinate)
    style = 'Italic' if cut == 'Regular' else f'{cut}Italic'
    for record in font['name'].names:
        if record.nameID in (1, 4, 6):
            record.string = f'GoogleSansFlex-{style}'
        elif record.nameID == 2:
            record.string = 'Italic' if cut == 'Regular' else f'{cut} Italic'
    font['post'].italicAngle = -math.degrees(math.atan(SLANT))
    font['OS/2'].fsSelection = (font['OS/2'].fsSelection | 0x01) & ~0x40
    font['head'].macStyle |= 0x02
    font['hhea'].caretSlopeRise, font['hhea'].caretSlopeRun = 4, 1
    font.save(FONTS / f'GoogleSansFlex-{style}.ttf')


for cut in ('Regular', 'Medium'):
    slant(cut)
