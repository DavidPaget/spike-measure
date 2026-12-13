// What the phone and browser can do, and the iPhone differences.
//
// iPhone: Safari has no Web Bluetooth, so the Spike can only be reached from a browser app that adds it,
// such as Bluefy (App Store). Everything else (camera, GPS, photos, backup) also works in Safari.
// iOS also needs a tap before it gives motion and compass readings, and has no 'deviceorientationabsolute':
// its compass comes as webkitCompassHeading on the ordinary 'deviceorientation' event.

export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS reports itself as a Mac

export const hasBluetooth = () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice);

export function noBluetoothMessage() {
  return isIOS
    ? 'Safari cannot use Bluetooth. To connect the Spike on an iPhone, open this page in the Bluefy browser app (App Store).'
    : 'This browser has no Web Bluetooth. Use Chrome on Android.';
}

/** 'granted' | 'denied' | 'prompt' (iOS has not been asked yet) */
export let motionPermission = typeof window.DeviceOrientationEvent?.requestPermission === 'function' ? 'prompt' : 'granted';

/**
 * Ask iOS for motion and compass readings. Must be called straight from a tap (no await before it).
 * Elsewhere it resolves 'granted' at once.
 */
export function requestMotionPermission() {
  const D = window.DeviceOrientationEvent;
  if (typeof D?.requestPermission !== 'function') return Promise.resolve('granted');
  return D.requestPermission()
    .then((r) => (motionPermission = r))
    .catch(() => motionPermission); // not from a tap: leave it as it was, ask again on the next tap
}
