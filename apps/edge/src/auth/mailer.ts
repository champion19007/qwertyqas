// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Transactional email: sign-in links and operator alerts. MAIL_MODE picks the delivery:
// - "resend": send through Resend's HTTP API (needs RESEND_API_KEY and MAIL_FROM);
// - "gmail": send from the Gmail account an instance admin connected (auth/google.ts);
// - "console": log the message (local dev, preview without a domain);
// - "capture": keep it for tests;
// - anything else ("disabled"): refuse to send.

import { GMAIL_SEND_URL, rawEmail } from "./google";

export type TMail = { to: string; subject: string; text: string };

export type TMailer = (mail: TMail) => Promise<void>;

export type TMailConfig = {
  MAIL_MODE?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  /** Sender, for example "Qwertyqas <noreply@example.com>", on a domain verified in Resend. */
  MAIL_FROM?: string | undefined;
};

export class MailNotConfiguredError extends Error {
  constructor() {
    super("email delivery is not configured");
  }
}

export class MailDeliveryError extends Error {}

const RESEND_URL = "https://api.resend.com/emails";

/** The connected Gmail account and a fresh access token for it, or null when none is connected. */
export type TGmailAccess = () => Promise<{ email: string; accessToken: string } | null>;

export const createMailer = (
  config: TMailConfig,
  capture: (mail: TMail) => void,
  fetcher: typeof fetch = fetch,
  gmailAccess: TGmailAccess = async () => null
): TMailer => {
  switch (config.MAIL_MODE) {
    case "gmail":
      return async (mail) => {
        const access = await gmailAccess();
        if (!access) throw new MailNotConfiguredError();
        const response = await fetcher(GMAIL_SEND_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${access.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ raw: rawEmail(`Friday <${access.email}>`, mail.to, mail.subject, mail.text) }),
        });
        if (!response.ok) throw new MailDeliveryError(`gmail responded ${response.status}`);
      };
    case "resend": {
      const { RESEND_API_KEY: key, MAIL_FROM: from } = config;
      if (!key || !from) {
        return async () => {
          throw new MailNotConfiguredError();
        };
      }
      return async (mail) => {
        const response = await fetcher(RESEND_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text }),
        });
        // The response body may echo the address; keep only the status in errors and logs.
        if (!response.ok) throw new MailDeliveryError(`resend responded ${response.status}`);
      };
    }
    case "console":
      return async (mail) => {
        console.log(`[mail] to=${mail.to} subject=${JSON.stringify(mail.subject)}\n${mail.text}`);
      };
    case "capture":
      return async (mail) => capture(mail);
    default:
      return async () => {
        throw new MailNotConfiguredError();
      };
  }
};
