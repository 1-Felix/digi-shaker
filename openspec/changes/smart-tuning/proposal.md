## Why

Finding good shake settings takes manual trial and error. The dashboard ranks the settings that were calibrated, but the user still has to guess which setting to try next and when to stop.

The goal is the highest number of real Digivice steps per minute. The shaker cannot measure that number. `stepCount` counts the servo's sine wave oscillations, and the screenshot in `assets/Calibration View.png` shows that the Digivice registers 26% to 64% of them. An optimizer that only watched `stepCount` would pick the highest frequency every time. The only evidence of a real step is the count that the user reads off the Digivice, so the tuner has to make each reading worth as much as possible.

## What changes

- Add a smart tuning mode. It proposes a setting, runs a 60 second trial, asks for the Digivice's step count, and uses the answer to choose the next setting.
- Reuse every calibration that is already stored for the current center angle, so tuning does not start from zero.
- Stop proposing trials when another one is unlikely to help, and apply the best measured setting.
- Show the average shake rate and the estimated real step rate of the last seven days, so the gain is visible.
- Fix the efficiency table, which compares two different units.

## Capabilities

### New capabilities
- `smart-tuning`: the trial loop, the choice of the next setting, the safety limits, and the dashboard panel

### Modified capabilities
- `calibration-throughput`: measured throughput includes rest time, like computed throughput

## Impact

- **Backend**: new `optimizer.ts` and `smart-tune.ts`, one new column in `sessions`, new WebSocket messages
- **Frontend**: new `SmartTunePanel.tsx`
- **Firmware**: no changes
