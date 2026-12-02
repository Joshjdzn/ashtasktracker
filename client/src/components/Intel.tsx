// Phase 7 on screen: a suggestion (what was noticed and why, an action you
// approve, Not now, Dismiss with a word on why), what deserves attention next
// (each with its reasons and how the order works), and the proposals a
// scheduling question returns. Nothing here changes anything until you press
// the action, and every action is one Undo.

import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Clock, Info, Lightbulb, MoreHorizontal, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { KIND_LABEL, type Suggestion } from '../../../shared/intel/detect';
import { FEEDBACK_LABEL, type SuggestionFeedback } from '../../../shared/intel/kinds';
import { FLEX_LABEL, ORDER_RULES, TIER_LABEL, type Recommendation } from '../../../shared/intel/focus';
import { dayWord } from '../../../shared/intel/words';
import { useActions } from '../store/actions';
import { useDay } from '../store/react';
import { Button } from './ui';
import { Menu, Popover, usePopover } from './Popover';
import { TaskRow } from './TaskRow';
import '../styles/intel.css';

const nextMonday = (today: string) => { let d = addDays(today, 1); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1); return d; };

export function SuggestionCard({ s, compact }: { s: Suggestion; compact?: boolean }) {
  const act = useActions();
  const day = useDay();
  const later = usePopover();
  const why = usePopover();
  const [open, setOpen] = useState(!compact);
  const snooze = (until: string) => act.intel.snooze(s, until, dayWord(until, day.today));
  const dismiss = (f?: SuggestionFeedback) => act.intel.dismiss(s, f);
  return (
    <article className={`sugg ${s.urgent ? 'urgent' : ''}`} aria-label={s.title}>
      <div className="sugg-head">
        <Lightbulb aria-hidden className="sugg-icon" />
        <div className="sugg-main">
          <span className="sugg-kind">{KIND_LABEL[s.kind]}{s.urgent ? ' · soon' : ''}</span>
          <h3 className="sugg-title">{s.title}</h3>
        </div>
        {compact && (
          <button className="icon-btn" aria-expanded={open} aria-label={open ? 'Less' : 'Why, and what to do'} onClick={() => setOpen((o) => !o)}>
            <ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden />
          </button>
        )}
      </div>
      {open && <p className="sugg-why">{s.why}</p>}
      {open && (
        <div className="sugg-actions">
          {s.actions.map((a, i) => (
            <Button key={a.label} variant={i === 0 ? 'sm' : 'sm ghost'} icon={i === 0 ? <Check aria-hidden /> : undefined} onClick={() => { act.intel.accept(s, a); }}>{a.label}</Button>
          ))}
          <Link className="btn sm ghost" to={s.link}>Look</Link>
          <Button variant="sm ghost" icon={<Clock aria-hidden />} ref={later.anchor} onClick={later.toggle} aria-haspopup="menu" aria-expanded={later.open}>Not now</Button>
          <Button variant="sm ghost" icon={<MoreHorizontal aria-hidden />} ref={why.anchor} onClick={why.toggle} aria-haspopup="menu" aria-expanded={why.open} aria-label="Dismiss, or say why">Dismiss</Button>
          <Popover anchor={later.anchor} open={later.open} onClose={later.hide} label="Bring it back" width={240}>
            <Menu close={later.hide} items={[
              { label: 'Tomorrow', run: () => snooze(addDays(day.today, 1)) },
              { label: 'In three days', run: () => snooze(addDays(day.today, 3)) },
              { label: 'Next week', run: () => snooze(nextMonday(day.today)) },
            ]} />
          </Popover>
          <Popover anchor={why.anchor} open={why.open} onClose={why.hide} label="Dismiss" width={260}>
            <Menu close={why.hide} items={[
              { label: 'Dismiss', icon: <X aria-hidden />, run: () => dismiss() },
              null,
              { label: `Dismiss: ${FEEDBACK_LABEL.not_useful.toLowerCase()}`, icon: <ThumbsDown aria-hidden />, run: () => dismiss('not_useful') },
              { label: `Dismiss: ${FEEDBACK_LABEL.wrong.toLowerCase()}`, icon: <ThumbsDown aria-hidden />, run: () => dismiss('wrong') },
              { label: `Dismiss: ${FEEDBACK_LABEL.handled.toLowerCase()}`, icon: <Check aria-hidden />, run: () => dismiss('handled') },
              null,
              { label: 'Useful (keep it)', icon: <ThumbsUp aria-hidden />, run: () => act.intel.rate(s, 'useful') },
            ]} />
          </Popover>
        </div>
      )}
    </article>
  );
}

export function SuggestionList({ list, compact, empty }: { list: Suggestion[]; compact?: boolean; empty?: string }) {
  if (!list.length) return empty ? <p className="dim small">{empty}</p> : null;
  return <div className="stack s3">{list.map((s) => <SuggestionCard key={s.key} s={s} compact={compact} />)}</div>;
}

/** What to do next, each with its tier and reasons; "How this is ordered" opens the rules. */
export function NextUp({ items, more, hideDate }: { items: Recommendation[]; more?: number; hideDate?: boolean }) {
  const day = useDay();
  const [rules, setRules] = useState(false);
  const uid = useId();
  // each row is a list item itself (TaskRow); its reasons sit under it and describe it
  return (
    <div className="next-up">
      <div className="next-list" role="list">
        {items.map((r, i) => (
          <div key={String(r.task.key ?? r.task.id)} className="next-item">
            <TaskRow task={r.task} day={day} opts={{ hideDate, reason: null, describedBy: `${uid}-${i}` }} />
            <div className="next-why" id={`${uid}-${i}`}>
              <span className={`chip ${r.tier === 1 ? 'salmon' : r.tier === 2 ? 'yellow' : r.tier === 3 ? 'cyan' : ''}`}>{TIER_LABEL[r.tier]}</span>
              <span className={`chip ${r.flex === 'hard' ? 'red' : r.flex === 'flexible' ? 'lavender' : ''}`}>{FLEX_LABEL[r.flex]}</span>
              {r.reasons.map((x) => <span key={x.kind + x.text} className="why">{x.text}</span>)}
            </div>
          </div>
        ))}
      </div>
      <div className="next-foot">
        {!!more && <span className="dim small">and {more} more in the lanes below</span>}
        <button className="link small" aria-expanded={rules} onClick={() => setRules((v) => !v)}><Info aria-hidden className="inline-icon" />How this is ordered</button>
      </div>
      {rules && <ul className="order-rules">{ORDER_RULES.map((r) => <li key={r}>{r}</li>)}</ul>}
    </div>
  );
}
