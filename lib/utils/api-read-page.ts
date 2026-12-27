export interface ApiReadPage {
  limit: number;
  offset: number;
}

export function parseApiReadPage(params: URLSearchParams): ApiReadPage | null {
  const rawLimit = params.get('limit');
  const rawOffset = params.get('offset');
  const limit = rawLimit === null ? 10 : Number(rawLimit);
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) return null;
  return { limit, offset };
}

export function pageById<T extends { id: string }>(records: readonly T[], page: ApiReadPage): T[] {
  return [...records]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .slice(page.offset, page.offset + page.limit);
}
