import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';

import { JobsService } from './jobs.service';


describe('JobsService.enqueueThumbnailRefresh', () => {

  it('deduplicates by project without a fixed jobId', async () => {

    const add = vi.fn();
    const queue = { add } as unknown as Queue;
    const service = new JobsService(queue, queue, queue, queue, queue, queue);

    await service.enqueueThumbnailRefresh('p1');

    expect(add).toHaveBeenCalledWith('refresh', { projectId: 'p1' }, {
      deduplication: { id: 'p1' },
      removeOnComplete: 100,
      removeOnFail: 50,
      attempts: 2,
      backoff: { type: 'fixed', delay: 60_000 },
    });
  });
});
