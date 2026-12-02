// Phase 8 (performance, docs/performance.md): what an incremental sync asks of
// attachments, project sections and reviews ("changed since") answered from an
// index. With the sync's task and project queries written as a union, a sync
// with nothing new on ten years of history reads a few index entries instead
// of every task (24 ms → 0.1 ms). And a new task goes after the last one at
// its level from an index, instead of reading every task to find it; and a
// project's tasks, deleted ones included (its history, removing it), come
// from an index too (the one there was covers only tasks not in the trash).
export default /* sql */ `
CREATE INDEX IF NOT EXISTS attachments_sync ON attachments (user_id, updated_at);
CREATE INDEX IF NOT EXISTS project_sections_sync ON project_sections (updated_at);
CREATE INDEX IF NOT EXISTS reviews_sync ON reviews (user_id, updated_at);
CREATE INDEX IF NOT EXISTS tasks_top_rank ON tasks (user_id, rank) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS tasks_project_all ON tasks (project_id) WHERE project_id IS NOT NULL;
`;
