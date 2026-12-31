import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

/**
 * The person's Claude and ChatGPT accounts (docs/ACCOUNTS.md). Each account is a folder the vendor's
 * own tool signs in to; Pane keeps only its name, and never reads a login or token.
 */
export const ACCOUNT_VENDORS = ['claude', 'codex'] as const;
export type AccountVendor = typeof ACCOUNT_VENDORS[number];

/** `signInElsewhere` signs in from a browser on another computer: its code is typed into the tool (`codeGoesInTool`), or into the page. */
export const ACCOUNT_VENDOR_INFO = {
  claude: { label: 'Claude', tool: 'Claude Code', signIn: 'claude auth login', signInElsewhere: 'claude auth login', codeGoesInTool: true, company: 'Anthropic', site: 'claude.ai' },
  codex: { label: 'ChatGPT', tool: 'Codex', signIn: 'codex login', signInElsewhere: 'codex login --device-auth', codeGoesInTool: false, company: 'OpenAI', site: 'chatgpt.com' },
} as const satisfies Record<AccountVendor, { label: string; tool: string; signIn: string; signInElsewhere: string; codeGoesInTool: boolean; company: string; site: string }>;

/** `<vendor>/<slug>`: which account, and its folder under `<Pane's folder>/accounts`. */
export type AccountId = `${AccountVendor}/${string}`;

const ACCOUNT_ID = /^(claude|codex)\/([a-z0-9][a-z0-9-]{0,47})$/;

/** The slug becomes a folder name, and ids also arrive from other computers, so nothing else is an id. */
export function isAccountId(value: string): value is AccountId {
  return ACCOUNT_ID.test(value);
}

/** The vendor whose accounts an agent runs on; undefined for an agent without accounts. */
export function agentAccountVendor(agent: string | undefined): AccountVendor | undefined {
  return ACCOUNT_VENDORS.find(vendor => vendor === agent);
}

export function accountVendor(id: AccountId): AccountVendor {
  return id.startsWith('claude/') ? 'claude' : 'codex';
}

/** The login the vendor's tool had before Pane had accounts (~/.claude, ~/.codex). It never syncs. */
export function originalAccount(vendor: AccountVendor): AccountId {
  return `${vendor}/main`;
}

export function isOriginalAccount(id: AccountId): boolean {
  return id === originalAccount(accountVendor(id));
}

/** "Claude · work". */
export function accountTitle(vendor: AccountVendor, name: string): string {
  return `${ACCOUNT_VENDOR_INFO[vendor].label} · ${name}`;
}

/** An added account as it syncs: its name only. `removed` stays as a mark, so another computer can't bring it back. */
export interface AccountName {
  name: string;
  changedAt: number;
  removed?: true;
}

/** Added accounts by AccountId. */
export interface AccountNames {
  [id: string]: AccountName;
}

/** Which account a vendor's agents use: a Session's or a group's choices, or a computer's defaults. */
export type AccountChoices = Partial<Record<AccountVendor, AccountId>>;

/** The account that comes before the computer's default: what the Session picked itself, else its group's. */
export function chosenAccount(vendor: AccountVendor, session: AccountChoices | undefined, group: AccountChoices | undefined): AccountId | undefined {
  return session?.[vendor] ?? group?.[vendor];
}

/** The later change wins; equal times settle the same way whatever order hosts are read in. */
function isNewer(candidate: AccountName, current: AccountName | undefined): boolean {
  if (!current || candidate.changedAt !== current.changedAt) return candidate.changedAt > (current?.changedAt ?? -1);
  return JSON.stringify([candidate.removed === true, candidate.name]) > JSON.stringify([current.removed === true, current.name]);
}

/** `current` with each account of `incoming` that is newer. */
export function mergeAccountNames(current: AccountNames, incoming: AccountNames): AccountNames {
  const merged = { ...current };
  for (const [id, entry] of Object.entries(incoming)) if (isNewer(entry, merged[id])) merged[id] = entry;
  return merged;
}

export interface AccountNamesHost {
  read(): Promise<AccountNames>;
  apply(names: AccountNames): Promise<void>;
}

/** Gives every reachable host the newest names. A host too old for the commands is skipped. */
export async function syncAccountNames(hosts: readonly AccountNamesHost[]): Promise<void> {
  const reads = await Promise.all(hosts.map(host => host.read().then(names => ({ host, names }), () => null)));
  const reached = reads.filter(read => read !== null);
  const newest = reached.reduce<AccountNames>((merged, read) => mergeAccountNames(merged, read.names), {});
  const behind = reached.filter(read => Object.entries(newest).some(([id, entry]) => isNewer(entry, read.names[id])));
  await Promise.all(behind.map(read => read.host.apply(newest).catch(() => undefined)));
}

/** One account as this computer sees it. */
export interface AgentAccount {
  id: AccountId;
  vendor: AccountVendor;
  name: string;
  isDefault: boolean;
  /** Its folder on this computer, with the home folder as `~`. */
  folder: string;
  /** Removed on another computer while it is this computer's default. */
  removed?: true;
}

/** What is left of one of a plan's limits. */
export interface AccountLimit {
  leftPercent: number;
  /** When it resets, in the tool's own words. */
  resets?: string;
  /** The same as an ISO time, when Pane could read it. */
  resetsAt?: string;
}

/** What the vendor's own tool says about an account on this computer. */
export interface AgentAccountStatus {
  state: 'signed-in' | 'signed-out' | 'other-login' | 'unknown';
  /** With `other-login`: what the tool uses instead of the account, such as "an API key (ANTHROPIC_API_KEY)". With `unknown`: why. */
  detail?: string;
  plan?: string;
  /** Who it is signed in as, where the tool says. */
  login?: { email: string; organization?: string };
  /** The 5-hour and weekly limits; each absent when the tool doesn't report one Pane can read. An older Pane has no `fiveHour`. */
  fiveHour?: AccountLimit;
  week?: AccountLimit;
  /** When the tool was asked for the limits (ISO); absent without any. */
  limitsAt?: string;
}

/** A sign-in the dialog runs (services/accountSignIn.ts), as the dialog that asked sees it. Nobody else gets it. */
export interface AccountSignIn {
  run: string;
  state: 'starting' | 'waiting' | 'checking' | 'done' | 'same-login' | 'too-long' | 'failed' | 'unchecked' | 'not-installed';
  /** The vendor's page, as its tool printed it. */
  link?: string;
  /** The account was signed in here before. */
  earlier?: { email?: string };
  /** With `done` and `same-login`: what the tool says now. */
  status?: AgentAccountStatus;
  /** With `same-login`: the account that already uses this login. */
  sameAs?: AccountId;
  /** With `failed` and `unchecked` (the tool finished, but Pane couldn't ask it who is signed in): why, where Pane knows. */
  detail?: string;
  /** What the tool printed since the `from` that was asked for, and the next `from`. */
  output: string;
  next: number;
}

/** The size of the dialog's terminal. */
export const SIGN_IN_TERMINAL = { cols: 60, rows: 11 } as const;

/** `accounts:changed`: read the accounts again. Carries nothing. */
export const ACCOUNTS_CHANGED_EVENT = 'accounts:changed';

/**
 * What Settings > Accounts asks of one of the person's own computers, each as `accounts:own:<action>`
 * there. That computer refuses every caller it can't prove is its owner's own computer with full access.
 */
export const ACCOUNT_ACTIONS = ['add', 'rename', 'remove', 'set-default', 'left-behind', 'sign-in-start', 'sign-in-read', 'sign-in-type', 'sign-in-stop'] as const;
export type AccountAction = typeof ACCOUNT_ACTIONS[number];

/** The code of that refusal. */
export const ACCOUNTS_OWN_COMPUTER_CODE = 'ERR_ACCOUNTS_OWN_COMPUTER_REQUIRED';

/** An account's name as the person typed it, or why it can't be used. */
export function accountNameProblem(name: string, taken: readonly string[]): string | null {
  const typed = name.trim();
  if (!typed) return 'Type a name.';
  if (typed.length > 40) return 'Use 40 characters or fewer.';
  // oxlint-disable-next-line no-control-regex -- a control character would break the tab titles the name shows in.
  if (/[\u0000-\u001f\u007f]/.test(typed)) return 'Use letters, numbers, spaces and punctuation only.';
  if (taken.some(other => other.toLocaleLowerCase() === typed.toLocaleLowerCase())) return `You already have an account named ${typed}.`;
  return null;
}

export const accountIdSchema: BoundarySchema<AccountId> = {
  decode(cursor) {
    const id = boundary.string.decode(cursor);
    return isAccountId(id) ? id : cursor.fail('expected an account id');
  },
};

/** Choices each naming an account of their own vendor. */
export const accountChoicesSchema: BoundarySchema<AccountChoices> = boundary.object({
  claude: boundary.optional(boundary.refine(accountIdSchema, id => accountVendor(id) === 'claude', 'expected a Claude account')),
  codex: boundary.optional(boundary.refine(accountIdSchema, id => accountVendor(id) === 'codex', 'expected a ChatGPT account')),
});

/** `accounts:list` and `accounts:status` as another computer answers them. */
export const agentAccountsSchema: BoundarySchema<AgentAccount[]> = boundary.array(boundary.object({
  id: accountIdSchema,
  vendor: boundary.enumeration(...ACCOUNT_VENDORS),
  name: boundary.string,
  isDefault: boundary.boolean,
  folder: boundary.string,
  removed: boundary.optional(boundary.literal(true)),
}));

const accountLimitSchema: BoundarySchema<AccountLimit> = boundary.object({
  leftPercent: boundary.number,
  resets: boundary.optional(boundary.string),
  resetsAt: boundary.optional(boundary.string),
});

const accountLoginSchema = boundary.object({ email: boundary.string, organization: boundary.optional(boundary.string) });

export const agentAccountStatusSchema: BoundarySchema<AgentAccountStatus> = boundary.object({
  state: boundary.enumeration('signed-in', 'signed-out', 'other-login', 'unknown'),
  detail: boundary.optional(boundary.string),
  plan: boundary.optional(boundary.string),
  // Sent only to the person's own computers.
  login: boundary.optional(accountLoginSchema),
  fiveHour: boundary.optional(accountLimitSchema),
  week: boundary.optional(accountLimitSchema),
  limitsAt: boundary.optional(boundary.string),
});

/** `accounts:own:sign-in-start` and `accounts:own:sign-in-read` as another computer answers them. */
export const accountSignInSchema: BoundarySchema<AccountSignIn> = boundary.object({
  run: boundary.nonEmptyString,
  state: boundary.enumeration('starting', 'waiting', 'checking', 'done', 'same-login', 'too-long', 'failed', 'unchecked', 'not-installed'),
  link: boundary.optional(boundary.string),
  earlier: boundary.optional(boundary.object({ email: boundary.optional(boundary.string) })),
  status: boundary.optional(agentAccountStatusSchema),
  sameAs: boundary.optional(accountIdSchema),
  detail: boundary.optional(boundary.string),
  output: boundary.string,
  next: boundary.number,
});
