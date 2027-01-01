import { NotFoundException } from '@nestjs/common';
import { CodeflowService } from './codeflow.service';


const REPO = { id: 'r1', projectId: 'p1', name: 'repo' };


function makePrisma() {
  return {
    codeRepository: {
      findFirst: vi.fn(({ where }: { where: { id: string; projectId?: string } }) =>
        Promise.resolve(where.id === REPO.id && where.projectId === REPO.projectId ? REPO : null)),
      update: vi.fn().mockResolvedValue(REPO),
      delete: vi.fn().mockResolvedValue(REPO),
    },
    architectureSnapshot: { findMany: vi.fn().mockResolvedValue([]) },
  };
}


describe('CodeflowService', () => {

  let prisma: ReturnType<typeof makePrisma>;
  let svc: CodeflowService;

  beforeEach(() => {
    delete process.env.GRAPH_SYNC_USE_OUTBOX;
    prisma = makePrisma();
    svc = new CodeflowService(prisma as never);
  });


  it.each<[string, (projectId: string) => Promise<unknown>, unknown]>([
    ['getRepository', (projectId) => svc.getRepository('r1', projectId), REPO],
    ['updateRepository', (projectId) => svc.updateRepository('r1', projectId, { name: 'new' }), REPO],
    ['deleteRepository', (projectId) => svc.deleteRepository('r1', projectId), REPO],
    ['listSnapshots', (projectId) => svc.listSnapshots('r1', projectId), []],
  ])('%s returns 404 when the repository is not in the project', async (_name, call, expected) => {
    await expect(call('p2')).rejects.toBeInstanceOf(NotFoundException);

    expect(prisma.codeRepository.update).not.toHaveBeenCalled();
    expect(prisma.codeRepository.delete).not.toHaveBeenCalled();
    expect(prisma.architectureSnapshot.findMany).not.toHaveBeenCalled();

    await expect(call('p1')).resolves.toEqual(expected);
  });
});
