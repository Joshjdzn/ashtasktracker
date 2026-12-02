// Insights (docs/product.md §15): your history, counted plainly. Each section
// says how it's counted, shows its table, and saves it as CSV. No scores,
// grades or streaks. Worked out by the server (it has more history than this
// device keeps), so it needs a connection.

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Download, Info } from 'lucide-react';
import { toCsv, type Section } from '../../../shared/intel/insights';
import { api } from '../api';
import { Button, Empty, ErrorState, Loading, PageHead, Panel, useOnline } from '../components/ui';
import '../styles/intel.css';

export function InsightsPage() {
  const online = useOnline();
  const [weeks, setWeeks] = useState(8);
  const q = useQuery({ queryKey: ['insights', weeks], queryFn: () => api<{ from: string; to: string; sections: Section[] }>(`/api/insights?weeks=${weeks}`), enabled: online, staleTime: 5 * 60_000 });
  return (
    <>
      <PageHead title="Insights" sub="What happened, counted plainly from your history. No scores or streaks: each part says how it’s counted."
        tools={<select className="select" aria-label="How far back" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
          {[4, 8, 12, 26].map((n) => <option key={n} value={n}>Last {n} weeks</option>)}
        </select>} />
      {!online ? <div className="panel"><Empty icon={<BarChart3 aria-hidden />} title="Insights need a connection">They’re worked out from your full history on the server. Everything else works offline.</Empty></div>
        : q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} retry={() => { void q.refetch(); }} /> : (
          <div className="stack s4">
            {q.data.sections.map((s) => <InsightSection key={s.id} s={s} from={q.data.from} to={q.data.to} />)}
          </div>
        )}
    </>
  );
}

function InsightSection({ s, from, to }: { s: Section; from: string; to: string }) {
  const [how, setHow] = useState(false);
  const save = () => {
    const blob = new Blob([toCsv(s.table)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ash-tasks-${s.id}-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  // A column of counts, shares ("40%", "3 of 5") and blanks ("–") lines up on the right, header included.
  const num = s.table.columns.map((_, j) => s.table.rows.every((r) => typeof r[j] === 'number' || /^(–|\d+%|\d+ of \d+)$/.test(String(r[j]))));
  return (
    <Panel title={s.title} sub={s.summary} label={s.title}
      tools={<Button variant="sm ghost" icon={<Download aria-hidden />} disabled={!s.table.rows.length} onClick={save} aria-label={`Save ${s.title} as CSV`}>CSV</Button>}>
      <div className="stack s3">
        <button className="link small ask-how" aria-expanded={how} onClick={() => setHow((v) => !v)}><Info aria-hidden className="inline-icon" />How it’s counted</button>
        {how && <p className="dim small">{s.how}</p>}
        {s.table.rows.length ? (
          <div className="table-wrap" tabIndex={0} role="region" aria-label={`${s.title}: table`}>
            <table className="insight-table">
              <thead><tr>{s.table.columns.map((c, j) => <th key={c} scope="col" className={num[j] ? 'num' : undefined}>{c}</th>)}</tr></thead>
              <tbody>{s.table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={num[j] ? 'tnum num' : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? 'tnum day' : undefined}>{v}</td>)}</tr>)}</tbody>
            </table>
          </div>
        ) : <p className="dim small">Nothing to show for these weeks.</p>}
      </div>
    </Panel>
  );
}
