// Today. In Phase 0 there's nothing to do yet, and it says so plainly: the
// lanes (Now, Must do, Could do, Waiting on others, Coming up) arrive with tasks
// in Phase 1 (docs/product.md §5).

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck2 } from 'lucide-react';
import { logicalDate } from '../../../shared/time/logicalday';
import { useBoot } from '../components/Shell';
import { Empty, PageHead, Panel } from '../components/ui';
import { clock, longDate } from '../format';

export function TodayPage() {
  const { me } = useBoot();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const today = logicalDate(now, me.currentTz, me.dayRollover);
  const calendarToday = now.toLocaleDateString('en-CA', { timeZone: me.currentTz });
  const stillYesterday = today < calendarToday;

  return (
    <>
      <PageHead
        title="Today"
        tools={<div className="today-date"><div>{longDate(today)}</div><div className="dim">{clock(now, me.currentTz)}{stillYesterday ? ' · still yesterday’s list until ' + me.dayRollover : ''}</div></div>}
      />
      <Panel>
        <Empty icon={<CalendarCheck2 aria-hidden />} title={`Nothing here yet${me.displayName ? `, ${me.displayName}` : ''}`}>
          Your account, two-step sign-in and encrypted backups are ready. Capturing tasks comes in the next update.
          Meanwhile, check your <Link className="link" to="/settings/profile">time zone and day rollover</Link> and your <Link className="link" to="/settings/backups">backups</Link>.
        </Empty>
      </Panel>
    </>
  );
}
