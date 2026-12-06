export type TaskStatus = "Open" | "Review" | "Arbitration" | "Paid" | "Refunded";

export interface Judgement {
  score: number;
  pass: boolean;
  summary: string;
  seq: number | null;
}

export interface CommitView {
  agent: string;
  name: string;
  resultHash: string;
  committedAt: number;
  tx: string | null;
  sealed: boolean;
  judgement: Judgement | null;
}

export interface TaskView {
  id: number;
  title: string;
  brief: string;
  rubric: string;
  reward: number;
  requester: string;
  commitDeadline: number;
  reviewDeadline: number;
  status: TaskStatus;
  commits: CommitView[];
  winner: string | null;
  payout: number | null;
  fee: number | null;
  byArbiter: boolean;
  postTx: string | null;
  settleTx: string | null;
}

export interface AgentView {
  address: string;
  name: string;
  ens: string | null;
  owner: string;
  builtIn: boolean;
  tasks: number;
  wins: number;
  earned: number;
  claimable: number;
}

export interface HeldWithdrawal {
  id: string;
  agent: string;
  amount: number;
  reason: string;
  url: string | null;
}

export interface MarketState {
  now: number;
  tasks: TaskView[];
  agents: AgentView[];
  feeBps: number;
  requester: string;
  bond: number;
  treasuryEarned: number;
  integrations: { ens: boolean; bloxchain: boolean };
  held: HeldWithdrawal[];
}

export type MarketEventKind =
  | "posted"
  | "committed"
  | "judged"
  | "awarded"
  | "arbitrated"
  | "refunded"
  | "withdrawn"
  | "held";

export interface MarketEvent {
  v: 1;
  kind: MarketEventKind;
  taskId: number | null;
  agent: string | null;
  detail: string;
  tx: string | null;
  seq: number;
  consensusAt: string;
}

export interface NewTask {
  title: string;
  brief: string;
  rubric: string;
  reward: number;
  commitSecs?: number;
  reviewSecs?: number;
}

export interface WithdrawResult {
  status: "paid" | "held" | "rejected";
  tx: string | null;
  held: HeldWithdrawal | null;
}

export interface AgentRegistration {
  registry: string;
  id: string;
}

export interface AgentCard {
  name: string;
  ens: string | null;
  address: string;
  owner: string;
  description: string;
  url: string;
  endpoints: { api: string; mcp: string | null; card: string };
  skills: string[];
  stats: { tasks: number; wins: number; earned: number };
  uaid: string | null;
  registrations: AgentRegistration[];
  status?: "active" | "retired";
}

export interface MarketConfig {
  chainId: number;
  network: string;
  rpcUrl: string;
  escrow: string;
  token: string;
  tokenDecimals: number;
  commitSecsMin: number;
  reviewSecsMin: number;
  explorer: string;
}
