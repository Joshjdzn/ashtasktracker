// Anything that puts a change at risk is said plainly, where you'll see it, and
// stays until it's resolved (a toast would disappear):
//   · after a restore: changes made here before it, to save or discard
//   · changes that couldn't be written down on this device (only in this tab)
//   · a browser that keeps nothing (a private window)

import { AlertTriangle, DatabaseBackup, HardDrive } from 'lucide-react';
import { useStore, useSyncState } from '../store/react';
import { Button } from './ui';

export function DeviceAlerts() {
  const store = useStore();
  const s = useSyncState();
  const plural = (n: number, a: string, b: string) => (n === 1 ? a : b);
  return (
    <>
      {s.held > 0 && (
        <div className="device-alert" role="alert">
          <DatabaseBackup aria-hidden />
          <div>
            <b>Your tasks were restored from a backup</b>
            <p>{s.held} change{s.held === 1 ? '' : 's'} made on this device before the restore {plural(s.held, 'hasn’t', 'haven’t')} been saved. {plural(s.held, 'It was', 'They were')} made against the tasks as they were then.</p>
            <div className="form-actions">
              <Button variant="sm salmon" onClick={() => void store.resolveHeld(true)}>Save {plural(s.held, 'it', 'them')} anyway</Button>
              <Button variant="sm" onClick={() => void store.resolveHeld(false)}>Discard {plural(s.held, 'it', 'them')}</Button>
            </div>
          </div>
        </div>
      )}
      {s.unsaved > 0 && (
        <div className="device-alert bad" role="alert">
          <AlertTriangle aria-hidden />
          <div>
            <b>{s.unsaved} change{s.unsaved === 1 ? ' is' : 's are'} only in this tab</b>
            <p>This device’s storage is full or unavailable, so {plural(s.unsaved, 'it', 'they')} couldn’t be kept here. Keep this tab open until {plural(s.unsaved, 'it’s', 'they’re')} saved{s.offline ? ' (when you’re back online)' : ''}.</p>
          </div>
        </div>
      )}
      {s.memoryOnly && s.unsaved === 0 && (
        <div className="device-alert" role="status">
          <HardDrive aria-hidden />
          <div>
            <b>This browser isn’t keeping a copy</b>
            <p>It may be a private window. Changes save while you’re online; keep this tab open until it says All saved.</p>
          </div>
        </div>
      )}
    </>
  );
}
