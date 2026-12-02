// The weekly review: fifteen minutes, one step at a time. What you got done,
// your Inbox, what's unfinished or overdue (and routines asking you), what's
// due next week, your projects, what you're waiting on and what you owe, your
// routines and weekly goals, areas due a review, next week's priorities, and
// anything else on your mind. A step with nothing in it is skipped. Your
// place is saved as you go, so another device picks up where you are.
// Nothing changes unless you change it (and each change can be undone).

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CalendarCheck, Check, Star } from 'lucide-react';
import { type Step, STEPS, STEP_TITLE, hasContent, weeklyReview } from '../../../shared/review/weekly';
import { type Ref, type Task, TERMINAL } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { WeekCalendar, useWeekCount } from '../components/DayCalendar';
import { areaList, projectList, routineList, storedTasks } from '../store/select';
import { Rows } from '../components/Lists';
import { CommitmentRows } from '../components/Commitments';
import { QuestionsPanel, useQuestions } from '../components/Questions';
import { CaptureBox } from '../components/QuickAdd';
import { Button, PageHead } from '../components/ui';
import { FLAG_SHORT, ProgressLine, flagText } from './Projects';
import { dayInline, dayOfInstant, shortDay } from '../format';
import { useSuggestions, useWorld } from '../intel/use';
import { weeklySummary } from '../../../shared/intel/briefing';
import { SuggestionList } from '../components/Intel';

const MAX_PRIORITIES = 5;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function WeeklyReviewPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const asked = useQuestions();
  const allTasks = useMemo(() => [...data.tasks.values()], [data]);
  const w = useMemo(() => weeklyReview({ tasks: allTasks, projects: projectList(data), areas: areaList(data), routines: routineList(data) },
    { today: day.today, zone: day.tz, rollover: day.rollover, weekStart: day.weekStart, selfId: day.selfId, health: data.settings.projectHealth }), [allTasks, data, day]);
  const saved = data.reviews.get(`weekly:${w.period}`);
  const calendar = useWeekCount(w.next.from);
  const { shown: suggestions } = useSuggestions();
  const steps = STEPS.filter((s) => hasContent(w, s, asked.length, calendar, suggestions.length));
  const [step, setStep] = useState<Step | null>(null);
  // where you were (on this device or another), else the first step with something in it
  const current: Step = step ?? (saved && !saved.completedAt && steps.includes(saved.step as Step) ? saved.step as Step : steps[0]!);
  const i = steps.indexOf(current);
  // on a narrow screen the steps scroll sideways: keep the one you're on in view
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = strip.current, on = nav?.querySelector<HTMLElement>('[aria-current="step"]');
    if (nav && on && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
  }, [current]);
  const go = (to: Step) => {
    setStep(to);
    const seen = [...new Set([...(saved?.progress.seen ?? []), current])];
    act.saveReview(w.period, { step: to, progress: { seen } });
    window.scrollTo({ top: 0 });
  };
  const finish = () => {
    act.saveReview(w.period, { step: current, completed: true, progress: { seen: [...new Set([...(saved?.progress.seen ?? []), ...steps])] } }, 'Week reviewed. Have a good one.');
    nav('/');
  };
  const done = !!saved?.completedAt;
  const finishedOn = saved?.completedAt ? dayInline(dayOfInstant(saved.completedAt, { tz: day.tz, rollover: day.rollover }), day.today) : '';

  return (
    <>
      <PageHead crumbs={<Link to="/review">End of day</Link>} title="Weekly review"
        sub={done ? `You finished this week’s review ${/^(today|yesterday)$/.test(finishedOn) ? finishedOn : `on ${finishedOn}`}. You can go through it again.` : `The week of ${shortDay(w.period)}. About fifteen minutes; steps with nothing in them are skipped.`} />
      <nav ref={strip} className="review-steps" aria-label="Steps">
        {steps.map((s, n) => (
          <button key={s} className={`rstep ${s === current ? 'on' : ''} ${(saved?.progress.seen ?? []).includes(s) ? 'seen' : ''}`} aria-current={s === current ? 'step' : undefined} onClick={() => go(s)}>
            <span className="tnum">{n + 1}</span><span className="rstep-label">{STEP_TITLE[s]}</span>
          </button>
        ))}
      </nav>
      <section className="panel review-step" aria-label={STEP_TITLE[current]}>
        <h2 className="review-step-title">{STEP_TITLE[current]}</h2>
        <StepBody step={current} w={w} />
        <div className="review-nav">
          {i > 0 && <Button variant="ghost" icon={<ArrowLeft aria-hidden />} onClick={() => go(steps[i - 1]!)}>Back</Button>}
          <span className="dim small tnum">Step {i + 1} of {steps.length}</span>
          {i < steps.length - 1
            ? <Button variant="primary" onClick={() => go(steps[i + 1]!)}>Next: {STEP_TITLE[steps[i + 1]!]}<ArrowRight aria-hidden /></Button>
            : <Button variant="primary" icon={<CalendarCheck aria-hidden />} onClick={finish}>Finish the review</Button>}
        </div>
      </section>
    </>
  );
}

function StepBody({ step, w }: { step: Step; w: ReturnType<typeof weeklyReview> }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  switch (step) {
    case 'summary': return <WeekSummary />;
    case 'suggestions': return <WeekSuggestions />;
    case 'done': return (
      <div className="stack s3">
        <p className="muted">{plural(w.done.length, 'task')} done in the last seven days{w.finishedProjects.length ? `, and ${plural(w.finishedProjects.length, 'project')} finished: ${w.finishedProjects.map((p) => p.name).join(', ')}` : ''}.</p>
        <Rows tasks={w.done} day={day} />
      </div>
    );
    case 'inbox': return (
      <div className="stack s3">
        <p className="muted">Give each a day, a place, or let it go.</p>
        <Rows tasks={w.inbox} day={day} opts={{ triage: true }} />
      </div>
    );
    case 'overdue': return (
      <div className="stack s4">
        <QuestionsPanel />
        {w.overdue.length > 0 && <div className="stack s2"><h3 className="block-title">Past their deadline</h3><Rows tasks={w.overdue} day={day} /></div>}
        {w.carried.length > 0 && <div className="stack s2"><h3 className="block-title">Planned for an earlier day</h3><p className="muted small">Still there because nothing moves unless you move it. Pick a day, someday, or cancel.</p><Rows tasks={w.carried} day={day} /></div>}
      </div>
    );
    case 'calendar': return <WeekCalendar from={w.next.from} />;
    case 'deadlines': return <div className="stack s3"><p className="muted">From {dayInline(w.next.from, day.today)} to {dayInline(w.next.to, day.today)}.</p><Rows tasks={w.deadlines} day={day} /></div>;
    case 'projects': return (
      <ul className="review-projects">
        {w.projects.map(({ project: p, flags, next }) => (
          <li key={String(p.id)}>
            <Link to={`/projects/${String(p.id)}`}><b>{p.name}</b></Link>
            <ProgressLine tasks={storedTasks(data).filter((t) => sameRef(data, t.projectId, p.id))} />
            {flags.length > 0 ? <span className="small">{flags.map((f) => <span key={f.rule}><b>{FLAG_SHORT[f.rule]}.</b> {flagText(f, day.today)}. </span>)}</span> : <span className="small dim">Nothing needs a look.</span>}
            {next.length > 0 && <span className="small"><span className="dim">Next:</span> {next.map((t) => t.title).join(' · ')}</span>}
          </li>
        ))}
      </ul>
    );
    case 'waiting': return (
      <div className="stack s4">
        {w.waiting.due.length > 0 && <div className="stack s2"><h3 className="block-title">Follow-ups due</h3><Rows tasks={w.waiting.due} day={day} /></div>}
        {w.waiting.late.length > 0 && <div className="stack s2"><h3 className="block-title">Past when they were expected</h3><Rows tasks={w.waiting.late} day={day} /></div>}
        {w.waiting.long.length > 0 && <div className="stack s2"><h3 className="block-title">Waiting two weeks or more</h3><Rows tasks={w.waiting.long} day={day} /></div>}
        <p className="small"><Link className="link" to="/waiting">Waiting On</Link> has Nudge on each.</p>
      </div>
    );
    case 'promises': return <CommitmentRows list={w.promises} empty="Nothing owed." />;
    case 'routines': return (
      <ul className="review-routines">
        {w.routines.map(({ routine: r, done, missed, skipped, open, goal }) => (
          <li key={String(r.id)}>
            <Link to={`/routines/${String(r.id)}`}>{r.title}</Link>
            <span className="small dim tnum">
              {goal ? `${goal.progress} of ${goal.target}${goal.unit ? ` ${goal.unit}` : ''} this week` : [done && `${done} done`, missed && `${missed} not done in its window`, skipped && `${skipped} skipped`, open && `${open} still open`].filter(Boolean).join(', ') || 'Nothing due'}
            </span>
          </li>
        ))}
      </ul>
    );
    case 'areas': return (
      <ul className="review-areas">
        {w.areas.map((a) => (
          <li key={String(a.id)}><Link to={`/areas/${String(a.id)}`}>{a.name}</Link><Button variant="sm" icon={<Check aria-hidden />} onClick={() => act.area.reviewed(a)}>Reviewed</Button></li>
        ))}
      </ul>
    );
    case 'priorities': return <Priorities period={w.period} candidates={[...w.overdue, ...w.deadlines, ...w.projects.flatMap((p) => p.next), ...w.carried]} />;
    case 'mind': return (
      <div className="stack s3">
        <p className="muted">Anything you’ve been carrying in your head. One line each (paste a list to add many); they land in your Inbox.</p>
        <CaptureBox scope={null} placeholder="Something on your mind…" />
      </div>
    );
  }
}

function Priorities({ period, candidates }: { period: string; candidates: Task[] }) {
  const data = useData();
  const act = useActions();
  const day = useDay();
  // your picks are the review's own (saved as you tap, on this device at once)
  const picked: Ref[] = data.reviews.get(`weekly:${period}`)?.progress.priorities ?? [];
  const list = [...new Map([...picked.map((r) => find(data, data.tasks, r)).filter((t): t is Task => !!t), ...candidates].filter((t) => !t.deletedAt && !TERMINAL.has(t.status)).map((t) => [String(t.id), t])).values()].slice(0, 20);
  const toggle = (t: Task) => {
    const on = picked.some((r) => sameRef(data, r, t.id));
    if (!on && picked.length >= MAX_PRIORITIES) return;
    const next = on ? picked.filter((r) => !sameRef(data, r, t.id)) : [...picked, t.id];
    act.saveReview(period, { progress: { priorities: next } });
  };
  return (
    <div className="stack s3">
      <p className="muted">Up to {MAX_PRIORITIES} you most want done this coming week. They’re shown at the top of Today all week.</p>
      <ul className="prio-list">
        {list.map((t) => {
          const on = picked.some((r) => sameRef(data, r, t.id));
          return (
            <li key={String(t.id)}>
              <button className={`prio ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggle(t)} disabled={!on && picked.length >= MAX_PRIORITIES}>
                <Star aria-hidden />{t.title}{t.deadlineDate && <span className="dim small">due {dayInline(t.deadlineDate, day.today)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The week behind and ahead in a few lines (shared/intel/briefing.ts weeklySummary): what got done, promises kept, routines, what's at risk. */
function WeekSummary() {
  const w = useWorld();
  const data = useData();
  const s = useMemo(() => weeklySummary(w, data.suggestions), [w, data.suggestions]);
  const r = s.routines;
  return (
    <div className="stack s3">
      <ul className="plain-bullets">
        <li>{plural(s.done.length, 'task')} finished in the last seven days{s.kept ? `, ${s.kept} of them ${s.kept === 1 ? 'a promise or request' : 'promises or requests'} kept` : ''}.</li>
        {r.done + r.late + r.missed > 0 && <li>Routines: {r.done} done in their window, {r.late} done late, {r.missed} not done in their window.</li>}
        <li>{s.dueNext.length ? `${plural(s.dueNext.length, 'task')} due in the next seven days.` : 'Nothing is due in the next seven days.'}</li>
        {s.projects.length > 0 && <li>Projects that need you: {s.projects.slice(0, 4).map((p) => `${p.project.name} (${p.why})`).join('; ')}.</li>}
        {s.risks.map((x) => <li key={'project' in x ? `p${String(x.project.id)}` : x.due}>{x.why}</li>)}
        {s.suggestions.length > 0 && <li>{plural(s.suggestions.length, 'suggestion')} to look at, a few steps on.</li>}
      </ul>
      <p className="dim small">Counted from your records on this device. <Link to="/insights">Insights</Link> has the longer view.</p>
    </div>
  );
}

/** The suggestions step (R31): the ones you haven't set aside, to accept, snooze or dismiss as you go. */
function WeekSuggestions() {
  const { shown } = useSuggestions();
  return (
    <div className="stack s3">
      <p className="muted">Found in your records by plain rules. Accept, snooze or dismiss each; dismissed ones stay away until their facts change.</p>
      <SuggestionList list={shown} />
    </div>
  );
}
