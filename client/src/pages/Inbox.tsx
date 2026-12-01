// The Inbox: what you captured without a day or a place. Sorting it is quick:
// each row has Today, Tomorrow and Move right there (or keys t, m, and the
// menu), and selecting several changes them together.

import { useMemo } from 'react';
import { Inbox } from 'lucide-react';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Rows } from '../components/Lists';
import { QuestionsPanel } from '../components/Questions';
import { CaptureBox } from '../components/QuickAdd';
import { useCaptureScope } from '../components/QuickAdd';
import { Empty, PageHead } from '../components/ui';

export function InboxPage() {
  const data = useData();
  const day = useDay();
  useCaptureScope(null);
  const tasks = useMemo(() => liveTasks(data).filter((t) => t.status === 'inbox').sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [data]);
  return (
    <>
      <PageHead title="Inbox" sub={tasks.length ? `${tasks.length} to sort. Give each a day, a place, or let it go.` : undefined} />
      <div className="stack s4">
        <QuestionsPanel />
        <div className="panel capture-panel"><CaptureBox scope={null} compact placeholder="Capture anything… sort it later" /></div>
        <div className="panel">
          {tasks.length
            ? <Rows tasks={tasks} day={day} opts={{ triage: true }} />
            : <Empty icon={<Inbox aria-hidden />} title="Your Inbox is empty">Everything you’ve captured has a day or a place. New things you add without one land here.</Empty>}
        </div>
      </div>
    </>
  );
}
