// Shared from another app (the manifest's share target): the first line in a
// quick add box, read as usual (dates, people, projects), and the rest, link
// included, in the new task's notes. Nothing is added until you press Enter.

import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Share2 } from 'lucide-react';
import { CaptureBox, type Added, type CaptureScope } from '../components/QuickAdd';
import { Empty, PageHead, Panel } from '../components/ui';
import { sharedText } from '../share';

export function SharePage() {
  const [params] = useSearchParams();
  const { line, notes } = useMemo(() => sharedText(params.get('title'), params.get('text'), params.get('url')), [params]);
  const scope = useMemo<CaptureScope>(() => ({ defaults: notes ? { description: notes } : {}, label: 'Inbox', icon: <Share2 aria-hidden /> }), [notes]);
  const [added, setAdded] = useState<Added | null>(null);
  return (
    <>
      <PageHead title="Add what you shared" sub="Check the title, then press Enter. The rest goes in its notes." />
      <Panel>
        {added ? (
          <Empty icon={<Check aria-hidden />} title={`Added to ${added.where}`} action={<Link className="btn primary" to="/">Done</Link>}>“{added.title}”</Empty>
        ) : (
          <div className="stack s3">
            <CaptureBox scope={scope} autoFocus initialText={line} onAdded={setAdded} placeholder="What to do with it" />
            {notes && (
              <div className="share-notes">
                <span className="dim small">Notes</span>
                <p>{notes}</p>
              </div>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
