export type LoanStatus = "Offered" | "Active" | "Closed" | "Defaulted";

export interface Account {
  id: string;
  address: string;
  tUSDC: number;
  rfLP: number;
}

export interface LoanView {
  id: number;
  host: string;
  gpus: number;
  advance: number;
  cap: number;
  repaid: number;
  holdbackBps: number;
  maxHoldbackBps: number;
  status: LoanStatus;
  lastPayout: { gross: number; toPool: number; toHost: number; tx: string } | null;
  ensName: string | null;
}

export interface PoolView {
  totalAssets: number;
  available: number;
  outstanding: number;
  reserve: number;
  shares: number;
  pricePerShare: number;
}

export interface SimView {
  day: number;
  index: number;
  util: number;
  skipNext: boolean;
}

export interface StressRow {
  name: string;
  monthly: number;
  payment: number;
  months: number;
}

export interface Offer {
  advance: number;
  capBps: number;
  holdbackBps: number;
  maxHoldbackBps: number;
  stress: StressRow[];
}

export interface Deployments {
  tUSDC: { id: string; address: string };
  rfLP: { id: string; address: string };
  topicId: string;
  ledgerTopicId: string;
  pool: string;
  sweep: string;
  lender: { id: string; address: string };
  host: { id: string; address: string };
  operator: { id: string; address: string };
  payer: { id: string; address: string };
}

export interface Integrations {
  ens: boolean;
  uniswap: boolean;
  bloxchain: boolean;
  x402: boolean;
}

export interface HeldOffer {
  id: string;
  advance: number;
  holdbackBps: number;
  reason: string;
  url: string;
  status: "held" | "placing";
}

export interface State {
  sim: SimView;
  pool: PoolView;
  loans: LoanView[];
  accounts: { lender: Account; host: Account };
  ids: Deployments;
  integrations: Integrations;
  held: HeldOffer[];
}

export type DecisionKind = "underwrite" | "reprice" | "collect" | "hedge" | "govern";

export interface HcsDecision {
  v: 1;
  kind: DecisionKind;
  loanId: number;
  day: number;
  inputsHash: string;
  output: Record<string, unknown>;
  rationale: string;
  model: string;
  tx: string | null;
  seq?: number;
  consensusAt?: string;
}

export interface ConnectResult {
  loanId: number | null;
  offer: Offer;
  rationale: string;
  seq: number;
  tx: string | null;
  held: HeldOffer | null;
}

export type LedgerKind = "revenue" | "cost";

export interface LedgerEntry {
  v: 1;
  kind: LedgerKind;
  amount: number;
  unit: string;
  source: string;
  tx: string | null;
  seq?: number;
  consensusAt?: string;
}

export interface Ledger {
  topicId: string;
  totals: Record<LedgerKind, Record<string, number>>;
  entries: LedgerEntry[];
}

export interface ForwardEvent {
  day: number;
  gross: number;
  toPool: number;
  toHost: number;
  tx: string | null;
  decisions: number[];
}
