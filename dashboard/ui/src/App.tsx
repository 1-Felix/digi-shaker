import ConnectionIndicator from "./components/ConnectionIndicator";
import BattleBanner from "./components/BattleBanner";
import StatusPanel from "./components/StatusPanel";
import TuningPanel from "./components/TuningPanel";
import EncounterTracker from "./components/EncounterTracker";
import SmartTunePanel from "./components/SmartTunePanel";
import CalibrationPanel from "./components/CalibrationPanel";
import HistoryPanel from "./components/HistoryPanel";
import Toasts from "./components/Toasts";

export default function App() {
  return (
    <div class="app">
      <header class="header">
        <h1>Digi-Shaker</h1>
        <ConnectionIndicator />
      </header>

      <BattleBanner />
      <StatusPanel />
      <EncounterTracker />
      <SmartTunePanel />
      <TuningPanel />
      <CalibrationPanel />
      <HistoryPanel />
      <Toasts />
    </div>
  );
}
