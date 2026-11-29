# Generates launcher icons + splash into android-src/res (run once; output is committed).
import os, math
from PIL import Image, ImageDraw
OUT = os.path.join(os.path.dirname(__file__), "..", "android-src", "res")
def grad(size):
    im = Image.new("RGB", (size, size)); px = im.load()
    c1, c2 = (124, 108, 255), (34, 211, 238)
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size - 2); px[x, y] = tuple(int(c1[i] * (1 - t) + c2[i] * t) for i in range(3))
    return im
def symbol(size, bgcol=None):
    """two overlapping faces with a swap arrow, drawn at 4x then downsampled"""
    S = size * 4; im = Image.new("RGBA", (S, S), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    r = S * 0.2; cy = S * 0.5; w = int(S * 0.035)
    for cx, col in ((S * 0.37, (255, 255, 255, 255)), (S * 0.63, (255, 255, 255, 190))):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=w)
        for ex in (-0.35, 0.35):
            e = r * 0.13; d.ellipse([cx + ex * r - e, cy - r * 0.2 - e, cx + ex * r + e, cy - r * 0.2 + e], fill=col)
        d.arc([cx - r * 0.5, cy - r * 0.05, cx + r * 0.5, cy + r * 0.55], 20, 160, fill=col, width=int(w * 0.8))
    return im.resize((size, size), Image.LANCZOS)
def save(img, rel):
    p = os.path.join(OUT, rel); os.makedirs(os.path.dirname(p), exist_ok=True); img.save(p)
dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for name, k in dens.items():
    s = int(48 * k); g = grad(s)
    sq = Image.new("RGBA", (s, s)); m = Image.new("L", (s * 4, s * 4), 0); ImageDraw.Draw(m).rounded_rectangle([0, 0, s * 4 - 1, s * 4 - 1], radius=int(s * 4 * 0.22), fill=255)
    m = m.resize((s, s), Image.LANCZOS); sq.paste(g, (0, 0), m); sq.alpha_composite(symbol(s)); save(sq, f"mipmap-{name}/ic_launcher.png")
    rd = Image.new("RGBA", (s, s)); m2 = Image.new("L", (s * 4, s * 4), 0); ImageDraw.Draw(m2).ellipse([0, 0, s * 4 - 1, s * 4 - 1], fill=255)
    rd.paste(g, (0, 0), m2.resize((s, s), Image.LANCZOS)); rd.alpha_composite(symbol(s)); save(rd, f"mipmap-{name}/ic_launcher_round.png")
    f = int(108 * k); fg = Image.new("RGBA", (f, f), (0, 0, 0, 0)); inner = int(f * 0.62); gi = grad(inner)
    mm = Image.new("L", (inner * 4, inner * 4), 0); ImageDraw.Draw(mm).rounded_rectangle([0, 0, inner * 4 - 1, inner * 4 - 1], radius=int(inner * 4 * 0.24), fill=255)
    fg.paste(gi, ((f - inner) // 2, (f - inner) // 2), mm.resize((inner, inner), Image.LANCZOS)); fg.alpha_composite(symbol(inner), ((f - inner) // 2, (f - inner) // 2)); save(fg, f"mipmap-{name}/ic_launcher_foreground.png")
# splash: dark with centred logo (same file names the Capacitor template uses)
def splash(w, h):
    im = Image.new("RGB", (w, h), (11, 13, 18)); L = int(min(w, h) * 0.28); lg = grad(L).convert("RGBA")
    m = Image.new("L", (L * 2, L * 2), 0); ImageDraw.Draw(m).rounded_rectangle([0, 0, L * 2 - 1, L * 2 - 1], radius=int(L * 2 * 0.22), fill=255)
    lg.putalpha(m.resize((L, L), Image.LANCZOS)); lg.alpha_composite(symbol(L)); im.paste(lg, ((w - L) // 2, (h - L) // 2), lg); return im
sizes = {"drawable": (480, 320), "drawable-port-mdpi": (320, 480), "drawable-port-hdpi": (480, 800), "drawable-port-xhdpi": (720, 1280), "drawable-port-xxhdpi": (960, 1600), "drawable-port-xxxhdpi": (1280, 1920),
         "drawable-land-mdpi": (480, 320), "drawable-land-hdpi": (800, 480), "drawable-land-xhdpi": (1280, 720), "drawable-land-xxhdpi": (1600, 960), "drawable-land-xxxhdpi": (1920, 1280)}
for d, (w, h) in sizes.items(): save(splash(w, h), f"{d}/splash.png")
print("icons written")
