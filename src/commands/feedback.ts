import { stdin, stderr } from "node:process";
import { join } from "node:path";
import * as readline from "node:readline/promises";
import { defineCommand } from "citty";
import { resolveDataDir } from "../config";
import { ErrorCodes } from "../types";
import { error, getOutputFormat, success } from "../utils/output";
import { VERSION } from "../version";

export const FEEDBACK_PRODUCT = "telegram-sync-cli";
export const FEEDBACK_URL_ENV = "TELEGRAM_SYNC_CLI_FEEDBACK_URL";
const FEEDBACK_URL = "https://www.sergeybaus.com/api/feedback";
const CATEGORIES = ["friction", "bug", "feature", "thanks", "frustration"] as const;
const TIMEOUT_MS = 15_000;
const MAX_MESSAGE = 4000;
const MAX_CONTACT = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GRANT = "tg feedback agent on";
const REVOKE = "tg feedback agent off";

export const FEEDBACK_INVITATION =
  "Missing a feature, hit a bug or found a workaround (even one that worked)? Tell the maintainer: tg feedback send";

interface Consent {
  agentReports: boolean;
  allowedAt?: string;
}

function consentFile() {
  return join(resolveDataDir(), "feedback.json");
}

async function readConsent() {
  const file = Bun.file(consentFile());
  if (!(await file.exists())) return { agentReports: false } satisfies Consent;
  try {
    const value = (await file.json()) as Partial<Consent>;
    return value.agentReports === true
      ? { agentReports: true, allowedAt: value.allowedAt }
      : { agentReports: false };
  } catch {
    return { agentReports: false } satisfies Consent;
  }
}

async function writeConsent(consent: Consent) {
  const path = consentFile();
  try {
    await Bun.write(path, `${JSON.stringify(consent, null, 2)}\n`, { createPath: true });
  } catch {
    error(
      ErrorCodes.GENERAL_ERROR,
      `Could not write ${path}`,
      { path },
      "Make the data directory writable",
    );
  }
}

function consentStatus(consent: Consent) {
  return {
    product: FEEDBACK_PRODUCT,
    agentReports: consent.agentReports ? "allowed" : "drafts only",
    ...(consent.allowedAt && { allowedAt: consent.allowedAt }),
    file: consentFile(),
    allow: GRANT,
    revoke: REVOKE,
  };
}

/** The terminal a person answers the grant question in */
export interface ConsentStreams {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}

const QUESTION = `Allow AI agents to send ${FEEDBACK_PRODUCT}'s maintainer their own short reports about tg, without asking you each time?
They are told to describe only what tg did: no messages, chats, contacts, command arguments or logs. You can see this with tg feedback agent status and take it back with ${REVOKE}.
Type yes to allow: `;

/** Ask for a typed yes in a terminal; refuse when the run has none */
export async function grantAgentReports(
  streams: ConsentStreams = { input: stdin, output: stderr },
) {
  if (!streams.input.isTTY || !streams.output.isTTY) {
    error(
      ErrorCodes.INVALID_ARGS,
      `${GRANT} asks for a typed yes in a terminal, and this run has no terminal`,
      { interactive: false },
      `The user runs ${GRANT} in their own terminal. Until then agents send their reports as drafts for the user`,
    );
  }
  const rl = readline.createInterface(streams);
  const answer = await new Promise<string>((resolve) => {
    rl.once("line", resolve);
    rl.once("close", () => resolve(""));
    rl.once("SIGINT", () => rl.close());
    rl.setPrompt(QUESTION);
    rl.prompt();
  });
  rl.close();
  if (answer.trim().toLowerCase() !== "yes") {
    return consentStatus(await readConsent());
  }
  const consent = { agentReports: true, allowedAt: new Date().toISOString() };
  await writeConsent(consent);
  return consentStatus(consent);
}

function feedbackUrl() {
  return process.env[FEEDBACK_URL_ENV] || FEEDBACK_URL;
}

interface Submission {
  product: string;
  message: string;
  source: "human" | "agent";
  category?: string;
  version: string;
  contact?: string;
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function retryCommand(payload: Submission, key: string) {
  return [
    "tg feedback send",
    quote(payload.message),
    payload.category && `--category ${payload.category}`,
    payload.contact && `--contact ${quote(payload.contact)}`,
    payload.source === "agent" && "--agent",
    `--key ${key}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function unconfirmed(message: string, key: string, retry: string, details = {}): never {
  error(
    ErrorCodes.NETWORK_ERROR,
    message,
    { delivered: null, key, retry, ...details },
    `It may have been saved. Run ${retry}: the receiver keeps one report per key and answers with its receipt ID`,
    true,
  );
}

async function submit(payload: Submission, key: string) {
  const retry = retryCommand(payload, key);
  let response: Response;
  try {
    response = await fetch(feedbackUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    unconfirmed(
      `Feedback not confirmed: ${err instanceof Error ? err.message : String(err)}`,
      key,
      retry,
    );
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {}
  const id = (body as { id?: unknown } | undefined)?.id;
  if (response.ok && typeof id === "string" && id !== "") {
    return id;
  }
  const status = response.status;
  const answer = body !== undefined ? { response: body } : {};
  if (response.ok || status >= 500) {
    unconfirmed(
      `Feedback not confirmed: the receiver answered ${status}${response.ok ? " without a receipt ID" : ""}`,
      key,
      retry,
      { status, ...answer },
    );
  }
  const later = status === 408 || status === 429;
  error(
    later ? ErrorCodes.NETWORK_ERROR : ErrorCodes.FEEDBACK_REJECTED,
    `Feedback not accepted: the receiver answered ${status}`,
    { delivered: false, key, status, ...(later && { retry }), ...answer },
    later
      ? `Not saved. Run ${retry} a little later`
      : "Fix what the response names, then send again",
    later,
  );
}

const sendCommand = defineCommand({
  meta: {
    name: "send",
    description: `Send the maintainer a short report in your own words. No account, no Telegram login. Workarounds that worked are welcome too`,
  },
  args: {
    message: {
      type: "positional",
      description: `What happened, in your own words (up to ${MAX_MESSAGE} characters)`,
      required: true,
    },
    category: {
      type: "string",
      alias: "c",
      description: `Optional: ${CATEGORIES.join(", ")}`,
    },
    contact: {
      type: "string",
      description:
        "How the maintainer can reach you, only if you want a reply. Never added on its own",
    },
    agent: {
      type: "boolean",
      description: `An agent's own observation, not something the user asked to send. Needs ${GRANT} from the user; otherwise the report comes back as a draft`,
      default: false,
    },
    key: {
      type: "string",
      description:
        "Idempotency key (UUID) of an earlier attempt: retrying with it never makes a second report",
    },
  },
  async run({ args }) {
    const message = String(args.message).trim();
    if (!message) {
      error(
        ErrorCodes.INVALID_ARGS,
        "The message is empty",
        undefined,
        "Describe what happened in a sentence or two",
      );
    }
    if (message.length > MAX_MESSAGE) {
      error(
        ErrorCodes.INVALID_ARGS,
        `The message has ${message.length} characters; the limit is ${MAX_MESSAGE}`,
        { length: message.length, limit: MAX_MESSAGE },
        "Shorten it to what happened and what you expected",
      );
    }
    const category = args.category?.trim().toLowerCase();
    if (category !== undefined && !(CATEGORIES as readonly string[]).includes(category)) {
      error(
        ErrorCodes.INVALID_ARGS,
        `Unknown category: ${args.category}`,
        { categories: CATEGORIES },
        `Use one of ${CATEGORIES.join(", ")}, or leave --category out`,
      );
    }
    const contact = args.contact?.trim();
    if (args.contact !== undefined && !contact) {
      error(
        ErrorCodes.INVALID_ARGS,
        "--contact is empty",
        undefined,
        "Leave --contact out to stay anonymous",
      );
    }
    if (contact && contact.length > MAX_CONTACT) {
      error(
        ErrorCodes.INVALID_ARGS,
        `--contact has ${contact.length} characters; the limit is ${MAX_CONTACT}`,
        { length: contact.length, limit: MAX_CONTACT },
        "Give one short way to reach you",
      );
    }
    if (args.agent && contact) {
      error(
        ErrorCodes.INVALID_ARGS,
        "An agent's own report carries no contact",
        undefined,
        "Leave --contact out. Only the user adds a contact, to a report they send",
      );
    }
    if (args.agent && (category === "thanks" || category === "frustration")) {
      error(
        ErrorCodes.INVALID_ARGS,
        `--category ${category} is how a person felt, and --agent reports an agent's own observation`,
        undefined,
        "Use friction, bug or feature for your own observation. If the user said it, send it without --agent as their report",
      );
    }
    const key = args.key ?? crypto.randomUUID();
    if (!UUID.test(key)) {
      error(
        ErrorCodes.INVALID_ARGS,
        `--key must be a UUID: ${key}`,
        undefined,
        "Leave --key out for a new report",
      );
    }
    const source = args.agent ? "agent" : "human";
    if (source === "agent" && !(await readConsent()).agentReports) {
      error(
        ErrorCodes.FEEDBACK_NOT_ALLOWED,
        "Not sent: the user hasn't allowed agents to send their own reports",
        { delivered: false, draft: { message, ...(category && { category }) } },
        `Show the user this draft. If they want it sent, send it without --agent as their report. To let agents send their own reports, the user runs ${GRANT}`,
        false,
      );
    }
    const payload: Submission = {
      product: FEEDBACK_PRODUCT,
      message,
      source,
      ...(category && { category }),
      version: VERSION,
      ...(contact && { contact }),
    };
    const id = await submit(payload, key);
    const data = { accepted: true, id, key, source, ...(category && { category }) };
    if (getOutputFormat() === "pretty") {
      console.log(`Accepted. Receipt ID: ${id}`);
      return;
    }
    success(data);
  },
});

function printPretty(status: ReturnType<typeof consentStatus>) {
  console.log(
    [
      `Agents' own reports: ${status.agentReports}${status.allowedAt ? ` (since ${status.allowedAt})` : ""}`,
      `Allow:  ${status.allow} (the user confirms with a typed yes)`,
      `Revoke: ${status.revoke}`,
      `File:   ${status.file}`,
    ].join("\n"),
  );
}

const statusCommand = defineCommand({
  meta: {
    name: "status",
    description: "Show whether agents may send their own reports or only drafts",
  },
  async run() {
    const status = consentStatus(await readConsent());
    if (getOutputFormat() === "pretty") {
      printPretty(status);
      return;
    }
    success(status);
  },
});

const onCommand = defineCommand({
  meta: {
    name: "on",
    description:
      "Allow agents to send their own reports about tg. Asks the user to confirm with a typed yes in a terminal",
  },
  async run() {
    success(await grantAgentReports());
  },
});

const offCommand = defineCommand({
  meta: {
    name: "off",
    description: "Take the permission back: agents offer drafts again",
  },
  async run() {
    await writeConsent({ agentReports: false });
    success(consentStatus({ agentReports: false }));
  },
});

export const feedbackCommand = defineCommand({
  meta: {
    name: "feedback",
    description:
      "Tell the maintainer what happened: friction, a bug, a missing feature, a workaround, thanks",
  },
  subCommands: {
    send: sendCommand,
    agent: defineCommand({
      meta: {
        name: "agent",
        description: "Whether agents may send their own reports: status, on, off",
      },
      subCommands: { status: statusCommand, on: onCommand, off: offCommand },
    }),
  },
});
