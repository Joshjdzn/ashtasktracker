// Ask (docs/product.md §15.3): questions about your own records. The common
// ones are answered on this device by rules (offline too), each answer listing
// the records it's built from and how it was worked out. A question the rules
// don't know can go to AI, if you've turned it on: it reads through a few
// read-only lookups, and any change it suggests is shown for you to approve,
// one at a time, as an ordinary change you can undo.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Info, MessageCircleQuestion, Send, Sparkles } from 'lucide-react';
import { answer, EXAMPLES, type Answer, type AnswerItem, type AiAskShape } from '../../../shared/intel/ask';
import type { ApplyableOp } from '../../../shared/ops';
import type { Task } from '../../../shared/tasks/model';
import { dayWord } from '../../../shared/intel/words';
import { api, useSave } from '../api';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { useWorld } from '../intel/use';
import { update } from '../../../shared/intel/detect';
import { AiDisclosure, useAi, type AiResult } from '../components/Ai';
import { Button, Empty, PageHead, Panel, useToast } from '../components/ui';
import '../styles/intel.css';

type AiAnswer = Pick<AiAskShape, 'answer' | 'refs' | 'proposals'> & { dropped: number };
type Turn = { q: string; rules: Answer | null; ai?: AiAnswer; aiNote?: string };

const linkOf = (it: { type: string; ref: unknown }) =>
  it.type === 'task' ? `/tasks?task=${encodeURIComponent(String(it.ref))}` : it.type === 'project' ? `/projects/${encodeURIComponent(String(it.ref))}`
    : it.type === 'area' ? `/areas/${encodeURIComponent(String(it.ref))}` : '/calendar';

export function AskPage() {
  const w = useWorld();
  const data = useData();
  const ai = useAi();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const ask = (question: string) => {
    const text = question.trim();
    if (!text) return;
    setTurns((t) => [{ q: text, rules: answer(w, text, data.suggestions) }, ...t]);
    setQ('');
  };
  const send = useSave((question: string) => api<AiResult<AiAnswer>>('/api/ai/ask', { body: { question } }), {
    onSuccess: (r, question) => setTurns((t) => t.map((x) => (x.q === question && !x.ai ? (r.ok ? { ...x, ai: r.value } : { ...x, aiNote: r.message }) : x))),
  });
  return (
    <>
      <PageHead title="Ask" sub="Questions about your own tasks, calendar and commitments. The common ones are answered on this device, from your records." />
      <div className="stack s4">
        <Panel>
          <form className="ask-form" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            <input className="input" aria-label="Your question" placeholder="What should I prepare for tomorrow?" value={q} maxLength={1000} onChange={(e) => setQ(e.target.value)} />
            <Button type="submit" variant="primary" icon={<Send aria-hidden />} disabled={!q.trim()}>Ask</Button>
          </form>
          <div className="ask-examples">
            {EXAMPLES.map((x) => <button key={x.intent} className="chip ask-chip" onClick={() => ask(x.question)}>{x.question}</button>)}
          </div>
        </Panel>
        {!turns.length && <div className="panel"><Empty icon={<MessageCircleQuestion aria-hidden />} title="Ask about your own records">Pick a question above, or type your own.</Empty></div>}
        {turns.map((t, i) => (
          <Panel key={`${i}-${t.q}`} title={t.q}>
            {t.rules ? <RulesAnswer a={t.rules} /> : (
              <div className="stack s3">
                <p>The rules don’t know that question. They answer ones like: {EXAMPLES.slice(0, 3).map((x) => `“${x.question}”`).join(', ')}.</p>
                {ai.on && !t.ai && !t.aiNote && (
                  <div><Button variant="ghost" icon={<Sparkles aria-hidden />} busy={send.isPending && asking === null} onClick={() => setAsking(t.q)}>Ask with AI</Button></div>
                )}
                {!ai.on && <p className="dim small">With AI turned on (Settings → AI), free-form questions can be answered too.</p>}
              </div>
            )}
            {t.aiNote && <p className="dim">{t.aiNote}</p>}
            {t.ai && <AiAnswerView a={t.ai} />}
          </Panel>
        ))}
      </div>
      <AiDisclosure open={asking !== null} what="assistant" status={ai.status} onCancel={() => setAsking(null)}
        onSend={() => { const question = asking!; setAsking(null); send.mutate(question, { onError: () => toast({ kind: 'error', message: 'The AI couldn’t be reached just now.' }) }); }} />
    </>
  );
}

function ItemList({ items }: { items: AnswerItem[] }) {
  if (!items.length) return null;
  return (
    <ul className="ask-items">
      {items.map((it, i) => (
        <li key={`${it.type}-${String(it.ref)}-${i}`}><Link to={linkOf(it)}>{it.label}</Link>{it.detail && <span className="dim"> · {it.detail}</span>}</li>
      ))}
    </ul>
  );
}

function RulesAnswer({ a }: { a: Answer }) {
  const [how, setHow] = useState(false);
  return (
    <div className="stack s3">
      <p>{a.text}</p>
      <ItemList items={a.items} />
      <button className="link small ask-how" aria-expanded={how} onClick={() => setHow((v) => !v)}><Info aria-hidden className="inline-icon" />How this was worked out</button>
      {how && <p className="dim small">{a.how} Answered on this device, without AI.</p>}
    </div>
  );
}

/** An AI answer: its words, the records it points to (from your device), and changes to approve one by one. */
function AiAnswerView({ a }: { a: AiAnswer }) {
  const w = useWorld();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [done, setDone] = useState<Set<number>>(new Set());
  const refs = useMemo(() => a.refs.map((r): AnswerItem | null => {
    if (r.type === 'task') { const t = find(data, data.tasks, r.id); return t ? { type: 'task', ref: t.id, label: t.title, detail: '' } : null; }
    if (r.type === 'project') { const p = find(data, data.projects, r.id); return p ? { type: 'project', ref: p.id, label: p.name, detail: '' } : null; }
    const e = find(data, data.events, r.id); return e ? { type: 'event', ref: e.id, label: e.title, detail: '' } : null;
  }).filter((x): x is AnswerItem => !!x), [a.refs, data]);
  const proposals = a.proposals.map((p) => ({ p, t: p.taskId != null ? find(data, data.tasks, p.taskId) : undefined })).filter((x) => x.p.action === 'create_task' || !!x.t);
  const opFor = (p: AiAskShape['proposals'][number], t: Task | undefined): { op: ApplyableOp; label: string } | null => {
    const upd = (changes: Parameters<typeof update>[2], label: string) => (t ? { label, op: update(w, t, changes) } : null);
    switch (p.action) {
      case 'schedule': return upd({ scheduledDate: p.date }, `Plan “${t?.title}” for ${dayWord(p.date!, day.today)}`);
      case 'set_deadline': return upd({ deadlineDate: p.date }, `Make “${t?.title}” due ${dayWord(p.date!, day.today)}`);
      case 'follow_up': return upd({ followUpDate: p.date }, `Follow up on “${t?.title}” ${dayWord(p.date!, day.today)}`);
      case 'complete': return upd({ status: 'done' }, `Mark “${t?.title}” done`);
      case 'create_task': return { label: `Add “${p.title}”${p.date ? ` for ${dayWord(p.date, day.today)}` : ''}`, op: { id: crypto.randomUUID(), type: 'task.create', key: crypto.randomUUID(), fields: { title: p.title!, ...(p.date ? { scheduledDate: p.date, status: 'open' } : {}) } } };
    }
  };
  return (
    <div className="stack s3 ask-ai">
      <p className="ask-ai-head"><Sparkles aria-hidden className="inline-icon" /> Answered by AI, from the records it looked up. Check it.</p>
      <p className="ask-ai-text">{a.answer}</p>
      <ItemList items={refs} />
      {proposals.length > 0 && (
        <div className="stack s2">
          <p className="dim small">It suggests these changes. Nothing changes unless you approve one.</p>
          {proposals.map(({ p, t }, i) => {
            const x = opFor(p, t);
            if (!x) return null;
            return (
              <div key={i} className="aside-row">
                <div className="aside-text"><span>{x.label}</span><span className="dim small">{p.why}</span></div>
                <Button variant="sm" icon={<Check aria-hidden />} disabled={done.has(i)} onClick={() => { act.intel.apply('assistant', x.label, [x.op]); setDone((d) => new Set(d).add(i)); }}>{done.has(i) ? 'Done' : 'Approve'}</Button>
              </div>
            );
          })}
        </div>
      )}
      {a.dropped > 0 && <p className="dim small">{a.dropped} {a.dropped === 1 ? 'part' : 'parts'} of its answer pointed at records it hadn’t looked up, or didn’t check out, and {a.dropped === 1 ? 'was' : 'were'} left out.</p>}
    </div>
  );
}
