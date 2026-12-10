import { describe, expect, it } from 'vitest';
import { pickActiveTeams } from './api';


const team = (id: string) => ({ id, name: `Team ${id}`, slug: id });


describe('pickActiveTeams', () => {

  it('keeps only teams of active memberships', () => {

    const teams = pickActiveTeams([
      { status: 'inactive', team: team('a') },
      { status: 'active', team: team('b') },
      { status: 'pending', team: team('c') },
      { status: 'active' },
    ]);

    expect(teams.map((t) => t.id)).toEqual(['b']);
  });
});
