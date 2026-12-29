<p align="center">
  <img src="docs/og-image.png" alt="Digi-Shaker" width="600" />
</p>

<p align="center">
  <strong>Automated Digivice D3 shaker for farming Digi Points — controlled via web dashboard.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/1-Felix/digi-shaker" alt="License" /></a>
</p>

---

An ESP32-powered physical device that shakes a Digivice D3 (Version 3 Japan edition) to farm Digi Points. Part of a larger reverse engineering project for the D3 game.

Features a 3D printed arm that holds the device, driven by an MG996R servo. Control via web dashboard with configurable shake patterns, calibration, and step tracking.

![Dashboard](assets/Dashboard%20Screenshot.png)

Configure shake patterns, frequency, duration and rest periods from the web dashboard.

![Calibration View](assets/Calibration%20View.png)

Step counting for accurate Digi Point tracking.

## Hardware

- **ESP32** (NodeMCU CH340 USB-C)
- **MG996R servo** driven by 3D printed arm cradle (in `models/`)

![Top View](images/top_view.png)
![Angled View](images/angled_view.png)

<details>
<summary>3D printed parts</summary>

- Servo arm cradle (designed for MG996R)
- Device holder/clip
- Mounting base

Models in `models/` — designed for FDM printing with PLA.

</details>

## Quick Start

### 1. Flash the firmware

```bash
cd firmware
pio run upload
```

Configure WiFi credentials in `firmware/include/wifi_credentials.h` before building.

### 2. Run the dashboard

```bash
cd dashboard/ui
bun install
bun dev
```

Open http://localhost:5173 — the dashboard auto-discovers the device via mDNS or connect directly to `http://<device-ip>:81`.

### 3. Configure and start shaking

Set shake frequency, amplitude, and duration from the dashboard. The device will shake in cycles with rest periods.

### 4. Add the desktop overlay (optional)

A small transparent window for Windows that stays on top of other windows. It shows the estimated shake count, a button to start or stop the shaker, and a **!** button that marks a monster encounter and resets the count. It connects to the dashboard server, so the server must be running.

1. Download [the latest installer](https://github.com/1-Felix/digi-shaker/releases/latest/download/Digi-Shaker-Overlay-Setup.exe) and run it.
2. Enter the dashboard address, for example `192.168.0.10:3982`, and press Enter.
3. Drag the overlay to the corner you want. It opens there next time.

To let it notice battles by itself, right-click its tray icon and turn on **Listen for battles**. While the shaker runs, the overlay then listens through the PC's default microphone, and it shows whether that microphone hears the shaker:

| Overlay | Meaning |
| --- | --- |
| Mic hears shaking | The microphone picks up the shaker's rhythm. |
| Shaker not heard | It is muted, too far away, or the wrong one. A battle may go unnoticed. |
| No microphone | Windows offers none. A battle will not stop the shaker. |
| Mic off | **Listen for battles** is off. |

The first result takes about 5 seconds of shaking. Point at the small microphone to see which one is used.

When it hears the D3's battle melody, it stops the shaker. The overlay turns amber and the dashboard shows an amber banner. After a countdown of 5 seconds, the encounter is saved and the count resets by itself. Click the countdown to keep the count, then use the **!** button as usual. The amber stays until you start the shaker again.

The tray setting **Play a sound when a battle starts** is off at first. Put the microphone close to the shaker. The sound is analyzed on the PC and neither stored nor sent.

To hide the overlay, change the address, see the installed version, or quit, right-click its tray icon too.

When a new release is out, a green button appears next to the count. Click it to update. The overlay looks for releases when it starts and once an hour. To look right away, right-click its tray icon and choose **Check for updates**. Every change to `overlay/` on `main` becomes a release. Raise the minor version in `overlay/src-tauri/Cargo.toml` for a new feature. The release workflow sets the last number.

## WebSocket Protocol

The dashboard communicates with the device over WebSocket on port 81.

```
┌──────────────┐    WS :81    ┌─────────────┐
│  Dashboard  │ ◀───────────▶ │ ESP32       │
│  (SolidJS)  │              │ + Servo     │
└──────────────┘              └─────────────┘
```

Messages are JSON — see `openspec/changes/remote-dashboard/specs/websocket-protocol/spec.md` for the full protocol spec.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Web Dashboard                         │
│  ┌─────────────┐  ┌──────────────┐  ┌─────────────────┐  │
│  │ StatusPanel │  │ ControlPanel │  │ CalibrationView  │  │
│  └─────────────┘  └──────────────┘  └─────────────────┘  │
└────────────────────────────┬────────────────────────────────┘
                             │ WebSocket
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                         ESP32                               │
│  ┌──────────────┐  ┌───────────────┐  ┌────────────────┐  │
│  │ StateMachine │  │ ServoControl  │  │ StepCounter    │  │
│  │ IDLE/SHAKING │  │ MG996R driver │  │ Zero-crossing  │  │
│  └──────────────┘  └───────────────┘  └────────────────┘  │
│         │                  │                  │            │
│         └──────────────────┼──────────────────┘            │
│                            ▼                               │
│                    ┌─────────────┐                         │
│                    │   Servo     │ ◀── shakes D3 device    │
│                    └─────────────┘                         │
└─────────────────────────────────────────────────────────────┘
```

## Tech Stack

- **ESP32** — microcontroller
- **PlatformIO** — firmware build
- **Arduino** — firmware framework
- **SolidJS** — dashboard UI
- **WebSockets** — real-time control
- **OpenSCAD** — 3D models

## Development

```bash
# Firmware
cd firmware
pio run upload
pio monitor

# Dashboard
cd dashboard/ui
bun dev

# Desktop overlay, with a simulated shaker on port 8181
cd overlay
bun install
bun scripts/fake-esp32.ts
bun run tauri dev
```

To use the simulated shaker, start the dashboard server with `ESP32_HOST=localhost ESP32_PORT=8181`.

## License

MIT
