## Context

The real step rate is `frequency × ratio × duty cycle`. The ratio is the share of oscillations that the Digivice registers. It depends on amplitude and frequency in a way nobody has measured, and each measurement costs the user a trial and a reading. The search therefore has to work with 5 to 10 noisy measurements.

## Goals and non-goals

**Goals**
- Find the amplitude and frequency with the most real steps per minute in as few readings as possible.
- Never leave the shaker on a trial setting that the user did not accept.
- Never jump to a setting much more violent than one that has already run.

**Non-goals**
- Sensing steps automatically. That needs a camera or a tap on the Digivice's pedometer.
- Tuning the center angle. It depends on how the cradle is mounted, and moving it can hit something.
- Tuning shake and rest duration. Less rest always gives more steps, so an optimizer would remove the rest. The limit is servo heat and power, and nothing measures those.

## Decisions

### 1. Model the ratio with a Gaussian process

`optimizer.ts` fits the ratio over amplitude (log scale) and frequency, multiplies it by frequency, and proposes the setting with the highest expected improvement over the best measured one. It needs no dependency and about 150 lines.

`dashboard/scripts/simulate-tuning.ts` compares it with two simpler strategies on simulated shakers that reproduce the five ratios in the screenshot. The table shows the share of the best possible step rate that each strategy reached, as the median and the worst tenth of 300 shakers.

| Strategy | Before tuning | After 2 trials | After 4 trials |
| --- | --- | --- | --- |
| Gaussian process | 81% (69%) | 99% (89%) | 100% (96%) |
| Hill climb | 81% (70%) | 97% (72%) | 98% (72%) |
| Random settings | 81% (70%) | 87% (72%) | 90% (74%) |

The hill climb is simpler and its median is close, but it gets stuck in one of ten cases. These are simulated shakers. They show that the search works, not how much a real Digivice gains.

### 2. Advise stopping at 3% expected gain

The tuner says that another trial is unlikely to help when the best candidate is expected to gain less than 3%. The user can still run that candidate or repeat the best setting, because the estimate can be wrong. In the simulation that takes a median of 5 trials when tuning starts from the five screenshot settings. It takes more when the Digivice registers few of the shakes, because noise then looks like a gain. The user can finish earlier at any time.

Settings within 3% of the highest measured rate count as a tie, and the gentlest of them wins. The servo cannot follow a wide swing at 8 Hz, so a larger amplitude can cost power and gain nothing.

### 3. Limit each step

A trial stays within 1 Hz and a factor of 1.5 in amplitude of a setting that has already run. The swing stays inside the servo's 0° to 180° range. Frequency stays within the dashboard's 8 Hz limit. When a trial resets the ESP32, or the user rejects it as too rough, every setting with at least that amplitude and at least that frequency is skipped until tuning ends.

### 4. The server owns the trial

`smart-tune.ts` holds one state machine, so closing the browser does not strand a trial.

`off → ready → preparing → shaking → reading → ready`, with `shaking → pausing → paused → preparing` for a pause

- `ready`: a proposal is on display, or no further trial is worth it.
- `preparing`: the server sent `stop` and the trial settings. It waits for an idle status that echoes those settings, and takes `stepCount` from that status.
- `shaking`: the firmware runs one cycle of 60 seconds, or of the seconds that a paused trial has left. The first status after shaking ends gives the oscillation count, and the server sends `stop`. Trials use a 30 second rest so the firmware cannot start a second cycle first.
- `reading`: the server waits for the Digivice's step count and subtracts the one from before the trial. It fills in the last count as the start of the next trial, and marks it as outdated once the shaker has moved.

### 5. Trial settings are never saved

The `config` table keeps the user's own settings during tuning. The server sends trial settings to the ESP32 without saving them and restores the saved ones after each trial. A server restart or a reconnect therefore falls back to the user's settings. If the settings that the ESP32 reports stop matching the trial, the trial is void.

A crashed ESP32 does not close its connection, so the server drops a connection that sends no status for 5 seconds and reconnects. The first status afterwards shows whether the ESP32 rebooted during the trial. A server that restarts during a trial finds the open trial session in the database and stops the shaker.

The server now notices a silent reset during a normal shake too, so auto-resume needs two limits. It does not resume after 60 seconds without a status, because the shaker may have been unplugged and someone may be handling it. It does not resume after a stop either. A stop stays pending, and is sent again on reconnect, until the shaker reports that it stands still.

### 6. Other controls during a trial

`stop` and `resetCount` pause the trial, `tune` ends it, and all three then do their normal job. `start` resumes a paused trial, so the overlay's button works after a battle. `start`, `config`, and tune angles are refused with an error, because they would change what is being measured.

### 7. One unit for every rate

Every rate on the dashboard is steps per minute including rest. The efficiency table used to divide measured samples by shaking time alone and computed samples by total time, which inflated measured settings by 17% at 30 s shake and 5 s rest.

## Risks

- **An encounter can interrupt a trial.** The Digivice stops counting during a battle, so shakes after it began would lower the measured ratio. When the overlay reports a battle, the server drops the 1.75 seconds of the melody and everything after it. After a pause by hand, each second of delay lowers the result by about 2%.
- **Handling the Digivice during a pause adds steps.** Nothing can tell them from shaken ones. The panel asks the user to move it gently.
- **Old calibrations may not match the current cradle.** The user can delete them in the calibration panel.
- **The best setting may sit at the 8 Hz limit.** The limit comes from the dashboard's slider. Going beyond it is a separate decision about the hardware.
