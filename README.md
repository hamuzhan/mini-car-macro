# mini car macro

a 40 mm toy car driving on a parquet floor, built with three.js (webgpu, webgl 2 fallback), selectable macro lenses and real-time subsurface scattering. i made it while chilling at home just to see how it would turn out.

![blue toy car with yellow rims on an oak parquet floor](docs/parkede.jpg)

## run

```sh
npm install
npm run dev
```

open http://localhost:5186. use a recent browser with webgpu for the full thing; it falls back to webgl 2 otherwise.

wasd / arrows to drive, space to brake, r to reset. drag to orbit, scroll to zoom, click to focus. 1/2/3 pick a lens, q/e aperture, tab settings, p saves a photo.

## sss

the subsurface scattering is based on nvidia's siggraph 2025 talk by tanki zhang and eugene d'eon, ["real-time subsurface scattering via hybrid restir-path-tracing and diffusion"](https://advances.realtimerendering.com/s2025/content/sss-siggraph-2025-advances-published.pdf) (pdf is in `docs/` too). no path tracing here: single scattering uses baked thickness and analytic beer–lambert, multiple scattering is a screen-space diffusion pass. you can toggle it in the tab menu.

[sss off / on / diff](docs/sss.png)
