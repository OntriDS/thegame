import { jwtVerify } from 'jose';
import type { AuthUser } from '@/lib/iam-service';
import { CharacterRole } from '@/types/enums';

const VALID_CHARACTER_ROLES = new Set<string>(Object.values(CharacterRole) as string[]);

const parseCharacterRoles = (rawRoles: unknown, label: string): CharacterRole[] => {
  if (!rawRoles) return [];
  if (!Array.isArray(rawRoles)) {
    throw new Error(`${label} roles must be an array.`);
  }

  const seen = new Set<string>();
  const parsed: CharacterRole[] = [];

  for (const rawRole of rawRoles) {
    if (typeof rawRole !== 'string') {
      throw new Error(`${label} roles must contain role strings.`);
    }

    const role = rawRole.trim();
    if (!role) continue;

    if (!VALID_CHARACTER_ROLES.has(role)) {
      throw new Error(`Invalid role "${role}" in ${label.toLowerCase()} roles.`);
    }

    if (!seen.has(role)) {
      seen.add(role);
      parsed.push(role as CharacterRole);
    }
  }

  return parsed;
};

/** Edge-safe verification for the existing TheGame IAM session/M2M JWT contract. */
export async function verifySessionJwt(token: string): Promise<AuthUser | null> {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) return null;

  try {
    const secretBytes = new TextEncoder().encode(secret);
    const { payload: jwtPayload } = await jwtVerify(token, secretBytes, {
      algorithms: ['HS256'],
      issuer: 'iam-service',
    });

    const data = jwtPayload as Record<string, unknown>;

    if (data.type === 'm2m') {
      return {
        userId: `system:${data.appId}`,
        accountId: 'system',
        username: data.appId as string,
        email: `${data.appId}@du.system`,
        characterId: 'system',
        roles: [CharacterRole.AGENT],
        isActive: true,
      };
    }

    if (data.roles && Array.isArray(data.roles)) {
      data.roles = parseCharacterRoles(data.roles, 'Token');
    } else if (typeof data.roles === 'string') {
      data.roles = parseCharacterRoles([data.roles], 'Token');
    }

    return data as unknown as AuthUser;
  } catch (error) {
    console.error('[IAM] JWT Verification failed:', error);
    return null;
  }
}
