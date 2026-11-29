# Generates launcher icons + splash into android-src/res from assets/logo.png (run once; output is committed).
import os
from PIL import Image, ImageDraw
HERE = os.path.dirname(__file__); OUT = os.path.join(HERE, "..", "android-src", "res")
LOGO = Image.open(os.path.join(HERE, "..", "assets", "logo.png")).convert("RGBA")
def save(img, rel):
    p = os.path.join(OUT, rel); os.makedirs(os.path.dirname(p), exist_ok=True); img.save(p)
def logo(size): return LOGO.resize((size, size), Image.LANCZOS)
def rounded(img, r):
    s = img.width; m = Image.new("L", (s * 4, s * 4), 0); ImageDraw.Draw(m).rounded_rectangle([0, 0, s * 4 - 1, s * 4 - 1], radius=int(s * 4 * r), fill=255)
    o = Image.new("RGBA", img.size, (0, 0, 0, 0)); o.paste(img, (0, 0), m.resize(img.size, Image.LANCZOS)); return o
dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for name, k in dens.items():
    s = int(48 * k)
    save(rounded(logo(s), 0.2), f"mipmap-{name}/ic_launcher.png")
    r = Image.new("RGBA", (s, s), (0, 0, 0, 0)); m = Image.new("L", (s * 4, s * 4), 0); ImageDraw.Draw(m).ellipse([0, 0, s * 4 - 1, s * 4 - 1], fill=255)
    r.paste(logo(s), (0, 0), m.resize((s, s), Image.LANCZOS)); save(r, f"mipmap-{name}/ic_launcher_round.png")
    f = int(108 * k); inner = int(f * 0.70); fg = Image.new("RGBA", (f, f), (0, 0, 0, 0)); fg.alpha_composite(rounded(logo(inner), 0.2), ((f - inner) // 2, (f - inner) // 2)); save(fg, f"mipmap-{name}/ic_launcher_foreground.png")
def splash(w, h):
    im = Image.new("RGB", (w, h), (0, 0, 0)); L = int(min(w, h) * 0.42); lg = rounded(logo(L), 0.2); im.paste(lg, ((w - L) // 2, (h - L) // 2), lg); return im
sizes = {"drawable": (480, 320), "drawable-port-mdpi": (320, 480), "drawable-port-hdpi": (480, 800), "drawable-port-xhdpi": (720, 1280), "drawable-port-xxhdpi": (960, 1600), "drawable-port-xxxhdpi": (1280, 1920),
         "drawable-land-mdpi": (480, 320), "drawable-land-hdpi": (800, 480), "drawable-land-xhdpi": (1280, 720), "drawable-land-xxhdpi": (1600, 960), "drawable-land-xxxhdpi": (1920, 1280)}
for d, (w, h) in sizes.items(): save(splash(w, h), f"{d}/splash.png")
print("icons written")
