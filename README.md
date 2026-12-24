# PipLux

**Ambient webcam-driven Light/Dark mode switcher for Windows** — by **PipPeeks**.

PipLux periodically glances at your room's ambient brightness using your webcam, applies smooth hysteresis and debounce timing, and automatically switches Windows between Light and Dark mode without distracting flicker.

---

## Features

- **Privacy-first webcam sampling:** In default periodic mode, PipLux opens the camera briefly to measure a single settled frame, computes perceived luminance, and immediately releases all camera tracks so the indicator LED turns off and apps like Zoom or Teams can use the webcam freely.
- **Flicker-free hysteresis & sustain timer:** Uses separate *Dark below* and *Light above* thresholds plus a configurable sustain duration so brief shadows, clouds, or moving in front of the camera won't flip your theme back and forth.
- **Live Expressive UI:** Material 3 Expressive frameless desktop interface with a live ambient brightness meter, rolling 60-sample SVG history sparkline (with hysteresis dead-zone overlay), segmented `Light | Auto | Dark` override control, one-click calibration, and a built-in **Simulation Slider** for testing without a webcam.
- **System tray integration:** Runs quietly in the tray with a dynamic Light / Dark / Paused icon and quick menu (*Auto On/Off*, *Sample Now*, *Force Light*, *Force Dark*, *Open PipLux*, *Quit*).
- **Optional live preview:** Off by default for privacy; enable *Live Preview* in the app to check framing and real-time luminance continuously.
- **Offline-ready standalone app:** Built with local assets and system fonts — no external CDNs, cloud accounts, or telemetry.

---

## How Ambient Sensing & Hysteresis Work

1. **Luminance calculation:** PipLux draws a sampled frame onto a small offscreen canvas (`160×90`) and computes perceived brightness using standard sRGB weights:

   ```
   luminance = 0.2126 * R + 0.7152 * G + 0.0722 * B
   ```

   normalized to a `0–100` scale.

2. **Hysteresis dead zone:**
   - When brightness drops at or below **`darkThreshold`**, Dark mode becomes the candidate.
   - When brightness rises at or above **`lightThreshold`**, Light mode becomes the candidate.
   - Anywhere strictly between the two thresholds is the **dead zone** — the current theme stays locked.

3. **Sustain debounce:** A candidate mode must stay inside its trigger zone continuously for **`sustainSeconds`** before PipLux switches Windows. If brightness returns inside the dead zone or flips back early, the pending timer resets.

4. **Windows theme switching:** PipLux updates `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize` (`AppsUseLightTheme` and/or `SystemUsesLightTheme`) and broadcasts `WM_SETTINGCHANGE` (`ImmersiveColorSet`) so the taskbar, Start menu, and open apps update immediately.

---

## Privacy Guarantee

- **No images or video are ever saved, uploaded, or transmitted.** Frames are read into memory on an offscreen canvas only to compute a single scalar brightness number, then discarded immediately.
- **Camera releases between samples:** When *Live Preview* is **off** (the default), PipLux stops every `MediaStreamTrack` immediately after taking each sample.
- **No network dependency:** PipLux performs no analytics, telemetry, or external requests.

---

## Using PipLux

### Main Window
- **Segmented mode switch (`Light` | `Auto` | `Dark`):** Force Light or Dark mode manually, or return to automatic ambient switching.
- **Sample Now:** Take an immediate brightness reading without waiting for the next interval.
- **Pause 1h / Resume:** Temporarily pause automatic switching.
- **Calibrate Dark / Calibrate Light:** Set the corresponding threshold to the current measured (or simulated) brightness while preserving a safe hysteresis gap.
- **Simulation Slider:** Override the webcam feed with a manual brightness value to preview thresholds and transitions.

### System Tray
- **Auto On/Off:** Toggle automatic switching.
- **Sample Now:** Trigger an immediate webcam reading in the background.
- **Force Light / Force Dark:** Apply a manual override immediately.
- **Open PipLux:** Restore the main window.
- **Quit:** Exit PipLux completely (closing the window minimizes to tray when *Minimize to Tray* is enabled).

---

## Development

### Prerequisites
- Windows 10 or Windows 11
- Node.js (v18+ recommended; uses built-in `node:test` runner)
- npm

### Install & Generate Icons
```bash
npm install
npm run generate-icons
```

### Run from Source
```bash
npm start
```

### Run Unit Tests
```bash
npm test
```

Runs Node's built-in test runner against `tests/*.test.js` covering:
- `tests/adaptiveEngine.test.js` — hysteresis dead zone, sustain timer transitions, `pendingMode`/`pendingProgress` resets, manual overrides, timed/indefinite pause & resume, calibration clamping and minimum hysteresis gap, and 60-item rolling history cap.
- `tests/themeController.test.js` — registry DWORD parser, read-only `getSystemTheme()` smoke check, and `settingsStore.validateSettings` clamping and type safety.

---

## Building & Sharing Executables

Build a **standalone portable executable** (no installer required):
```bash
npm run dist:portable
```
Output: `dist/PipLux-Portable-<version>.exe`

Build a **Windows setup installer** (NSIS, customizable install directory):
```bash
npm run dist:installer
```
Output: `dist/PipLux-Setup-<version>.exe`

### Sharing with Others
Send either `dist/PipLux-Portable-*.exe` (run directly from any folder) or `dist/PipLux-Setup-*.exe` (guided Windows installer).

> **Note on Windows SmartScreen:** Locally built executables are unsigned by default. When recipients run an unsigned `.exe` for the first time, Windows Defender SmartScreen may display an *"Unknown publisher"* prompt; they can click **More info → Run anyway** if they trust the source.

---

## Project Structure

```text
├── assets/                  # Generated app & tray icons (PNG + multi-size ICO)
├── scripts/
│   └── generate-icons.js    # Zero-dependency PNG/ICO icon generator
├── src/
│   ├── main/
│   │   ├── main.js          # Electron main process, tray, window, IPC handlers
│   │   ├── preload.js       # Context-isolated window.pipLux bridge
│   │   ├── settingsStore.js # Validated persistent JSON settings
│   │   └── themeController.js # Windows registry theme reader/writer & broadcast
│   ├── renderer/
│   │   ├── index.html       # Frameless app shell
│   │   ├── app.js           # UI state, IPC wiring, sparkline, polling loop
│   │   ├── cameraSensor.js  # Privacy-first webcam brightness sampler
│   │   └── styles/          # Material 3 Expressive tokens & layout CSS
│   └── shared/
│       └── adaptiveEngine.js # Pure JS hysteresis, sustain timer & history engine
└── tests/                   # Node built-in unit tests
```

---

## License

Built by **PipPeeks**.
