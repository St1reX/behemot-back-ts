import path from 'path';
import nodemailer from 'nodemailer';
import hbs from 'nodemailer-express-handlebars';
import { env, frontendUrl } from '../../config/env';

export type MailingTemplate = 'verify-account' | 'welcome' | 'marketplace-nightly-sync';

interface SendMailParams {
    to: string | string[];
    subject: string;
    template: MailingTemplate;
    previewText: string;
    text: string;
    context: Record<string, unknown>;
    from?: string;
    messageId?: string;
    attachments?: nodemailer.SendMailOptions['attachments'];
}

interface SendAccountVerificationMailParams {
    to: string;
    username: string;
    confirmationLink: string;
}

interface SendWelcomeMailParams {
    to: string;
    username: string;
}

const templatesPath = path.resolve(__dirname, 'templates');
const logoCid = 'behemot-logo@behemot';
const logoPath = path.join(templatesPath, 'assets', 'behemot-logo.jpeg');

const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: {
        user: env.SMTP_LOGIN,
        pass: env.SMTP_PASSWORD,
    },
}) as hbs.HbsTransporter;

transporter.use(
    'compile',
    hbs({
        viewEngine: {
            extname: '.hbs',
            layoutsDir: path.join(templatesPath, 'layouts'),
            partialsDir: path.join(templatesPath, 'partials'),
            defaultLayout: 'behemot',
        },
        viewPath: templatesPath,
        extName: '.hbs',
    }),
);

export class MailingService {
    static async sendMail({ from, context, previewText, attachments, ...mailData }: SendMailParams) {
        return transporter.sendMail({
            from: from ?? env.SMTP_LOGIN,
            ...mailData,
            context: { ...context, subject: mailData.subject, previewText, logoCid },
            attachments: [{ filename: 'behemot-logo.jpeg', path: logoPath, cid: logoCid, contentDisposition: 'inline' }, ...(attachments ?? [])],
        });
    }

    static async sendAccountVerificationMail({
        to,
        username,
        confirmationLink,
    }: SendAccountVerificationMailParams) {
        return this.sendMail({
            to,
            subject: 'Potwierdź rejestrację konta',
            template: 'verify-account',
            previewText: 'Potwierdź adres e-mail, aby aktywować konto Behemot.',
            text: `Cześć ${username}!\n\nAktywuj konto, aby zalogować się do Behemota.\n${confirmationLink}\n\nJeśli nie rejestrowałeś się w Behemocie, możesz zignorować tę wiadomość.`,
            context: {
                username,
                confirmationLink,
            },
        });
    }

    static async sendWelcomeMail({ to, username }: SendWelcomeMailParams) {
        return this.sendMail({
            to,
            subject: 'Witaj w Behemocie',
            template: 'welcome',
            previewText: 'Konto jest aktywne. Możesz się zalogować do Behemota.',
            text: `Cześć ${username}!\n\nTwój adres e-mail został potwierdzony. Konto jest aktywne.\nOtwórz Behemota: ${frontendUrl}`,
            context: {
                username,
                applicationLink: frontendUrl,
            },
        });
    }
}
