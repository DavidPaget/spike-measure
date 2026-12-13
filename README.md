# Spike Measure

A web app that brings back the discontinued ikeGPS Spike laser for measuring from photos, on any
Android phone running Chrome. It connects to the Spike over Web Bluetooth, takes the laser
distance with each photo, and turns pixels into metres using a one-off calibration of the camera.

Open it at https://davidpaget.github.io/spike-measure/ in Chrome on Android, then add it to
the home screen.

Measurements assume a flat surface square to the camera, at the laser distance, unless a Plane
rectangle sets the angle. Photos and calibration stay on the phone until you back them up.

Each photo also records the phone's GPS position and the compass direction the camera points (turn
this off in Settings). The compass reads magnetic north; enter the local declination in Settings for
true north.

Photos › Back up all makes a ZIP that opens on any computer: the original photos, `measurements.csv`
and `data.json`. Restore adds what the phone does not have and never overwrites. Photos › Export CSV
gives the measurements alone: one row per measurement, with the laser distance, GPS position, camera
direction and an approximate position for the laser target.

Not affiliated with ikeGPS.
