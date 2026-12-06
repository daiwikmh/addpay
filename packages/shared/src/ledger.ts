export type LedgerKind = "revenue" | "cost";

export type LedgerSource = "escrow" | "x402-sale" | "network-fee" | "x402-purchase" | "inference";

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
  seq: number | null;
  note: string;
}

export type DegradeLevel = "normal" | "no-inputs" | "no-commits";

export type UnitTotals = Record<string, number>;

export interface AgentBooks {
  agent: string;
  accountId: string | null;
  revenueExternal: UnitTotals;
  revenueInternal: UnitTotals;
  costs: UnitTotals;
  net: UnitTotals;
  level: DegradeLevel;
  balanceHbar: number | null;
}

export interface LedgerEntryView extends LedgerEntry {
  txUrl: string | null;
  messageUrl: string | null;
}

export interface LedgerSettings {
  inputsEnabled: boolean;
  sellerAgent: string;
  payTo: string;
  inferencePriced: boolean;
  pendingPosts: number;
  floors: { inputs: number; commits: number; resume: number };
}

export interface LedgerView {
  topicId: string;
  topicUrl: string;
  network: string;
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
  settings: LedgerSettings;
}
