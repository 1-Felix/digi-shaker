## MODIFIED Requirements

### Requirement: Throughput computation
The system SHALL compute throughput in steps per minute including rest time. When `shaking_duration_s` is available, throughput SHALL be `sum(actualSteps) / (sum(shaking_duration_s) / 60) × dutyCycle`. When it is not available, throughput SHALL be `frequency × avgRatio × 60 × dutyCycle`. `dutyCycle` SHALL be `shakeDuration / (shakeDuration + restDuration)` from the saved settings.

#### Scenario: Measured and computed settings are comparable
- **WHEN** two settings have the same frequency and ratio, and only one has a tracked duration
- **THEN** both SHALL have the same throughput
