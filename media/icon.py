import math
from PIL import Image, ImageDraw

S = 1024
im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)


def star(scale, fill, cx=690, cy=410):
    pts = []
    for i in range(10):
        r = (210 if i % 2 == 0 else 95) * scale
        a = i * math.pi / 5
        pts.append((cx + r * math.sin(a), cy - r * math.cos(a)))
    d.polygon(pts, fill=fill)


d.rounded_rectangle((0, 0, S, S), 200, fill="#14532D")
d.rounded_rectangle((170, 300, 480, 460), 50, fill="#86EFAC")
d.rounded_rectangle((170, 370, 854, 800), 60, fill="#DCFCE7")
star(1.35, "#14532D")
star(1.0, "#FACC15")
im.resize((256, 256), Image.LANCZOS).save(__file__.replace("icon.py", "icon.png"))
