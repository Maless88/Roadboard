import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GrantsService } from './grants.service';


interface Grant { id: string; projectId: string; subjectType: string; subjectId: string; grantType: string }

interface Where { projectId: string; subjectType?: string; subjectId?: string | { in: string[] } }


function grant(subjectId: string, grantType: string, subjectType = 'user'): Grant {

  return { id: `g-${subjectId}`, projectId: 'p1', subjectType, subjectId, grantType };
}


function matches(g: Grant, { projectId, subjectType, subjectId }: Where): boolean {

  const ids = typeof subjectId === 'object' ? subjectId.in : [subjectId ?? g.subjectId];

  return g.projectId === projectId && g.subjectType === (subjectType ?? g.subjectType) && ids.includes(g.subjectId);
}


// `teamRole`: the active role of the caller in team t1.
function setup(grants: Grant[] = [], teamRole?: string) {

  const prisma = {
    projectGrant: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => grants.find((g) => g.id === where.id) ?? null),
      findMany: vi.fn(async ({ where }: { where: Where }) => grants.filter((g) => matches(g, where))),
      create: vi.fn(async ({ data }: { data: unknown }) => data),
      delete: vi.fn(async (_args: unknown) => ({})),
    },
    project: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === 'p1' ? { ownerUserId: 'owner' } : null)),
    },
    teamMembership: { findMany: vi.fn(async () => (teamRole ? [{ teamId: 't1', role: teamRole }] : [])) },
  };

  return { prisma, service: new GrantsService(prisma as never) };
}


const DTO = { projectId: 'p1', subjectType: 'user', subjectId: 'u2', grantType: 'task.write' };
const TARGET = grant('u2', 'project.read');
const TEAM_ADMIN_GRANT = grant('t1', 'project.admin', 'team');

const WITHOUT_ADMIN: Array<[string, Grant[], string | undefined]> = [
  ['a caller without grants', [], undefined],
  ['a caller with project.write', [grant('caller', 'project.write')], undefined],
  ['a plain member of a team with project.admin', [TEAM_ADMIN_GRANT], 'member'],
];
const WITH_ADMIN: Array<[string, string, Grant[], string | undefined]> = [
  ['the project owner', 'owner', [], undefined],
  ['a caller with project.admin', 'caller', [grant('caller', 'project.admin')], undefined],
  ['an admin of a team with project.admin', 'caller', [TEAM_ADMIN_GRANT], 'admin'],
];


describe('GrantsService', () => {

  describe('create', () => {

    it.each(WITHOUT_ADMIN)('refuses %s', async (_name, grants, role) => {

      const { prisma, service } = setup(grants, role);

      await expect(service.create(DTO, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.projectGrant.create).not.toHaveBeenCalled();
    });


    it('answers 403 for an unknown project', async () => {

      const { prisma, service } = setup();

      await expect(service.create({ ...DTO, projectId: 'unknown' }, 'owner')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.projectGrant.create).not.toHaveBeenCalled();
    });


    it.each(WITH_ADMIN)('accepts %s and stores the caller as author', async (_name, caller, grants, role) => {

      const { prisma, service } = setup(grants, role);

      await service.create({ ...DTO, grantedByUserId: 'someone-else' }, caller);

      expect(prisma.projectGrant.create).toHaveBeenCalledOnce();
      expect(prisma.projectGrant.create.mock.calls[0]![0].data).toMatchObject({ ...DTO, grantedByUserId: caller });
    });
  });


  describe('findByProject', () => {

    it.each(['p1', 'unknown'])('refuses a caller without project.read on %s', async (projectId) => {

      await expect(setup([TARGET]).service.findByProject(projectId, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    });


    it.each([
      ['the project owner', 'owner'],
      ['a caller with project.read', 'u2'],
    ])('accepts %s', async (_name, caller) => {

      await expect(setup([TARGET]).service.findByProject('p1', caller)).resolves.toEqual([TARGET]);
    });
  });


  describe('delete', () => {

    it('answers 404 for an unknown grant', async () => {

      await expect(setup().service.delete('unknown', 'owner')).rejects.toBeInstanceOf(NotFoundException);
    });


    it.each(WITHOUT_ADMIN)('refuses %s', async (_name, grants, role) => {

      const { prisma, service } = setup([TARGET, ...grants], role);

      await expect(service.delete(TARGET.id, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.projectGrant.delete).not.toHaveBeenCalled();
    });


    it('refuses a team grant whose subject id equals the caller id', async () => {

      const { prisma, service } = setup([grant('caller', 'project.read', 'team')]);

      await expect(service.delete('g-caller', 'caller')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.projectGrant.delete).not.toHaveBeenCalled();
    });


    it.each(WITH_ADMIN)('accepts %s', async (_name, caller, grants, role) => {

      const { prisma, service } = setup([TARGET, ...grants], role);

      await service.delete(TARGET.id, caller);

      expect(prisma.projectGrant.delete).toHaveBeenCalledWith({ where: { id: TARGET.id } });
    });


    it('accepts the user the grant is for', async () => {

      const { prisma, service } = setup([TARGET]);

      await service.delete(TARGET.id, 'u2');

      expect(prisma.projectGrant.delete).toHaveBeenCalledWith({ where: { id: TARGET.id } });
    });
  });


  describe('checkOwnPermission', () => {

    it.each([
      ['another user', 'user', 'u2'],
      ['a team', 'team', 't1'],
      ['a team with the caller id', 'team', 'caller'],
    ])('refuses %s', async (_name, subjectType, subjectId) => {

      const { service } = setup([TARGET]);

      await expect(service.checkOwnPermission({ ...DTO, subjectType, subjectId }, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    });


    it('answers for the caller', async () => {

      const { service } = setup([TARGET]);

      await expect(service.checkOwnPermission({ ...DTO, grantType: 'project.read' }, 'u2')).resolves.toMatchObject({ allowed: true });
      await expect(service.checkOwnPermission(DTO, 'u2')).resolves.toMatchObject({ allowed: false });
    });
  });
});
