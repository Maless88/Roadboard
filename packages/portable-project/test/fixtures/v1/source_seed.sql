-- Hand-written seed for contract v1 fixtures. Applied to a DB already migrated to v2.
-- All source IDs contain SRCID-; created_at/updated_at use the 2011-11-11T11:11 canary family.

INSERT INTO projects (id, slug, name, description, status, owner_team_id, owner_user_id, created_at, updated_at)
VALUES ('SRCID-proj-src', 'portable-demo', 'Portable Demo', 'Café ☕ 🚀 path/to <tag>' || char(10) || 'second line', 'active', 'SRCID-team', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO projects (id, slug, name, description, status, owner_team_id, owner_user_id, created_at, updated_at)
VALUES ('SRCID-proj-other', 'other-project', 'Other Project', NULL, 'draft', 'SRCID-team', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');

INSERT INTO decisions (id, project_id, title, summary, rationale, outcome, status, impact_level, resolved_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-dec-1', 'SRCID-proj-src', 'Use SQLite', 'Keep it local', 'CANARY-DECISION-1a7f because it is simple', 'Adopted', 'accepted', 'high', '2027-01-20T08:00:00+00:00', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:40Z', '2011-11-11T11:11:40Z');
INSERT INTO decisions (id, project_id, title, summary, rationale, outcome, status, impact_level, resolved_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-dec-0', 'SRCID-proj-src', 'Defer sync', 'Later', NULL, NULL, 'open', 'medium', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:50Z', '2011-11-11T11:11:50Z');
INSERT INTO decisions (id, project_id, title, summary, rationale, outcome, status, impact_level, resolved_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-dec-other', 'SRCID-proj-other', 'CANARY-OTHER-DECISION-5a5a', 'Other summary', NULL, NULL, 'open', 'low', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');

INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-a', 'SRCID-proj-src', NULL, 'Zeta', NULL, 'planned', 1, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-b', 'SRCID-proj-src', NULL, 'Alpha', 'Second of the tied pair', 'in_progress', 1, '2027-01-15', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-c', 'SRCID-proj-src', 'SRCID-dec-1', 'Design', NULL, 'completed', 0, '2027-01-10 08:00:00', '2027-01-31T23:59:59+00:00', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-d', 'SRCID-proj-src', 'SRCID-dec-other', 'Ship', NULL, 'blocked', 2, NULL, '2027-03-01 08:30:00', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-neg', 'SRCID-proj-src', NULL, 'Backlog', NULL, 'planned', -5, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-t1', 'SRCID-proj-src', NULL, 'Twin', 'Twin created second', 'planned', 3, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:50Z', '2011-11-11T11:11:50Z');
INSERT INTO phases (id, project_id, decision_id, title, description, status, order_index, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-t2', 'SRCID-proj-src', NULL, 'Twin', 'Twin created first', 'planned', 3, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:10Z', '2011-11-11T11:11:10Z');
INSERT INTO phases (id, project_id, title, status, order_index, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-phase-other', 'SRCID-proj-other', 'Other phase', 'planned', 0, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');

INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-c', 'SRCID-proj-src', 'SRCID-phase-c', 'Task C', NULL, 'done', 'critical', 'CANARY-ASSIGNEE-9b1c', '2027-03-10T01:30:00+02:00', 'Shipped. CANARY-NOTES-4e2d', '2027-03-09 12:00:00.5', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:30Z', '2011-11-11T11:11:30Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-a', 'SRCID-proj-src', 'SRCID-phase-c', 'Task A', NULL, 'todo', 'medium', NULL, '2027-01-15', NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:50.111Z', '2011-11-11T11:11:50.111Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-b', 'SRCID-proj-src', 'SRCID-phase-c', 'Task B', 'Second by time', 'done', 'high', NULL, '2027-01-15T23:59:59.999Z', NULL, '2027-02-01 09:15', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:10.5Z', '2011-11-11T11:11:10.5Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-e', 'SRCID-proj-src', 'SRCID-phase-c', 'Task E', 'Naïve café 🚀 a/b <b>&</b> "q" back\slash' || char(9) || 'tab' || char(10) || 'line two', 'blocked', 'medium', NULL, NULL, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:30.000Z', '2011-11-11T11:11:30.000Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-d', 'SRCID-proj-src', 'SRCID-phase-c', 'Task D', NULL, 'cancelled', 'low', NULL, '2027-04-01 10:00:00z', 'Dropped', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:50.111Z', '2011-11-11T11:11:50.111Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-f', 'SRCID-proj-src', 'SRCID-phase-neg', 'Triage backlog', NULL, 'todo', 'low', NULL, NULL, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:59Z', '2011-11-11T11:11:59Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-g', 'SRCID-proj-src', 'SRCID-phase-d', 'Ship it', NULL, 'todo', 'high', NULL, NULL, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:01Z', '2011-11-11T11:11:01Z');
INSERT INTO tasks (id, project_id, phase_id, title, description, status, priority, assignee_id, due_date, completion_notes, completed_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-task-other', 'SRCID-proj-other', 'SRCID-phase-other', 'CANARY-OTHER-PROJECT-8d0a', NULL, 'todo', 'low', NULL, NULL, NULL, NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');

INSERT INTO memory_entries (id, project_id, type, title, body, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-mem-a', 'SRCID-proj-src', 'operational_note', 'Run order', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:45Z', '2011-11-11T11:11:45Z');
INSERT INTO memory_entries (id, project_id, type, title, body, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-mem-b', 'SRCID-proj-src', 'handoff', 'Handoff note', 'CANARY-MEMORY-6c3b keep the seed stable', 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:15Z', '2011-11-11T11:11:15Z');
INSERT INTO memory_entries (id, project_id, type, title, body, created_by_user_id, updated_by_user_id, created_at, updated_at)
VALUES ('SRCID-mem-other', 'SRCID-proj-other', 'learning', 'CANARY-OTHER-MEMORY-7b7b', NULL, 'CANARY-USER-2f8e', 'CANARY-USER-2f8e', '2011-11-11T11:11:11.111Z', '2011-11-11T11:11:11.111Z');
