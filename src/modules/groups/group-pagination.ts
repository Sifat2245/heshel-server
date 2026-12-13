type GroupPageRow = { id: string; createdAt: Date };

export const GROUP_PAGE_SIZE = 20;

export function groupPagePosition(after?: string | null, order: 'asc' | 'desc' = 'desc') {
  if (!after) return {};
  const [date, id, extra] = after.split('|');
  const createdAt = new Date(date);
  if (!id || extra !== undefined || !Number.isFinite(createdAt.getTime())) {
    throw new Error('Invalid group page cursor.');
  }
  const operator = order === 'asc' ? 'gt' : 'lt';
  return { OR: [{ createdAt: { [operator]: createdAt } }, { createdAt, id: { [operator]: id } }] };
}

export function groupPage<Row extends GroupPageRow>(rows: Row[]) {
  const nodes = rows.slice(0, GROUP_PAGE_SIZE);
  const last = nodes.at(-1);
  return {
    nodes,
    endCursor: rows.length > GROUP_PAGE_SIZE && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}
