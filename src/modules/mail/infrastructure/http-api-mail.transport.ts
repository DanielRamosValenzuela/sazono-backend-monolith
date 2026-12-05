import { Injectable } from '@nestjs/common';
import { MailConfigService } from '../application/mail-config.service';
import {
  MailSendError,
  type MailTransport,
  type OutgoingEmail,
} from '../application/ports/mail-transport.port';

const HOUR_MS = 60 * 60 * 1000;
const SECOND_MS = 1000;

type ProviderErrorBody = { name?: unknown; message?: unknown };

function errorName(body: ProviderErrorBody | null): string {
  return typeof body?.name === 'string' ? body.name.slice(0, 60) : '';
}

function parseRetryAfterMs(header: string | null): number | null {
  const seconds = Number.parseInt(header ?? '', 10);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  return Math.min(seconds * SECOND_MS, HOUR_MS);
}

function failure(
  code: string,
  status: number,
  name: string,
  retryable: boolean,
  retryAfterMs: number | null = null,
): MailSendError {
  const detail = name ? `${status} ${name}` : `${status}`;

  return new MailSendError(
    code,
    `El proveedor de correo respondió ${detail}.`,
    retryable,
    retryAfterMs,
  );
}

export function mapProviderFailure(
  status: number,
  name: string,
  retryAfterHeader: string | null,
): MailSendError {
  if (status === 401) {
    return failure('MAIL_AUTH_FAILED', status, name, false);
  }

  if (status === 403) {
    return name === 'validation_error'
      ? failure('MAIL_DOMAIN_NOT_VERIFIED', status, name, false)
      : failure('MAIL_AUTH_FAILED', status, name, false);
  }

  if (status === 409) {
    return name === 'concurrent_idempotent_requests' ||
      name === 'resource_locked'
      ? failure('MAIL_PROVIDER_BUSY', status, name, true)
      : failure('MAIL_REJECTED', status, name, false);
  }

  if (status === 408) {
    return failure('MAIL_PROVIDER_TIMEOUT', status, name, true);
  }

  if (status === 429) {
    if (name === 'daily_quota_exceeded') {
      return failure('MAIL_QUOTA_DAILY', status, name, true, HOUR_MS);
    }

    if (name === 'monthly_quota_exceeded') {
      return failure('MAIL_QUOTA_MONTHLY', status, name, false);
    }

    return failure(
      'MAIL_RATE_LIMITED',
      status,
      name,
      true,
      parseRetryAfterMs(retryAfterHeader),
    );
  }

  if (status >= 500) {
    return failure('MAIL_PROVIDER_ERROR', status, name, true);
  }

  return failure('MAIL_REJECTED', status, name, false);
}

@Injectable()
export class HttpApiMailTransport implements MailTransport {
  constructor(private readonly config: MailConfigService) {}

  async send(
    email: OutgoingEmail,
    idempotencyKey: string,
  ): Promise<{ providerMessageId: string | null }> {
    const replyTo = email.replyTo ?? this.config.replyTo;
    let response: Response;

    try {
      response = await fetch(`${this.config.baseUrl}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          'User-Agent': 'sazono-backend',
        },
        body: JSON.stringify({
          from: this.config.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(replyTo ? { reply_to: replyTo } : {}),
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch {
      throw new MailSendError(
        'MAIL_NETWORK_ERROR',
        'No se pudo contactar al proveedor de correo.',
        true,
      );
    }

    const body = await this.readJson(response);

    if (response.ok) {
      const id = (body as { id?: unknown } | null)?.id;

      return { providerMessageId: typeof id === 'string' ? id : null };
    }

    throw mapProviderFailure(
      response.status,
      errorName(body as ProviderErrorBody | null),
      response.headers.get('retry-after'),
    );
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
}
