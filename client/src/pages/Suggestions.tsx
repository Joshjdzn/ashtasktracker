// Suggestions (docs/product.md §15.1): useful things to do, found in your own
// records by plain rules, each with why. Accept one (its action is one Undo),
// set it aside for a few days, or dismiss it (with a word on why, if you like).
// Dismissed ones stay away until the facts behind them change; the ones you set
// aside are listed at the bottom, to bring back.

import { useState } from 'react';
import { Lightbulb, RotateCcw } from 'lucide-react';
import { useData, useDay } from '../store/react';
import { useActions } from '../store/actions';
import { useSuggestions } from '../intel/use';
import { SuggestionList } from '../components/Intel';
import '../styles/intel.css';
import { Button, Empty, PageHead, Panel } from '../components/ui';
import { dayWord } from '../../../shared/intel/words';
import { FEEDBACK_LABEL } from '../../../shared/intel/kinds';
import { KIND_LABEL } from '../../../shared/intel/detect';

export function SuggestionsPage() {
  const { shown, all } = useSuggestions();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [showAside, setShowAside] = useState(false);
  const aside = all.filter((s) => !shown.includes(s));
  const urgent = shown.filter((s) => s.urgent), rest = shown.filter((s) => !s.urgent);
  return (
    <>
      <PageHead title="Suggestions" sub="Found in your own tasks, calendar and routines by plain rules, never sent anywhere. Nothing changes until you choose an action, and each one can be undone." />
      <div className="stack s4">
        {!shown.length && (
          <div className="panel">
            <Empty icon={<Lightbulb aria-hidden />} title="Nothing to suggest right now">
              When a promise runs late, someone hasn’t replied, a deadline won’t fit your time, or a project goes quiet, it shows up here.
            </Empty>
          </div>
        )}
        {urgent.length > 0 && <Panel title="Soon" sub="These are about today or the next day or two."><SuggestionList list={urgent} /></Panel>}
        {rest.length > 0 && <Panel title={urgent.length ? 'When you have a moment' : 'Suggestions'}><SuggestionList list={rest} /></Panel>}
        {aside.length > 0 && (
          <Panel title="Set aside" sub="Dismissed ones come back by themselves only when their facts change; snoozed ones on their day."
            tools={<button className="link small" aria-expanded={showAside} onClick={() => setShowAside((v) => !v)}>{showAside ? 'Hide' : `Show ${aside.length}`}</button>}>
            {showAside && (
              <ul className="plain-list">
                {aside.map((s) => {
                  const st = data.suggestions.get(s.key);
                  const what = st?.state === 'snoozed' && st.until ? `Snoozed until ${dayWord(st.until, day.today)}` : st?.state === 'accepted' ? 'Done' : 'Dismissed';
                  return (
                    <li key={s.key} className="aside-row">
                      <div className="aside-text">
                        <span className="sugg-kind">{KIND_LABEL[s.kind]} · {what}{st?.feedback ? ` · ${FEEDBACK_LABEL[st.feedback]}` : ''}</span>
                        <span>{s.title}</span>
                      </div>
                      <Button variant="sm ghost" icon={<RotateCcw aria-hidden />} onClick={() => { act.intel.bringBack(s); }}>Bring back</Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}
