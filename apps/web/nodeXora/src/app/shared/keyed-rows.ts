// Assign occurrence numbers before filtering so identical rows keep separate DOM nodes.
export function keyedRows<T extends object>(items: readonly T[], identity: (item: T) => unknown) {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const key = JSON.stringify(identity(item));
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return { ...item, rowKey: key + ':' + occurrence };
  });
}
