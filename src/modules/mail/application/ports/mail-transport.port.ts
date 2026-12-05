export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

export interface MailTransport {
  send(
    email: OutgoingEmail,
    idempotencyKey: string,
  ): Promise<{ providerMessageId: string | null }>;
}

export class MailSendError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'MailSendError';
  }
}

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');
