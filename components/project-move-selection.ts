// Keep the selection even while its detail is loading, so a decision on the
// previously displayed offer cannot bring it back.
export function moveSelection<T>(load: (id: string) => Promise<T>, show: (detail: T) => void, fail: () => void) {
  let latest: { id: string } | undefined;
  async function select(id: string) {
    const selection = { id };
    latest = selection;
    try {
      const detail = await load(id);
      if (latest === selection) show(detail);
    } catch {
      if (latest === selection) fail();
    }
  }
  return {
    select,
    refresh(id: string) {
      if (latest?.id === id) return select(id);
    },
    clear() { latest = undefined; },
  };
}
