# Builds src/assets/fonts/NotoSansSC-subset.woff2: the 6763 common hanzi of GB2312 and its CJK
# symbols, CJK punctuation and full-width forms, with the weight axis cut to 400-600.
# Source: NotoSansSC[wght].ttf from https://github.com/google/fonts/tree/main/ofl/notosanssc (OFL).
# usage: python scripts/subset-noto-sc.py "NotoSansSC[wght].ttf" src/assets/fonts/NotoSansSC-subset.woff2
# needs: pip install fonttools brotli
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

src, out = sys.argv[1], sys.argv[2]
chars = set()
for hi in range(0xA1, 0xF8):
    for lo in range(0xA1, 0xFF):
        try:
            chars.add(ord(bytes([hi, lo]).decode("gb2312")))
        except UnicodeDecodeError:
            pass
chars |= set(range(0x3000, 0x3040)) | set(range(0xFF00, 0xFFF0))
# only CJK and CJK punctuation; Latin, digits and shared punctuation stay with the UI font
cjk = lambda c: 0x2E80 <= c <= 0x9FFF or 0xF900 <= c <= 0xFAFF or 0xFE30 <= c <= 0xFE4F or 0xFF00 <= c <= 0xFFEF
chars = {c for c in chars if cjk(c)}

font = TTFont(src, lazy=False)
opts = subset.Options()
opts.flavor = "woff2"
opts.layout_features = ["*"]  # keep halt/chws/palt so text-spacing-trim can tighten punctuation
opts.name_IDs = ["*"]
opts.notdef_outline = True
opts.hinting = False
opts.desubroutinize = True
sub = subset.Subsetter(opts)
sub.populate(unicodes=sorted(chars))
sub.subset(font)
font = instancer.instantiateVariableFont(font, {"wght": (400, 600)})
font.flavor = "woff2"
font.save(out)
cmap = font.getBestCmap()
print(len(chars), "requested,", len(cmap), "mapped")
