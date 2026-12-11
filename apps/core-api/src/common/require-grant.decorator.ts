import { SetMetadata } from '@nestjs/common';
import { GrantType } from '@roadboard/domain';


export const REQUIRED_GRANT_KEY = 'requiredGrant';


export const RequireGrant = (grantType: GrantType) =>
  SetMetadata(REQUIRED_GRANT_KEY, grantType);


export const GRANT_RESOURCE_KEY = 'grantResource';


/** Table a bare `:id` route param names. The grant guard resolves the project from it alone. */
export type GrantResourceType = 'project' | 'task' | 'phase' | 'decision' | 'memory';


/**
 * Declares which resource a bare `:id` addresses on a controller whose `@RequireGrant` routes use
 * `:id` without `:projectId`. Without it the grant guard refuses such a route (403, fail-closed).
 */
export const GrantResource = (resource: GrantResourceType) =>
  SetMetadata(GRANT_RESOURCE_KEY, resource);
