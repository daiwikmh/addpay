const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

export function createSpendCap(cap: number, spentToday = 0, clock: () => number = Date.now) {
  let day = dayOf(clock());
  let spent = spentToday;
  const held = new Map<string, number>();

  const roll = () => {
    const today = dayOf(clock());
    if (today === day) return;
    day = today;
    spent = 0;
  };

  return {
    reserve: (id: string, amount: number) => {
      roll();
      if (!Number.isFinite(amount) || amount < 0 || held.has(id) || spent + amount > cap) return false;
      spent += amount;
      held.set(id, amount);
      return true;
    },
    confirm: (id: string) => {
      held.delete(id);
    },
    release: (id: string) => {
      const amount = held.get(id);
      if (amount === undefined) return;
      held.delete(id);
      spent -= amount;
    },
    spent: () => {
      roll();
      return spent;
    },
  };
}

export type SpendCap = ReturnType<typeof createSpendCap>;
