import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { SessionsService } from './sessions.service';


function setup(status = 'active') {

  const row = {
    id: 's1', userId: 'caller', expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    user: { id: 'caller', status, username: 'name' },
  };
  const session = {
    findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => (where.id === 'unknown' ? null : row)),
    findMany: vi.fn(async (_args: { select: object }) => []),
    update: vi.fn(async (_args: { select: object }) => ({})),
  };

  return { session, service: new SessionsService({ session } as never) };
}


describe('SessionsService', () => {

  it('validate accepts only an active user', async () => {

    await expect(setup().service.validate('raw')).resolves.toMatchObject({ sessionId: 's1', userId: 'caller' });
    await expect(setup('inactive').service.validate('raw')).rejects.toBeInstanceOf(UnauthorizedException);
  });


  it('findByUser refuses another user', async () => {

    const { session, service } = setup();

    await expect(service.findByUser('other', 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    expect(session.findMany).not.toHaveBeenCalled();
  });


  it('findByUser accepts the caller and does not select the token', async () => {

    const { session, service } = setup();

    await service.findByUser('caller', 'caller');

    const { select } = session.findMany.mock.calls[0]![0];

    expect(select).toMatchObject({ id: true });
    expect(select).not.toHaveProperty('token');
  });


  it('revoke: 404 for an unknown session, 403 for the session of another user', async () => {

    const { session, service } = setup();

    await expect(service.revoke('unknown', 'caller')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.revoke('s1', 'other')).rejects.toBeInstanceOf(ForbiddenException);
    expect(session.update).not.toHaveBeenCalled();
  });


  it('revoke accepts the owner and does not select the token', async () => {

    const { session, service } = setup();

    await service.revoke('s1', 'caller');

    const args = session.update.mock.calls[0]![0];

    expect(args).toMatchObject({ where: { id: 's1' }, data: { revokedAt: expect.any(Date) }, select: { id: true } });
    expect(args.select).not.toHaveProperty('token');
  });
});
