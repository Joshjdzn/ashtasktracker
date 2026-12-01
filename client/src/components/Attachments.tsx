// Files on a task or a project: attach (online), open (signed in, as a
// download; images preview), remove (with Undo). Hidden behind one button
// until there's something attached.

import { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import type { Attachment, Ref } from '../../../shared/tasks/model';
import { MAX_FILE_BYTES, isInline, sizeText } from '../../../shared/attachments';
import { useActions } from '../store/actions';
import { useDay } from '../store/react';
import { dayInline, dayOfInstant } from '../format';
import { Button, useOnline, useToast } from './ui';

export function Attachments({ on, files, compact = false }: { on: { taskId?: Ref; projectId?: Ref }; files: Attachment[]; compact?: boolean }) {
  const act = useActions();
  const day = useDay();
  const toast = useToast();
  const online = useOnline();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const local = typeof (on.taskId ?? on.projectId) === 'string';
  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const f of [...list]) {
        if (f.size > MAX_FILE_BYTES) { toast({ kind: 'error', message: `${f.name} is too large: ${sizeText(MAX_FILE_BYTES)} at most.` }); continue; }
        try { await act.attachment.upload(f, on); } catch (e) { toast({ kind: 'error', message: `${f.name} wasn’t attached: ${(e as Error).message}` }); }
      }
    } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const button = (
    <>
      <input ref={input} type="file" multiple hidden onChange={(e) => { void pick(e.target.files); }} aria-label="Choose files to attach" />
      <Button variant={compact ? 'ghost sm' : 'sm'} icon={<Paperclip aria-hidden />} busy={busy} disabled={!online || local} onClick={() => input.current?.click()}>
        {files.length ? 'Attach another' : 'Attach a file'}
      </Button>
      {!online && <span className="dim small">Attaching needs a connection.</span>}
      {online && local && <span className="dim small">You can attach files once this is saved.</span>}
    </>
  );
  if (!files.length) return <div className="attach-empty">{button}</div>;
  return (
    <section className={compact ? 'attachments compact' : 'panel attachments'} aria-label="Files">
      <div className="group-head"><Paperclip aria-hidden /><h2>Files</h2><span className="lane-count tnum">{files.length}</span></div>
      <ul className="file-list">
        {files.map((a) => (
          <li key={String(a.key ?? a.id)}>
            {isInline(a.mime) ? <img className="file-thumb" src={`/api/attachments/${String(a.id)}?inline=1`} alt="" loading="lazy" /> : <span className="file-ic" aria-hidden>{a.mime.startsWith('image/') ? <ImageIcon /> : <FileText />}</span>}
            <a className="file-name" href={`/api/attachments/${String(a.id)}`} download={a.name}>{a.name}</a>
            <span className="dim small tnum">{sizeText(a.size)} · {dayInline(dayOfInstant(a.createdAt, day), day.today)}</span>
            <button className="icon-btn sm" aria-label={`Remove ${a.name}`} onClick={() => act.attachment.remove(a)}><Trash2 aria-hidden /></button>
          </li>
        ))}
      </ul>
      <div className="inline-form">{button}</div>
    </section>
  );
}
