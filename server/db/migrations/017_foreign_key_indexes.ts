// Phase 8 (performance, docs/performance.md): an index under every foreign key
// that points at a task's neighbours from the tasks table. Without them, removing
// a row these columns name makes Postgres read every task to find the ones that
// pointed at it: restoring ten years of history spent 108 of its 125 seconds
// deleting the old tasks (each one checked `carried_into_id` across all of them),
// and emptying the trash, removing a section, a routine's rule or an area paid
// the same per row.
export default /* sql */ `
CREATE INDEX IF NOT EXISTS tasks_carried_into ON tasks (carried_into_id) WHERE carried_into_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_section ON tasks (section_id) WHERE section_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_rule ON tasks (rule_id) WHERE rule_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_area ON tasks (area_id) WHERE area_id IS NOT NULL;
`;
