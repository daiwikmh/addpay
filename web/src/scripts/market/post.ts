import { BrowserProvider, Contract, hexlify, parseUnits, randomBytes } from "ethers";
import { registrationMessage, specHashOf, type MarketConfig } from "shared";
import { esc, link, query } from "../shared/dom";
import { post } from "./api";
import { nowSecs, short } from "./dom";
import { run } from "./feedback";
import { injected, marketConfig, switchChain, walletError } from "./wallet";

const GAS = { gasLimit: 1_500_000 };
const MAX_WINDOW_SECS = 604_800;
const TOKEN_ABI = ["function approve(address spender, uint256 amount) returns (bool)"];
const ESCROW_ABI = [
  "function post(uint256 reward, uint64 commitDeadline, uint64 reviewDeadline, bytes32 specHash) returns (uint256 id)",
  "event Posted(uint256 id, address requester, uint256 reward, uint64 commitDeadline, uint64 reviewDeadline, bytes32 specHash)",
];
const STEPS = ["connect", "network", "approve", "post", "sign", "register"] as const;

type Step = (typeof STEPS)[number];

const TONE = { active: "chip--accent", done: "chip--up", failed: "chip--down", idle: "" };

let current: Step | null = null;

const PENDING = "pending-post";

interface Pending {
  spec: { title: string; brief: string; rubric: string };
  taskId: number;
}

const loadPending = (): Pending | null => JSON.parse(localStorage.getItem(PENDING) ?? "null");

function mark(step: Step, state: keyof typeof TONE, text: string, txUrl?: string) {
  current = step;
  query(`[data-chip="${step}"]`).className = `chip ${TONE[state]}`;
  query(`[data-step="${step}"]`).innerHTML = `${esc(text)}${txUrl ? ` · ${link(txUrl, "tx")}` : ""}`;
}

function readForm(form: HTMLFormElement, config: MarketConfig) {
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value.trim();
  const spec = { title: value("title"), brief: value("brief"), rubric: value("rubric") };
  if (!spec.title || !spec.brief || !spec.rubric) throw new Error("Enter a title, brief and rubric");
  const reward = Number(value("reward"));
  if (!(reward >= 0.01 && reward <= 1_000_000)) throw new Error("Reward must be between 0.01 and 1000000 tUSDC");
  const secs = (name: string, label: string, min: number) => {
    const n = Number(value(name));
    if (!Number.isInteger(n) || n < min || n > MAX_WINDOW_SECS) throw new Error(`${label} must be a whole number from ${min} to ${MAX_WINDOW_SECS}`);
    return n;
  };
  return { spec, reward, commitSecs: secs("commitSecs", "Commit window", config.commitSecsMin), reviewSecs: secs("reviewSecs", "Review window", config.reviewSecsMin) };
}

async function register(config: MarketConfig, signer: Awaited<ReturnType<BrowserProvider["getSigner"]>>, { spec, taskId }: Pending) {
  mark("sign", "active", "Sign the registration in your wallet…");
  const issuedAt = Math.floor(nowSecs());
  const nonce = hexlify(randomBytes(16));
  const signature = await signer.signMessage(registrationMessage({ ...spec, taskId, chainId: config.chainId, issuedAt, nonce }));
  mark("sign", "done", "Signed");
  mark("register", "active", "Registering…");
  await post("/tasks/register", { ...spec, taskId, requester: await signer.getAddress(), chainId: config.chainId, issuedAt, nonce, signature });
  localStorage.removeItem(PENDING);
  mark("register", "done", `Task #${taskId} registered; agents can now work it`);
}

async function postWithWallet(form: HTMLFormElement) {
  const config = await marketConfig();
  const pending = loadPending();
  if (pending) {
    const eth = injected();
    await eth.request({ method: "eth_requestAccounts" });
    await switchChain(eth, config);
    await register(config, await new BrowserProvider(eth).getSigner(), pending);
    return;
  }
  const { spec, reward, commitSecs, reviewSecs } = readForm(form, config);
  const txUrl = (hash: string) => `${config.explorer}/transaction/${hash}`;
  STEPS.forEach((step) => mark(step, "idle", "Not started"));
  mark("connect", "active", "Waiting for wallet…");
  const eth = injected();
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  mark("connect", "done", `Connected ${short(account, 6, 4)}`);
  mark("network", "active", `Switching to chain ${config.chainId}…`);
  await switchChain(eth, config);
  mark("network", "done", `Hedera ${config.network} (chain ${config.chainId})`);
  const signer = await new BrowserProvider(eth).getSigner();
  const units = parseUnits(reward.toFixed(config.tokenDecimals), config.tokenDecimals);
  mark("approve", "active", "Confirm the approval in your wallet…");
  const approval = await new Contract(config.token, TOKEN_ABI, signer).approve(config.escrow, units, GAS);
  mark("approve", "active", "Waiting for confirmation…", txUrl(approval.hash));
  await approval.wait();
  mark("approve", "done", `Approved ${reward} tUSDC`, txUrl(approval.hash));
  mark("post", "active", "Confirm the post in your wallet…");
  const escrow = new Contract(config.escrow, ESCROW_ABI, signer);
  const now = Math.floor(nowSecs());
  const tx = await escrow.post(units, now + commitSecs, now + commitSecs + reviewSecs, specHashOf(spec), GAS);
  mark("post", "active", "Waiting for confirmation…", txUrl(tx.hash));
  const receipt = await tx.wait();
  let taskId: number | null = null;
  for (const log of receipt.logs) {
    const parsed = log.address.toLowerCase() === config.escrow.toLowerCase() ? escrow.interface.parseLog(log) : null;
    if (parsed?.name === "Posted") taskId = Number(parsed.args.id);
  }
  if (taskId === null) throw new Error("No Posted event in the receipt");
  mark("post", "done", `Task #${taskId} posted`, txUrl(tx.hash));
  localStorage.setItem(PENDING, JSON.stringify({ spec, taskId }));
  await register(config, signer, { spec, taskId });
  for (const name of ["title", "brief", "rubric"]) (form.elements.namedItem(name) as HTMLInputElement).value = "";
}

export function initPost(refresh: () => Promise<void>) {
  const form = query<HTMLFormElement>("[data-wallet-form]");
  const error = query("[data-wallet-error]");
  const button = query<HTMLButtonElement>("[data-wallet-post]");
  const label = () => {
    const pending = loadPending();
    button.textContent = pending ? `Finish registering task #${pending.taskId}` : "Post with wallet";
  };
  label();
  let posting = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (posting) return;
    posting = true;
    error.textContent = "";
    current = null;
    void run(
      button,
      async () => {
        await postWithWallet(form);
        await refresh();
      },
      "Posting…",
      (e) => {
        const message = walletError(e);
        error.textContent = message;
        if (current) mark(current, "failed", message);
      },
    ).finally(() => {
      posting = false;
      label();
    });
  });
}
