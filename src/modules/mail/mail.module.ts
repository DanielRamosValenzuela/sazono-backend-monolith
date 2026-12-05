import { Module } from '@nestjs/common';
import { EmailWorkerService } from './application/email-worker.service';
import { MailConfigService } from './application/mail-config.service';
import { MailService } from './application/mail.service';
import { MAIL_TRANSPORT } from './application/ports/mail-transport.port';
import { HttpApiMailTransport } from './infrastructure/http-api-mail.transport';
import { MailScheduler } from './infrastructure/mail.scheduler';

@Module({
  providers: [
    MailConfigService,
    HttpApiMailTransport,
    { provide: MAIL_TRANSPORT, useExisting: HttpApiMailTransport },
    MailService,
    EmailWorkerService,
    MailScheduler,
  ],
  exports: [MailService, MailConfigService],
})
export class MailModule {}
