export type LedgerKind = "revenue" | "cost";

export type LedgerSource = "escrow" | "gas" | "inference";

export interface LedgerEntry {
  id: string;
  agent: string;
  kind: LedgerKind;
  source: LedgerSource;
  amount: number;
  unit: string;
  counterparty: string | null;
  external: boolean;
  tx: string | null;
  at: string;
  note: string;
}

export type UnitTotals = Record<string, number>;

export interface AgentBooks {
  agent: string;
  revenueExternal: UnitTotals;
  revenueInternal: UnitTotals;
  costs: UnitTotals;
  net: UnitTotals;
}

export interface LedgerEntryView extends LedgerEntry {
  txUrl: string | null;
}

export interface LedgerView {
  network: string;
  explorer: string;
  headline: {
    revenueExternal: UnitTotals;
    revenueInternal: UnitTotals;
    costs: UnitTotals;
    costsByType: Record<string, UnitTotals>;
    net: UnitTotals;
  };
  agents: AgentBooks[];
  entries: LedgerEntryView[];
  rules: string[];
  settings: { inferencePriced: boolean };
}
