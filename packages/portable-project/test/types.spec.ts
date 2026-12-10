import { MemoryEntryType, PhaseStatus, ProjectStatus, TaskPriority, TaskStatus } from '@roadboard/domain';
import { describe, expect, it } from 'vitest';

import { MEMORY_TYPES, PHASE_STATUSES, PROJECT_STATUSES, TASK_PRIORITIES, TASK_STATUSES } from '../src';


describe('vocabularies match @roadboard/domain', () => {
  it.each([
    ['project status', PROJECT_STATUSES, ProjectStatus],
    ['phase status', PHASE_STATUSES, PhaseStatus],
    ['task status', TASK_STATUSES, TaskStatus],
    ['task priority', TASK_PRIORITIES, TaskPriority],
    ['memory type', MEMORY_TYPES, MemoryEntryType],
  ] as const)('%s', (_name, tuple, domainEnum) => {
    expect([...tuple]).toEqual(Object.values(domainEnum));
  });
});
