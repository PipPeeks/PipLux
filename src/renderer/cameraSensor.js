/* PipLux by PipPeeks — Privacy-first WebRTC Ambient Brightness Sensor */
/* Classic browser script exposing window.PipLuxCamera (no bundler required). */

(function (global) {
  'use strict';

  const SAMPLE_WIDTH = 160;
  const SAMPLE_HEIGHT = 90;
  const AUTO_EXPOSURE_WAIT_MS = 400;

  let previewStream = null;
  let previewVideoEl = null;
  let previewCameraId = '';
  let sampleInFlight = false;
  let lastDevicesCallback = null;

  const offscreenCanvas = document.createElement('canvas');
  offscreenCanvas.width = SAMPLE_WIDTH;
  offscreenCanvas.height = SAMPLE_HEIGHT;
  const offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true });

  function hasMediaDevices() {
    return (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof navigator.mediaDevices.enumerateDevices === 'function'
    );
  }

  function mapMediaError(err) {
    const name = (err && err.name) || 'UnknownError';
    switch (name) {
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return {
          errorCode: 'no-camera',
          errorMessage: 'No camera detected. Connect a webcam or enable the Simulation Slider.'
        };
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return {
          errorCode: 'permission-denied',
          errorMessage: 'Camera permission denied. Allow camera access in Windows Privacy settings.'
        };
      case 'NotReadableError':
      case 'TrackStartError':
        return {
          errorCode: 'camera-busy',
          errorMessage: 'Camera is busy (possibly in use by Zoom, Teams, or another app).'
        };
      case 'AbortError':
        return {
          errorCode: 'camera-aborted',
          errorMessage: 'Camera stream was interrupted. Will retry on the next sample.'
        };
      case 'OverconstrainedError':
        return {
          errorCode: 'camera-unavailable',
          errorMessage: 'Selected camera is unavailable. Refresh the list or pick another camera.'
        };
      case 'SecurityError':
        return {
          errorCode: 'security-error',
          errorMessage: 'Camera access was blocked by security policy.'
        };
      default:
        return {
          errorCode: 'camera-error',
          errorMessage: (err && err.message) ? String(err.message) : 'Unable to read from camera.'
        };
    }
  }

  function stopStreamTracks(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    const tracks = stream.getTracks();
    for (let i = 0; i < tracks.length; i += 1) {
      try {
        tracks[i].stop();
      } catch (_err) {
        // Ignore errors during track teardown.
      }
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function waitAnimationFrames(count) {
    return new Promise((resolve) => {
      let remaining = Math.max(1, count | 0);
      const step = () => {
        remaining -= 1;
        if (remaining <= 0) {
          resolve();
        } else {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    });
  }

  function buildConstraints(cameraId, includeIdealSize) {
    const video = {};
    if (cameraId) {
      video.deviceId = { exact: cameraId };
    }
    if (includeIdealSize) {
      video.width = { ideal: 320 };
      video.height = { ideal: 180 };
    }
    return {
      audio: false,
      video: Object.keys(video).length > 0 ? video : true
    };
  }

  async function openCameraStream(cameraId) {
    try {
      return await navigator.mediaDevices.getUserMedia(buildConstraints(cameraId, true));
    } catch (err) {
      if (err && err.name === 'OverconstrainedError') {
        return await navigator.mediaDevices.getUserMedia(buildConstraints(cameraId, false));
      }
      throw err;
    }
  }

  async function listCameras() {
    if (!hasMediaDevices()) {
      return {
        ok: false,
        devices: [],
        errorCode: 'unsupported',
        errorMessage: 'Camera API unavailable in this environment.'
      };
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = all
        .filter((d) => d.kind === 'videoinput')
        .map((d, index) => ({
          deviceId: d.deviceId || '',
          label: d.label && d.label.trim() ? d.label.trim() : `Camera ${index + 1}`
        }));
      return {
        ok: true,
        devices: videoDevices,
        hasLabels: all.some((d) => d.kind === 'videoinput' && Boolean(d.label))
      };
    } catch (err) {
      const mapped = mapMediaError(err);
      return {
        ok: false,
        devices: [],
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage
      };
    }
  }

  async function notifyDevicesRefreshed() {
    if (typeof lastDevicesCallback !== 'function') return;
    const result = await listCameras();
    if (result.ok) {
      try {
        lastDevicesCallback(result.devices, result.hasLabels);
      } catch (_err) {
        // Ignore listener errors.
      }
    }
  }

  /**
   * Computes perceived luminance (Rec. 709) normalized to 0-100.
   * Uses a trimmed mean (dropping extreme 2% dark & bright pixels) to reduce
   * single-pixel glare or dead-pixel distortion.
   */
  function sampleFromVideo(videoEl) {
    if (!videoEl || !offscreenCtx || videoEl.readyState < 2) {
      return null;
    }
    const vw = videoEl.videoWidth || SAMPLE_WIDTH;
    const vh = videoEl.videoHeight || SAMPLE_HEIGHT;
    if (vw <= 0 || vh <= 0) {
      return null;
    }

    offscreenCtx.drawImage(videoEl, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const frame = offscreenCtx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const data = frame.data;
    const pixelCount = data.length / 4;
    if (pixelCount <= 0) {
      return null;
    }

    // Subsample step=1 across 160x90 (14,400 pixels) for accurate stable reading
    const lums = new Float32Array(pixelCount);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      lums[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    lums.sort();
    const trim = Math.floor(pixelCount * 0.02);
    const start = trim;
    const end = Math.max(start + 1, pixelCount - trim);

    let sum = 0;
    for (let i = start; i < end; i += 1) {
      sum += lums[i];
    }

    const avg255 = sum / (end - start);
    const normalized = Math.max(0, Math.min(100, (avg255 / 255) * 100));
    return Math.round(normalized * 10) / 10;
  }

  function isPreviewActive() {
    if (!previewStream) return false;
    const tracks = previewStream.getVideoTracks();
    return tracks.some((t) => t.readyState === 'live');
  }

  function stopPreview() {
    if (previewStream) {
      stopStreamTracks(previewStream);
      previewStream = null;
    }
    if (previewVideoEl) {
      try {
        previewVideoEl.pause();
      } catch (_err) {
        // Ignore pause errors.
      }
      previewVideoEl.srcObject = null;
    }
    previewCameraId = '';
  }

  async function startPreview(videoEl, cameraId) {
    if (!hasMediaDevices()) {
      return {
        ok: false,
        errorCode: 'unsupported',
        errorMessage: 'Camera API unavailable in this environment.'
      };
    }

    stopPreview();
    previewVideoEl = videoEl || null;
    const requestedId = cameraId || '';

    try {
      const stream = await openCameraStream(requestedId);
      previewStream = stream;
      previewCameraId = requestedId;

      if (previewVideoEl) {
        previewVideoEl.muted = true;
        previewVideoEl.playsInline = true;
        previewVideoEl.srcObject = stream;
        await previewVideoEl.play();
      }

      // Refresh labels once camera permission is granted
      notifyDevicesRefreshed();

      const track = stream.getVideoTracks()[0];
      const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
      return {
        ok: true,
        deviceId: settings.deviceId || requestedId,
        label: (track && track.label) || ''
      };
    } catch (err) {
      stopPreview();
      const mapped = mapMediaError(err);
      return {
        ok: false,
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage
      };
    }
  }

  async function sampleOnce(cameraId) {
    if (!hasMediaDevices()) {
      return {
        ok: false,
        luminance: null,
        errorCode: 'unsupported',
        errorMessage: 'Camera API unavailable in this environment.'
      };
    }

    const requestedId = cameraId || '';

    // Reuse live preview stream when active on the same camera
    if (isPreviewActive() && previewVideoEl && previewCameraId === requestedId) {
      const lum = sampleFromVideo(previewVideoEl);
      if (lum !== null) {
        return {
          ok: true,
          luminance: lum,
          timestamp: Date.now(),
          deviceId: requestedId,
          mode: 'preview'
        };
      }
      return {
        ok: false,
        luminance: null,
        errorCode: 'frame-not-ready',
        errorMessage: 'Preview frame is not ready yet.'
      };
    }

    if (sampleInFlight) {
      return {
        ok: false,
        luminance: null,
        errorCode: 'sampling-busy',
        errorMessage: 'A camera sample is already in progress.'
      };
    }

    sampleInFlight = true;
    let tempStream = null;
    const tempVideo = document.createElement('video');
    tempVideo.muted = true;
    tempVideo.playsInline = true;
    tempVideo.autoplay = true;

    try {
      tempStream = await openCameraStream(requestedId);
      tempVideo.srcObject = tempStream;
      await tempVideo.play();

      // Wait ~400ms and a couple frames for webcam auto-exposure to settle
      await sleep(AUTO_EXPOSURE_WAIT_MS);
      await waitAnimationFrames(2);

      const lum = sampleFromVideo(tempVideo);
      if (lum === null) {
        return {
          ok: false,
          luminance: null,
          errorCode: 'frame-empty',
          errorMessage: 'Could not capture a valid frame from camera.'
        };
      }

      // Trigger label refresh once permission is confirmed
      notifyDevicesRefreshed();

      const track = tempStream.getVideoTracks()[0];
      const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
      return {
        ok: true,
        luminance: lum,
        timestamp: Date.now(),
        deviceId: settings.deviceId || requestedId,
        mode: 'snapshot'
      };
    } catch (err) {
      const mapped = mapMediaError(err);
      return {
        ok: false,
        luminance: null,
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage
      };
    } finally {
      // Immediately release tracks so the camera LED turns off and other apps can use it
      try {
        tempVideo.pause();
      } catch (_err) {
        // Ignore pause errors.
      }
      tempVideo.srcObject = null;
      stopStreamTracks(tempStream);
      sampleInFlight = false;
    }
  }

  function onDevicesUpdated(cb) {
    lastDevicesCallback = typeof cb === 'function' ? cb : null;
  }

  function dispose() {
    stopPreview();
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('beforeunload', dispose);
    if (hasMediaDevices() && typeof navigator.mediaDevices.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        notifyDevicesRefreshed();
      });
    }
  }

  global.PipLuxCamera = {
    listCameras,
    sampleOnce,
    startPreview,
    stopPreview,
    isPreviewActive,
    sampleFromVideo,
    onDevicesUpdated,
    dispose
  };
})(window);
