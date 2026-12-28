## 1. Optimizer

- [x] 1.1 Write `recommend()` in `server/optimizer.ts`
- [x] 1.2 Compare strategies in `scripts/simulate-tuning.ts`
- [x] 1.3 Test the proposal rules and safety limits

## 2. Server

- [x] 2.1 Include rest time in measured throughput
- [x] 2.2 Mark trial sessions and compute the recent average
- [x] 2.3 Let `Esp32Client` send trial settings without saving them, and skip auto-resume during a trial
- [x] 2.4 Write the state machine in `server/smart-tune.ts` with tests
- [x] 2.5 Wire the messages in `server/index.ts`

## 3. Dashboard

- [x] 3.1 Add the smart tuning panel
- [x] 3.2 Refresh the sliders when smart tuning applies a setting

## 4. Verification

- [ ] 4.1 Run a full tuning session in the browser against a simulated shaker
- [ ] 4.2 Run a tuning session on the real shaker
