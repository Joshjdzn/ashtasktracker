import { CHANGELOG } from '../../../shared/changelog';
import { PageHead, Panel } from '../components/ui';

export function WhatsNewPage() {
  return (
    <>
      <PageHead title="What’s new" />
      <div className="stack s4" style={{ maxWidth: 760 }}>
        {CHANGELOG.map((c) => {
          const [y, m, d] = c.date.split('-').map(Number) as [number, number, number];
          return (
            <Panel key={c.id} title={c.title} sub={`${m}/${d}/${y}`}>
              <p>{c.body}</p>
            </Panel>
          );
        })}
      </div>
    </>
  );
}
