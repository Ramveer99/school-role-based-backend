export function parsePagination(query) {
  const parsePositiveInteger = (value, defaultValue) => {
    if (value === undefined) return defaultValue;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;

    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  };

  const page = parsePositiveInteger(query.page, 1);
  const limit = parsePositiveInteger(query.limit, 10);
  const skip = (page - 1) * limit;

  if (page === null || limit === null || limit > 100 || !Number.isSafeInteger(skip)) {
    return null;
  }

  return { page, limit, skip };
}
