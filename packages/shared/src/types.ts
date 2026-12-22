/** Payout method bit flags, matching the registry contract's METHOD_* consts. */
export const METHOD = { bank: 1, mobile_money: 2, cash: 4 } as const;
export type MethodKey = keyof typeof METHOD;
export const METHOD_LABEL: Record<MethodKey, string> = {
  bank: "Bank transfer",
  mobile_money: "Mobile money",
  cash: "Cash meetup",
};

export function methodsFromFlags(flags: number): MethodKey[] {
  return (Object.keys(METHOD) as MethodKey[]).filter((k) => (flags & METHOD[k]) !== 0);
}
export function methodFromFlag(flag: number): MethodKey {
  const m = methodsFromFlags(flag)[0];
  if (!m) throw new Error(`Unknown method flag ${flag}`);
  return m;
}

export const TIER = ["Basic", "Verified"] as const;
export const KIND = ["cash_out", "cash_in"] as const;
export type TradeKind = (typeof KIND)[number];
export const STATUS = ["open", "accepted", "paid", "released", "refunded", "disputed", "resolved"] as const;
export type TradeStatus = (typeof STATUS)[number];
export const RULING = ["pending", "user_wins", "agent_wins"] as const;
export const DISPUTE_REASONS = [
  "I didn't receive any money",
  "I received less than agreed",
  "Agent stopped replying",
  "Something else",
  // Raised by the agent:
  "I paid, but the user won't confirm",
  "The user never handed over the cash",
] as const;
/** Which reasons each side can pick when opening a dispute. */
export const USER_REASONS = [0, 1, 2, 3];
export const AGENT_REASONS = [4, 5, 3];

/** On-chain agent record, with amounts as decimal strings. */
export interface AgentView {
  address: string;
  name: string;
  country: string;
  methods: MethodKey[];
  rateBps: number;
  tier: (typeof TIER)[number];
  online: boolean;
  bond: string;
  locked: string;
  unbonding: string;
  freeCapacity: string;
  maxTrade: string;
  tradesCompleted: number;
  tradesRefunded: number;
  disputesWon: number;
  disputesLost: number;
  volume: string;
  slashedTotal: string;
  registeredAt: number;
  /** Off-chain profile from the anchor server. */
  profile?: AgentProfile;
}

/** Where a cash-meetup agent can be found: a shop, kiosk or stall. Off-chain, set by the agent. */
export interface CashPoint {
  /** Street address or landmark, e.g. "Shop 12, Allen Avenue". */
  place: string;
  /** Area and city, e.g. "Ikeja, Lagos". */
  area: string;
  /** Opening hours as written by the agent, e.g. "Mon–Sat 9am–7pm". */
  hours: string;
  updatedAt: number;
}

export interface AgentProfile {
  initials: string;
  cashPoint?: CashPoint;
  city?: string;
  distanceKm?: number;
  avgPayMins?: number;
  reviews?: string[];
  bio?: string;
}

export interface TradeView {
  id: number;
  kind: TradeKind;
  status: TradeStatus;
  user: string;
  agent: string;
  funder: string;
  amount: string;
  method: MethodKey;
  rateBps: number;
  quoteHash: string;
  receiptHash?: string;
  openedAt: number;
  deadline: number;
  closedAt: number;
}

export interface DisputeView {
  tradeId: number;
  opener: string;
  user: string;
  agent: string;
  amount: string;
  reason: number;
  evidence: { party: string; hash: string; at: number }[];
  openedAt: number;
  evidenceUntil: number;
  ruling: (typeof RULING)[number];
  slashed: string;
  ruledAt: number;
}

/** Contract error codes -> plain-language messages. */
export const CONTRACT_ERRORS: Record<number, string> = {
  101: "This account is already registered as an agent.",
  102: "Not a registered agent.",
  103: "Amount must be positive.",
  104: "The agent's free bond doesn't cover this amount.",
  105: "Above this agent's tier limit.",
  106: "Caller is not allowed to do this.",
  107: "Unbonding period hasn't finished yet.",
  108: "Nothing to withdraw.",
  109: "Agent is offline.",
  110: "Lock accounting error.",
  111: "Rate is too high (max 20%).",
  201: "Trade not found.",
  202: "Amount must be positive.",
  203: "Payment window must be between 1 minute and 7 days.",
  204: "The trade isn't in the right state for that.",
  205: "The payment deadline hasn't passed yet.",
  206: "Caller is not allowed to do this.",
  207: "You can't trade with yourself.",
  208: "Escrow isn't configured yet.",
  301: "No dispute for this trade.",
  302: "A dispute is already open for this trade.",
  303: "Only the user or agent of a trade can do that.",
  304: "This dispute has already been ruled.",
  305: "The evidence window has closed.",
  306: "Too much evidence submitted.",
};

export function explainError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/Error\(Contract, #(\d+)\)/);
  if (m) return CONTRACT_ERRORS[Number(m[1])] ?? `Contract error ${m[1]}`;
  return msg.length > 300 ? msg.slice(0, 300) + "…" : msg;
}
