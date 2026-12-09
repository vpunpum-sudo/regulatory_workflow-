import nodemailer from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Stable per outbox row, so a resend after a crash can be recognized as a duplicate. */
  messageId: string;
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

export interface SmtpOptions {
  host: string;
  port: number;
  from: string;
  /** Dev/Test only (Mailpit has no TLS). Production must use TLS and authentication. */
  insecure?: boolean;
}

/** SMTP delivery (Dev/Test: Mailpit on localhost:1025). */
export class SmtpMailer implements Mailer {
  private readonly transport;

  constructor(private readonly opts: SmtpOptions) {
    this.transport = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: false,
      ignoreTLS: opts.insecure ?? false,
      connectionTimeout: 10_000,
    });
  }

  async send(msg: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.opts.from, to: msg.to, subject: msg.subject, text: msg.text, messageId: msg.messageId });
  }
}
