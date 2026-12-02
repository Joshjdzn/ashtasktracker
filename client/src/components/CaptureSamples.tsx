// Capture test samples (R41): kept only when you choose, only on this device;
// shown, redacted and deleted for good here. "Check the rules" scores the rules
// against them on this device: nothing is sent anywhere.

import { useCallback, useEffect, useState } from 'react';
import { FlaskConical, Trash2 } from 'lucide-react';
import { extract, PROPOSAL_KIND_LABEL, type Extraction, type ExtractContext, type ProposalKind } from '../../../shared/capture/extract';
import { COMMITMENT_KINDS, keptFrom, precision, recall, redact, scoreSamples, type CaptureSample, type Counts, type SampleScore } from '../../../shared/capture/samples';
import { deleteAllSamples, deleteSample, listSamples, saveSample } from '../capture-samples';
import { useBoot } from './Shell';
import { Button, Dialog, Field, Panel, useToast } from './ui';

const pct = (x: number | null) => (x === null ? '–' : `${Math.round(100 * x)}%`);
const of = (n: number, d: number) => `${n} of ${d}`;

/** "Keep as a test sample": the text (which you can redact first) and what you kept from it. */
export function KeepSample({ text, ex, ctx, onSaved }: { text: string; ex: Extraction; ctx: ExtractContext; onSaved: () => void }) {
  const { me } = useBoot();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  const kept = keptFrom(ex);
  const save = () => {
    setBusy(true);
    const sample: CaptureSample = { id: crypto.randomUUID(), savedAt: new Date().toISOString(), text: draft, day: { today: ctx.today, now: ctx.now, weekStart: ctx.weekStart }, kept };
    void saveSample(me.id, sample).then(
      () => { setBusy(false); setOpen(false); toast({ kind: 'ok', message: 'Kept as a test sample, on this device only.' }); onSaved(); },
      (e: unknown) => { setBusy(false); toast({ kind: 'error', message: e instanceof Error ? e.message : 'Couldn’t keep it on this device.' }); },
    );
  };
  return (
    <>
      <Button variant="ghost" icon={<FlaskConical aria-hidden />} onClick={() => { setDraft(text); setOpen(true); }}>Keep as a test sample</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Keep as a test sample"
        sub="It stays on this device only: never sent anywhere, not in backups or exports. It's used to check how well the rules read your messages. Delete it any time."
        footer={<>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!draft.trim()} onClick={save}>Keep it</Button>
        </>}>
        <div className="stack s3">
          <Field label="The text, as it will be kept" htmlFor="sample-text" help="Change or remove anything you'd rather not keep. Changing names can change what the rules find in it.">
            <textarea id="sample-text" className="input" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </Field>
          <div><Button variant="sm" onClick={() => setDraft(redact(draft))}>Hide emails, phone numbers and links</Button></div>
          <div>
            <p className="small"><b>What you kept from it</b> (the right answer when it's checked): {kept.length ? '' : 'nothing, so anything the rules find in it counts as wrong.'}</p>
            {kept.length > 0 && <ul className="plain-list small">{kept.map((k, i) => <li key={i}>{PROPOSAL_KIND_LABEL[k.kind]}: {k.title}{k.person ? ` (${k.person})` : ''}{k.deadline ? `, due ${k.deadline}` : ''}</li>)}</ul>}
          </div>
        </div>
      </Dialog>
    </>
  );
}

function ScoreTable({ s }: { s: SampleScore }) {
  const kinds = (Object.keys(s.byKind) as ProposalKind[]).sort((a, b) => Number(!COMMITMENT_KINDS.includes(a)) - Number(!COMMITMENT_KINDS.includes(b)));
  const row = (label: string, c: Counts) => (
    <tr key={label}><th scope="row">{label}</th><td className="num">{pct(precision(c))} <span className="dim">({of(c.correct, c.proposals)})</span></td><td className="num">{pct(recall(c))} <span className="dim">({of(c.found, c.expected)})</span></td></tr>
  );
  return (
    <div className="table-wrap">
      <table className="insight-table">
        <thead><tr><th scope="col">What</th><th scope="col">Precision: of what the rules found, what you kept</th><th scope="col">Recall: of what you kept, what the rules found</th></tr></thead>
        <tbody>
          {row('Commitments (promises, requests, waiting, delegated)', s.commitments)}
          {kinds.map((k) => row(PROPOSAL_KIND_LABEL[k], s.byKind[k]!))}
          {row('Everything', s.all)}
        </tbody>
      </table>
    </div>
  );
}

/** This device's samples: read, delete, and check the rules against them. */
export function SamplesPanel({ ctx, version }: { ctx: ExtractContext; version: number }) {
  const { me } = useBoot();
  const toast = useToast();
  const [samples, setSamples] = useState<CaptureSample[] | null>(null);
  const [score, setScore] = useState<SampleScore | null>(null);
  const [gone, setGone] = useState<'all' | CaptureSample | null>(null);
  const load = useCallback(() => {
    void listSamples(me.id).then(setSamples, () => setSamples([]));
  }, [me.id]);
  useEffect(() => { load(); setScore(null); }, [load, version]);
  const remove = () => {
    const target = gone;
    setGone(null);
    void (target === 'all' ? deleteAllSamples(me.id) : target ? deleteSample(me.id, target.id) : Promise.resolve()).then(
      () => { setScore(null); load(); toast({ kind: 'ok', message: target === 'all' ? 'Every test sample was deleted from this device.' : 'The sample was deleted from this device.' }); },
      () => toast({ kind: 'error', message: 'Couldn’t delete it. Try again.' }),
    );
  };
  if (!samples?.length) return null;
  return (
    <Panel title={`Test samples on this device (${samples.length})`} sub="Messages you chose to keep, with what you kept from each. Only on this device; nothing here is sent anywhere.">
      <div className="stack s3">
        <div className="row-flex">
          <Button variant="sm" onClick={() => setScore(scoreSamples(samples, (s) => extract(s.text, { ...ctx, ...s.day })))}>Check the rules on them</Button>
          <Button variant="sm ghost" icon={<Trash2 aria-hidden />} onClick={() => setGone('all')}>Delete all</Button>
        </div>
        {score && <ScoreTable s={score} />}
        <ul className="plain-list">
          {samples.map((s) => (
            <li key={s.id} className="sample-row">
              <details>
                <summary><span className="small">{new Date(s.savedAt).toLocaleDateString()}: {s.text.slice(0, 80)}{s.text.length > 80 ? '…' : ''}</span></summary>
                <pre className="sample-text">{s.text}</pre>
                <p className="small">You kept {s.kept.length ? s.kept.map((k) => `${PROPOSAL_KIND_LABEL[k.kind].toLowerCase()} “${k.title}”`).join(', ') : 'nothing from it'}.</p>
              </details>
              <Button variant="sm ghost" aria-label={`Delete the sample from ${new Date(s.savedAt).toLocaleDateString()}`} icon={<Trash2 aria-hidden />} onClick={() => setGone(s)}>Delete</Button>
            </li>
          ))}
        </ul>
      </div>
      <Dialog open={!!gone} onClose={() => setGone(null)} title={gone === 'all' ? 'Delete every test sample?' : 'Delete this test sample?'}
        sub="It's removed from this device for good; there's no other copy."
        footer={<><Button variant="ghost" onClick={() => setGone(null)}>Keep</Button><Button variant="danger" onClick={remove}>Delete</Button></>} />
    </Panel>
  );
}
