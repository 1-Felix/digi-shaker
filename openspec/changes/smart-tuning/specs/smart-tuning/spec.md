## ADDED Requirements

### Requirement: Proposing a setting
The system SHALL propose the amplitude and frequency with the highest expected improvement in real steps per minute, based on the calibrations stored for the current center angle.

#### Scenario: No calibration for this center angle
- **WHEN** the user starts smart tuning and no calibration exists for the current center angle
- **THEN** the first proposal SHALL be the current setting

#### Scenario: No further gain expected
- **WHEN** no allowed setting is expected to gain at least 3%
- **THEN** the system SHALL say that another trial is unlikely to help and SHALL offer the best measured setting
- **AND** the user SHALL still be able to measure the most promising setting within the safety limits, or the best one again

#### Scenario: Near tie
- **WHEN** several measured settings are within 3% of the highest rate
- **THEN** the best setting SHALL be the one with the lowest amplitude times frequency

### Requirement: Safety limits
A proposed setting SHALL stay within 1 Hz and a factor of 1.5 in amplitude of a measured setting, within 0° to 180° of servo travel, and at or below 8 Hz.

#### Scenario: A trial resets the ESP32
- **WHEN** the ESP32 reboots during a trial because of a brownout, a panic, or a watchdog
- **THEN** the trial SHALL end, the shaker SHALL stay idle, and settings with at least that amplitude and frequency SHALL not be proposed again until tuning ends

#### Scenario: The user rejects a setting
- **WHEN** the user marks the proposed or running setting as too rough
- **THEN** the shaker SHALL stop and the same exclusion SHALL apply

### Requirement: Running a trial
A trial SHALL start only after the user enters the Digivice's total step count. It SHALL be 60 seconds of shaking, in one shake unless it is paused. The system SHALL stop the shaker after it, restore the saved settings, and ask for the total step count again.

#### Scenario: Submitting a reading
- **WHEN** the user submits a total that is 0 to the oscillation count higher than the total before the trial
- **THEN** the system SHALL store the difference as a calibration and make a new proposal

#### Scenario: Implausible reading
- **WHEN** the total after the trial is lower than the one before it, or higher by more than the oscillation count
- **THEN** the system SHALL refuse it, say why, and let the user correct both totals

#### Scenario: Next trial
- **WHEN** the user has entered a total before
- **THEN** the system SHALL fill in the last one as the start of the next trial, let the user change it, and ask for an update if the shaker has moved since

#### Scenario: Pause
- **WHEN** any client sends `stop`, `resetCount`, or `battle` while a trial shakes
- **THEN** the shaker SHALL stop, the trial SHALL keep the shakes made so far, and the command SHALL still take effect

#### Scenario: Battle heard by the overlay
- **WHEN** a client reports a battle while a trial shakes or pauses
- **THEN** the trial SHALL not count the shakes since the battle began

#### Scenario: Paused trial
- **WHEN** a trial is paused
- **THEN** the user SHALL be able to resume it for the rest of the 60 seconds, to discard it, and to end it early once it has 20 seconds of shaking
- **AND** `start` from any client SHALL resume it

#### Scenario: Tuning by hand during a trial
- **WHEN** any client sends the `tune` command during a trial
- **THEN** the trial SHALL end without a stored calibration, and the command SHALL still take effect

#### Scenario: Controls during a trial
- **WHEN** a trial runs
- **THEN** the tuning controls SHALL be locked and show the settings the shaker reports, and SHALL show the saved settings again when the trial ends

#### Scenario: Settings change during a trial
- **WHEN** any client sends `config` during a trial
- **THEN** the system SHALL refuse it with an error

### Requirement: Applying the result
The system SHALL save trial settings only when the user finishes tuning.

#### Scenario: Finish
- **WHEN** the user finishes tuning
- **THEN** the best measured amplitude and frequency SHALL be saved and sent to the shaker, with center angle, shake duration, and rest duration unchanged

#### Scenario: Cancel
- **WHEN** the user cancels tuning
- **THEN** the settings from before tuning SHALL remain in force

#### Scenario: Undo
- **WHEN** the user undoes the last result
- **THEN** the settings from before tuning SHALL be saved and sent again

### Requirement: Recent average
The panel SHALL show the average shake rate and the estimated real step rate over the last seven days, both per minute including rest. Trial runs SHALL not count.
