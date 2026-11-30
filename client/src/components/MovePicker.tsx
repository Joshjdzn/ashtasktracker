// Where a task lives: a project (and section), an area, or neither. One
// searchable list; a name that doesn't exist yet becomes a new project.

import { Folder, Inbox } from 'lucide-react';
import type { Ref, Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { canon, find } from '../store/local';
import { useData } from '../store/react';
import { activeProjects, areaList } from '../store/select';
import { Picker, type PickOption } from './Picker';

export function MoveMenu({ tasks, done }: { tasks: Task[]; done: () => void }) {
  const data = useData();
  const act = useActions();
  const areas = areaList(data);
  const options: PickOption[] = [];
  for (const p of activeProjects(data)) {
    const area = p.areaId != null ? find(data, data.areas, p.areaId) : undefined;
    options.push({ id: `p:${String(p.id)}`, label: p.name, hint: area?.name, icon: <Folder aria-hidden />, group: 'Projects' });
    for (const s of p.sections) options.push({ id: `s:${String(p.id)}:${String(s.id)}`, label: `${p.name} › ${s.name}`, icon: <span className="pick-indent" aria-hidden />, group: 'Projects' });
  }
  for (const a of areas.filter((x) => !x.archivedAt)) options.push({ id: `a:${String(a.id)}`, label: a.name, icon: <i className="dot" style={{ background: a.color }} aria-hidden />, group: 'Areas' });
  options.push({ id: 'none', label: 'No project or area', icon: <Inbox aria-hidden />, group: 'Elsewhere' });

  const current = tasks.length === 1 ? tasks[0]! : null;
  const selected = new Set<string>();
  if (current?.sectionId != null && current.projectId != null) selected.add(`s:${String(canon(data, current.projectId))}:${String(canon(data, current.sectionId))}`);
  else if (current?.projectId != null) selected.add(`p:${String(canon(data, current.projectId))}`);
  else if (current?.areaId != null) selected.add(`a:${String(canon(data, current.areaId))}`);

  const ref = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));
  const pick = (id: string) => {
    done();
    if (id === 'none') { act.move(tasks, { projectId: null, sectionId: null, areaId: null }, 'no project or area'); return; }
    // ids are "p:<project>", "a:<area>", "s:<project>:<section>"; a local id has its own ":" ("k:…")
    const kind = id.slice(0, 1);
    if (kind === 'p') { const p = find(data, data.projects, ref(id.slice(2))); act.move(tasks, { projectId: ref(id.slice(2)), sectionId: null, areaId: null }, p?.name ?? 'the project'); return; }
    if (kind === 'a') { const ar = find(data, data.areas, ref(id.slice(2))); act.move(tasks, { areaId: ref(id.slice(2)), projectId: null, sectionId: null }, ar?.name ?? 'the area'); return; }
    if (kind === 's') {
      const rest = id.slice(2);
      const p = activeProjects(data).find((x) => rest.startsWith(`${String(x.id)}:`));
      if (!p) return;
      const sid = ref(rest.slice(String(p.id).length + 1));
      const s = p.sections.find((x) => String(x.id) === String(sid));
      act.move(tasks, { projectId: p.id, sectionId: sid, areaId: null }, `${p.name} › ${s?.name ?? 'section'}`);
    }
  };
  return (
    <Picker
      placeholder="Move to…" options={options} selected={selected} onPick={pick}
      onCreate={(name) => { done(); const p = act.project.create({ name }); act.move(tasks, { projectId: p, sectionId: null, areaId: null }, name); }}
      createLabel={(t) => `New project “${t}”`}
    />
  );
}
