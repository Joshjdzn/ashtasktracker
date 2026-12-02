// The daily briefing on Today (docs/product.md §5): one short panel to decide
// the day by. Your appointments, the open time left, at most three things to
// do first with why, and at most three suggestions. The morning agenda
// notification says the same (shared/intel/briefing.ts makes both).

import { Link } from 'react-router-dom';
import { AlertTriangle, CalendarClock, Clock, Lightbulb } from 'lucide-react';
import { mins, plural } from '../../../shared/intel/words';
import { useBriefing } from '../intel/use';
import { Lane } from './Lists';
import { NextUp, SuggestionList } from './Intel';
import '../styles/intel.css';

export function BriefingPanel() {
  const b = useBriefing();
  if (!b.first.length && !b.suggestions.length && !b.appointments.length) return null;
  const first = b.appointments[0];
  return (
    <Lane title="Your day" tone="salmon" id="briefing" collapsible
      sub={b.first.length ? 'What to do first, and why. Your own priorities and deadlines decide the order; nothing here changes anything.' : undefined}>
      <div className="brief">
        <div className="brief-facts">
          {first && (
            <span className="brief-fact"><CalendarClock aria-hidden />
              <span><b>{b.appointments.length === 1 ? first.event.title : plural(b.appointments.length, 'appointment')}</b>{b.appointments.length === 1 ? ` ${first.at ? `at ${first.when}` : 'all day'}` : `, first ${first.event.title} ${first.at ? `at ${first.when}` : 'all day'}`}</span>
            </span>
          )}
          <span className="brief-fact"><Clock aria-hidden /><span><b>{mins(b.openMin)}</b> open today</span></span>
          {b.overloaded && <span className="brief-fact"><AlertTriangle aria-hidden /><span>{mins(b.plannedMin)} planned: more than there’s time for</span></span>}
          {b.unestimated > 0 && <span className="brief-fact"><span>{plural(b.unestimated, 'task')} without an estimate, not counted</span></span>}
        </div>
        {b.first.length > 0 && <NextUp items={b.first} more={b.more} hideDate />}
        {b.suggestions.length > 0 && (
          <>
            <h3><Lightbulb aria-hidden className="inline-icon" /> Suggestions</h3>
            <SuggestionList list={b.suggestions} compact />
            {b.suggestionCount > b.suggestions.length && <Link className="link small" to="/suggestions">All {b.suggestionCount} suggestions</Link>}
          </>
        )}
      </div>
    </Lane>
  );
}
