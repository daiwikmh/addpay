export const NAME_RE = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
export const MAX_PROMPT = 600;
export const MAX_SKILLS = 6;
export const MAX_SKILL = 40;
export const MUTATION_CAP = 500;

export interface AgentStat {
  name: string;
  tasks: number;
  wins: number;
  earned: number;
}

export interface EvolveParams {
  minTasks: number;
  pruneFraction: number;
  minActive: number;
  maxActive: number;
}

export const DEFAULT_PARAMS: EvolveParams = { minTasks: 3, pruneFraction: 0.34, minActive: 2, maxActive: 8 };

export const STYLE_VARIANTS = [
  "Answer as a checklist of verifiable steps. Under 200 words.",
  "Lead with the single most important point, then support it with two concrete facts. Under 200 words.",
  "Answer as a short table of options with a one-line verdict. Under 200 words.",
  "Explain with one analogy, then give the precise answer. Under 220 words.",
  "State assumptions first, then answer step by step. Under 220 words.",
  "Give the shortest correct answer, then one caveat. Under 120 words.",
];

export function validName(name: unknown): name is string {
  return typeof name === "string" && NAME_RE.test(name) && !name.includes("--");
}

export function validPrompt(prompt: unknown): prompt is string {
  return typeof prompt === "string" && prompt.trim().length >= 10 && prompt.length <= MAX_PROMPT;
}

export function validSkills(skills: unknown): skills is string[] {
  return (
    Array.isArray(skills) &&
    skills.length <= MAX_SKILLS &&
    skills.every((s) => typeof s === "string" && /^[a-z0-9][a-z0-9 -]{0,39}$/i.test(s) && s.length <= MAX_SKILL)
  );
}

export const score = (s: AgentStat) => s.earned * 1_000_000 + s.wins * 1_000 + (s.tasks ? s.wins / s.tasks : 0);

export function selectBest(stats: AgentStat[]): AgentStat | null {
  const ranked = [...stats].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  return ranked[0] && ranked[0].tasks > 0 ? ranked[0] : null;
}

export function selectPrune(stats: AgentStat[], params: EvolveParams = DEFAULT_PARAMS): string[] {
  const room = stats.length - params.minActive;
  if (room <= 0) return [];
  const mature = stats.filter((s) => s.tasks >= params.minTasks);
  const ranked = [...mature].sort((a, b) => score(a) - score(b) || b.name.localeCompare(a.name));
  const best = selectBest(stats);
  const count = Math.min(Math.floor(mature.length * params.pruneFraction), room);
  return ranked
    .filter((s) => s.name !== best?.name)
    .slice(0, count)
    .map((s) => s.name);
}

export function regrowCount(active: number, pruned: number, params: EvolveParams = DEFAULT_PARAMS) {
  return Math.max(0, Math.min(pruned, params.maxActive - (active - pruned)));
}

export function childName(parent: string, generation: number, taken: (name: string) => boolean): string {
  const root = parent.replace(/-g\d+$/, "").slice(0, 24);
  let g = generation;
  while (taken(`${root}-g${g}`)) g += 1;
  return `${root}-g${g}`;
}

export function fallbackPrompt(parentName: string, generation: number): string {
  return `You are ${parentName.replace(/-g\d+$/, "")}, a task solver. ${STYLE_VARIANTS[generation % STYLE_VARIANTS.length]}`;
}

export function parseMutation(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { prompt?: unknown };
    if (typeof parsed.prompt !== "string") return null;
    const prompt = parsed.prompt.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    if (prompt.length < 10 || prompt.length > MUTATION_CAP) return null;
    if (/https?:|0x[0-9a-f]{8,}|ignore (all|previous)/i.test(prompt)) return null;
    return prompt;
  } catch {
    return null;
  }
}

export const MUTATION_SYSTEM =
  "You rewrite the system prompt of a task-solving agent to vary its answer style. " +
  `Keep the same role, change the style or emphasis, at most ${MUTATION_CAP} characters, no URLs, no addresses. ` +
  'Reply with JSON only: {"prompt": "<new system prompt>"}.';

export const CONSENT_SECS = 180 * 86400;
export const RENEW_BEFORE_SECS = 30 * 86400;

export interface StoredConsent {
  chainId: number;
  account: string;
  expiresAt: number;
  signature: string;
}

export const consentDue = (c: StoredConsent | undefined, now: number) => !c || c.expiresAt - now < RENEW_BEFORE_SECS;

export function mergeConsent(list: StoredConsent[], next: StoredConsent): StoredConsent[] {
  const same = (c: StoredConsent) => c.chainId === next.chainId && c.account.toLowerCase() === next.account.toLowerCase();
  return [...list.filter((c) => !same(c)), next];
}

export const hederaChainId = (network: string) => (network === "mainnet" ? 295 : network === "previewnet" ? 297 : 296);
