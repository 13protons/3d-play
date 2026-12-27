# Moon data

`textures/surface.jpg` (4096x2048, centred on longitude 0, east to the right) is NASA's
`lroc_color_poles_4k.tif` from the CGI Moon Kit, converted to JPEG at quality 85:

    sips -s format jpeg -s formatOptions 85 lroc_color_poles_4k.tif --out surface.jpg

Source: https://svs.gsfc.nasa.gov/4720. Credit: NASA's Scientific Visualization Studio.

`terrain/` holds heights in metres above a radius of 1,737,000 m, built from the same kit's
`ldem_16_uint.tif` (16 pixels per degree; height is `value / 2 - 10000 + 400`):

    npm run build:moon -- ldem_16_uint.tif public/data/bodies/moon/terrain

Download:
https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004700/a004720/ldem_16_uint.tif
(the shorter `svs.gsfc.nasa.gov/vis` address returns a JPEG preview).
