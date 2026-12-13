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

The Spike's battery shows as an approximate percentage, worked out from its voltage with the laser
on (about 4.0 V is full). Settings › Spike battery has a run-down test: log the voltage from full
until the Spike switches off, then use that run as the scale for a more accurate percentage.

Photos › Back up all makes a ZIP that opens on any computer: the original photos, `measurements.csv`
and `data.json`. Restore adds what the phone does not have and never overwrites. Photos › Export CSV
gives the measurements alone: one row per measurement, with the laser distance, GPS position, camera
direction and an approximate position for the laser target.

Not affiliated with ikeGPS.
