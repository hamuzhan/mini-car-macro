"""Prepare the local HDR light probe and CC0 white oak maps (NumPy & OpenCV)."""
from pathlib import Path
from urllib.request import urlretrieve
import os
os.environ['OPENCV_IO_ENABLE_OPENEXR'] = '1'
import cv2 as cv
import numpy as np


out = Path('public/assets')
out.mkdir(parents=True, exist_ok=True)
cache = Path('.cache')
cache.mkdir(exist_ok=True)
rng = np.random.default_rng(1407)


def oak(name, suffix):
    path = cache / f'oak{name}.jpg'
    if not path.exists():
        urlretrieve('https://dl.polyhaven.org/file/ph-assets/Textures/jpg/4k/'
                    f'white_oak_veneer/white_oak_veneer_{suffix}_4k.jpg', path)
    return cv.imread(str(path), -1)


def webp(name, im, quality):
    assert cv.imwrite(str(out / (name + '.webp')), np.clip(im, 0, 255).astype('uint8'),
                      [cv.IMWRITE_WEBP_QUALITY, quality])


probe = cv.imread('photo_studio_loft_hall_4k.exr', -1)
# Keep window highlights. The small solar disk is replaced by the shadow-casting key.
probe = cv.resize(np.minimum(probe, 92.), (1536, 768), interpolation=cv.INTER_AREA)
assert cv.imwrite(str(out / 'loft.hdr'), probe)

base = oak('', 'diff').astype('float32')
base = base + .42 * (base - cv.GaussianBlur(base, (0, 0), 9))
webp('oak', base, 90)
normal = oak('-normal', 'nor_gl')
normal[:, :, 0] = np.clip(128. + (oak('-rough', 'rough').astype('float32')-186) * 3, 0, 255)
webp('pores', cv.resize(normal, (2048, 2048), interpolation=cv.INTER_AREA), 93)
height = (oak('-height', 'disp').astype('float32') - 59.) * 20 + 127
webp('relief', cv.resize(height, (512, 512), interpolation=cv.INTER_AREA), 98)


def noise(n, grain):
    tile = rng.standard_normal((n//grain, n//grain), dtype=np.float32)
    return cv.resize(tile, (n, n), interpolation=cv.INTER_CUBIC)


def rub(groove, haze, scale, x, y, dx, dy, bend, width, pressure):
    """One sliding contact, in mm. Stress whitening at the deepest points only."""
    length = np.hypot(dx, dy)
    radius = (abs(bend) + width*6)*scale
    h, w = groove.shape
    x0, x1 = max(0, int(min(x,x+dx)*scale-radius)), min(w, int(max(x,x+dx)*scale+radius+1))
    y0, y1 = max(0, int(min(y,y+dy)*scale-radius)), min(h, int(max(y,y+dy)*scale+radius+1))
    yy, xx = np.mgrid[y0:y1, x0:x1]/scale - np.array([y,x])[:,None,None]
    t = np.clip((xx*dx+yy*dy)/(length*length), 0, 1)
    d = (yy*dx-xx*dy)/length - 4*bend*t*(1-t)

    def variation(knots):
        return np.interp(t, np.linspace(0,1,knots), rng.standard_normal(knots))

    d -= width*(variation(6)*.36 + variation(45)*.09)
    edge = rng.normal(0., .11, t.shape)
    force = pressure * np.sin(t*np.pi)**.57 * np.clip(.74+.25*variation(7)+.18*variation(31)+edge,0,1.3)
    sigma = width*(.13+.31*force)
    core = np.exp(-.5*((d/width+edge)*width/sigma)**2)*force**1.45
    scuff = np.exp(-.5*((d+.45*width)/(width*1.82))**2)*force*(.8+edge+variation(55)*.16)
    for target, mask in [(groove,core), (haze,scuff)]:
        view = target[y0:y1,x0:x1]
        np.maximum(view, mask, out=view)


# One non-repeating wear map, left flank / right flank / top of the car.
# Place sparse rubbing at protruding shoulders, lower door and roof. A wide
# patch of dulled gloss surrounds the broken, much narrower groove.
scale = 48
cut = np.zeros((54*scale, 42*scale), np.float32)
haze = np.zeros_like(cut)
for start, height, length, rise, curve, width, pressure in [
    (-7.1, 5.48, 10.6, 1.48, -.42, .106, 1.1),
    (-15.5, 7.94, 4.8, -.63, -.16, .23, .45),
    (8.2, 7.63, 6.4, .94, .31, .075, .75),
    (13.7, 3.3, 3.3, -.36, .07, .19, .52),
    (-13.1, 23.85, 8.6, .85, .34, .115, .84),
    (-1.5, 21.37, 7.9, -1.1, .22, .18, .55),
    (9.4, 24.13, 4.1, .07, .13, .094, .72),
    (-6.4, 40.4, 8.8, 2.8, -.53, .09, .74),
    (9.1, 36.4, 5.4, 2.26, .3, .11, .53),
    (-17.3, 44.4, 1.7, 4.66, .25, .16, .55),
]:
    rub(cut,haze,scale,start+21,height,length,rise,curve,width,pressure)
webp('wear', cv.merge([np.zeros_like(cut), haze*255, cut*255]), 101)


# Tile in object space. Fine mould grain and skin oils have a much smaller scale.
n = 1024
grain = noise(n, 1)*19 + noise(n, 3)*8 + noise(n, 13)*4
oils = noise(n, 128)*21 + noise(n, 32)*9 + noise(n, 7)*8
yy, xx = np.mgrid[-1:1:1024j, -1:1:1024j]
dist = np.hypot((yy + xx*xx*.2)*.9, xx*1.45)
print_marks = np.sin(dist * 140 + noise(n, 128)*.55) * np.clip(2-dist*3, 0, 1)
oils += print_marks * np.clip(noise(n, 110)*10+7, 0, 16)
powder = (noise(n, 3)*.23 + noise(n, 24)*.37 + noise(n, 70)*.25 + noise(n, 1)*.13)
webp('abs', cv.merge([(128+oils).astype('float32'), 120+powder*110, 128+grain]), 96)

n = 2048
scrape = np.zeros((n, n), dtype=np.float32)
scuff = np.zeros_like(scrape)
for i in range(74):
    a = rng.normal(.22,.39) if i < 47 else rng.uniform(0,np.pi)
    length = rng.uniform(7,42)
    x, y = rng.uniform(0,196,2)
    rub(scrape, scuff, n/196, x, y, length*np.cos(a), length*np.sin(a),
        rng.uniform(-.06,.06)*length, rng.uniform(.08,.24), rng.uniform(.3,1))
dust = np.maximum(0, noise(n,1) + noise(n,22)*.28 + noise(n,108)*.28 - 2.58)
grain = noise(n, 1)*21 + noise(n, 6)*9
webp('varnish', cv.merge([cv.GaussianBlur(dust*120, (3,3), .54), scrape*204+scuff*88, 128+grain]), 95)
