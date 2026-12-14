# Spike Measure

A web app that brings back the discontinued ikeGPS Spike laser for measuring from photos, on any
Android phone running Chrome. It connects to the Spike over Web Bluetooth, takes the laser
distance with each photo, and turns pixels into metres using a one-off calibration of the camera.

Open it at https://davidpaget.github.io/spike-measure/ in Chrome on Android, then add it to
the home screen.

**iPhone:** Safari cannot use Bluetooth, so open the same address in the Bluefy browser app
(App Store), which can. Needs iOS 16.4 or later. Tap once after opening and allow motion access, or
the level and compass stay off. Use the plain *Back Camera* (the app picks it when it can): the
combined Dual/Triple cameras swap lenses as you move closer, which breaks the calibration. Without
Bluefy the app still opens in Safari for viewing photos, exporting and backups, but cannot take
measurements. iPhone support has been tested in an emulator only, not yet on an iPhone.

Measurements assume a flat surface square to the camera, at the laser distance, unless a Plane
rectangle sets the angle. Photos and calibration stay on the phone until you back them up.

Each photo also records the phone's GPS position and the compass direction the camera points (turn
this off in Settings). The compass reads magnetic north; enter the local declination in Settings for
true north.

Photos › Back up all makes a ZIP that opens on any computer: the original photos, `measurements.csv`
and `data.json`. Restore adds what the phone does not have and never overwrites. Photos › Export CSV
gives the measurements alone: one row per measurement, with the laser distance, GPS position, camera
direction and an approximate position for the laser target.

## On a computer

https://davidpaget.github.io/spike-measure/desktop.html measures the phone's photos with a mouse and keyboard, in
Chrome or Edge. Open a backup ZIP from the phone (or drop it on the window). It has the phone's Line, Area and Plane
tools, plus **Path** (length along several points) and **Angle**, with zoom to the pixel, a magnifier, snapping to
existing points, arrow-key nudging, undo, and a name and note on every measurement. **Results table** lists every
measurement on every photo; click a row to open it. Calibration can be done or redone here too.

The photos and the work done on them stay in that browser until **Clear**. Opening another backup adds the photos
not already there and keeps the work on those that are. **Save backup** writes a ZIP in the phone's format (photos,
`measurements.csv`, `data.json`); **Export** gives the CSV or the marked-up photos. Nothing goes back to the phone on
its own: the phone's Restore adds only photos it does not have, and it shows Path and Angle measurements in the CSV
but does not draw them.

Not affiliated with ikeGPS.
