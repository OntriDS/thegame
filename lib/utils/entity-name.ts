const KEBAB_ENTITY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isKebabEntityName(value: unknown): value is string {
  return typeof value === 'string' && KEBAB_ENTITY_NAME.test(value);
}

/** Return an actionable validation error for a supplied entity name. */
export function entityNameValidationError(
  name: unknown,
  existingName?: unknown,
  required = false,
): string | null {
  if (name === existingName && existingName !== undefined) return null;
  if (name === undefined || name === null) {
    return required ? 'name is required and must use lowercase kebab-case.' : null;
  }
  if (isKebabEntityName(name)) return null;
  return 'name must use lowercase kebab-case with lowercase English letters, digits, and single hyphens (for example: el-ranchito-rent-jul-26).';
}

/** Convert names assembled from labels or customer text into a safe entity slug. */
export function toKebabEntityName(value: unknown): string {
  const normalized = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return normalized || 'unnamed';
}
