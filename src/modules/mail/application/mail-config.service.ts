import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformSettingsService } from '../../platform-settings/application/platform-settings.service';

const DEFAULT_BASE_URL = 'https://api.resend.com';
const MIN_LEASE_SECONDS = 120;
const LEASE_MARGIN_SECONDS = 30;

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

@Injectable()
export class MailConfigService {
  constructor(
    private readonly config: ConfigService,
    private readonly settings: PlatformSettingsService,
  ) {}

  get apiKey(): string {
    return this.config.get<string>('MAIL_API_KEY')?.trim() ?? '';
  }

  get from(): string {
    return this.settings.get('mail.from') ?? '';
  }

  get replyTo(): string | undefined {
    return this.settings.get('mail.replyTo') ?? undefined;
  }

  get baseUrl(): string {
    return trimTrailingSlashes(
      this.config.get<string>('MAIL_API_BASE_URL')?.trim() || DEFAULT_BASE_URL,
    );
  }

  get uiPublicUrl(): string {
    return trimTrailingSlashes(
      this.config.get<string>('UI_PUBLIC_URL')?.trim() ?? '',
    );
  }

  get leadNotifyEmails(): string[] {
    return this.settings.get('mail.leadNotifyEmails');
  }

  get timeoutMs(): number {
    return this.config.get<number>('MAIL_TIMEOUT_MS') ?? 10_000;
  }

  get enabled(): boolean {
    return Boolean(this.apiKey && this.from && this.uiPublicUrl);
  }

  get workerScheduled(): boolean {
    if (this.config.get<string>('NODE_ENV') === 'test') {
      return false;
    }

    return this.config.get<boolean>('MAIL_WORKER_ENABLED') ?? true;
  }

  get workerEnabled(): boolean {
    return this.enabled && this.workerScheduled;
  }

  get intervalMs(): number {
    return this.config.get<number>('MAIL_WORKER_INTERVAL_MS') ?? 10_000;
  }

  get batchSize(): number {
    return this.config.get<number>('MAIL_WORKER_BATCH_SIZE') ?? 10;
  }

  get maxAttempts(): number {
    return this.config.get<number>('MAIL_MAX_ATTEMPTS') ?? 6;
  }

  get retryBaseMs(): number {
    return (this.config.get<number>('MAIL_RETRY_BASE_SECONDS') ?? 30) * 1000;
  }

  get leaseSeconds(): number {
    return Math.max(
      MIN_LEASE_SECONDS,
      Math.ceil((this.batchSize * this.timeoutMs) / 1000) +
        LEASE_MARGIN_SECONDS,
    );
  }
}
