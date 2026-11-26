"""Draws Rapporter's toolbar icon (a contact card on a blue tile) as PNGs, no dependencies."""
import struct, zlib, sys, os

BLUE = (26, 115, 232)
WHITE = (255, 255, 255)
AVATAR = (154, 165, 177)
LINE = (190, 200, 212)

def rrect(x, y, x0, y0, x1, y1, r):
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r and x0 <= x <= x1 and y0 <= y <= y1

def color_at(x, y):
    # coordinates in 0..1
    if not rrect(x, y, 0.0, 0.0, 1.0, 1.0, 0.2):
        return None
    c = BLUE
    if rrect(x, y, 0.14, 0.24, 0.86, 0.76, 0.07):
        c = WHITE
        if (x - 0.33) ** 2 + (y - 0.44) ** 2 <= 0.1 ** 2:
            c = AVATAR
        if rrect(x, y, 0.22, 0.58, 0.44, 0.66, 0.03):
            c = AVATAR
        if rrect(x, y, 0.5, 0.36, 0.78, 0.43, 0.03):
            c = LINE
        if rrect(x, y, 0.5, 0.5, 0.72, 0.57, 0.03):
            c = LINE
    return c

def render(size, ss=6):
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            r = g = b = a = 0
            for sy in range(ss):
                for sx in range(ss):
                    c = color_at((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size)
                    if c:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            n = ss * ss
            if a:
                row += bytes((r // a, g // a, b // a, round(255 * a / n)))
            else:
                row += bytes((0, 0, 0, 0))
        rows.append(bytes(row))
    raw = b''.join(b'\x00' + r for r in rows)
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

out = sys.argv[1] if len(sys.argv) > 1 else 'public'
for s in (16, 32, 48, 128):
    with open(os.path.join(out, f'icon-{s}.png'), 'wb') as f:
        f.write(render(s))
print('icons written')
