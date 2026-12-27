# Moon data

`textures/surface.jpg` (4096x2048, centred on longitude 0, east to the right) is NASA's
`lroc_color_poles_4k.tif` from the CGI Moon Kit, converted to JPEG at quality 85:

    sips -s format jpeg -s formatOptions 85 lroc_color_poles_4k.tif --out surface.jpg

Source: https://svs.gsfc.nasa.gov/4720. Credit: NASA's Scientific Visualization Studio.
