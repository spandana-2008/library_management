import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

interface FirebaseConfigFile {
  apiKey?: string;
  projectId?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseConfigFile {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      try {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as FirebaseConfigFile;
      } catch {
        return {};
      }
    }
  }
  return {};
}

const firebaseConfig = loadFirebaseConfig();

interface VerifiedCaller {
  uid: string;
  email: string;
  phoneNumber: string;
  emailVerified: boolean;
}

async function verifyBearerToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length > 4096 || !firebaseConfig.apiKey) {
    res.status(401).json({ error: 'Invalid authentication token.' });
    return;
  }
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!response.ok) {
      res.status(401).json({ error: 'Unable to verify authentication session.' });
      return;
    }
    const payload = (await response.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean; phoneNumber?: string }>;
    };
    const user = payload.users?.[0];
    const hasVerifiedEmail = Boolean(user?.email && user.emailVerified);
    const hasVerifiedPhone = Boolean(user?.phoneNumber && user.phoneNumber.length >= 7);
    if (!user?.localId || (!hasVerifiedEmail && !hasVerifiedPhone)) {
      res.status(403).json({ error: 'A verified email or phone number account is required.' });
      return;
    }
    (req as Request & { caller?: VerifiedCaller }).caller = {
      uid: user.localId,
      email: user.email || '',
      phoneNumber: user.phoneNumber || '',
      emailVerified: Boolean(user.emailVerified),
    };
    next();
  } catch {
    res.status(502).json({ error: 'Authentication verification service temporarily unavailable.' });
  }
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getNotificationServiceStatus() {
  const emailConfigured = Boolean(process.env.RESEND_API_KEY && process.env.REMINDER_FROM_EMAIL);
  const smsConfigured = Boolean(
    process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER
  );
  const whatsappConfigured = Boolean(
    process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM
  );
  const aiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const paymentWebhookConfigured = Boolean(process.env.PAYMENT_VERIFICATION_SECRET);
  return {
    emailConfigured,
    smsConfigured,
    whatsappConfigured,
    aiConfigured,
    paymentWebhookConfigured,
  };
}

function normalizePhoneForExternal(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

function buildWhatsAppUrl(rawPhone: string, text: string): string {
  const digits = normalizePhoneForExternal(rawPhone).replace(/\D/g, '');
  if (!digits) return '';
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

function buildSmsUrl(rawPhone: string, text: string): string {
  const e164 = normalizePhoneForExternal(rawPhone);
  if (!e164) return '';
  return `sms:${e164}?body=${encodeURIComponent(text)}`;
}

function buildMailtoUrl(email: string, subject: string, body: string): string {
  const trimmed = email.trim();
  if (!trimmed) return '';
  return `mailto:${encodeURIComponent(trimmed)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function isValidEmail(value: string): boolean {
  return value.length >= 3 && value.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidPhone(value: string): boolean {
  return value.length >= 7 && value.length <= 24 && /^[+0-9\s\-()]+$/.test(value);
}

async function sendEmailViaResend(to: string, subject: string, textBody: string): Promise<{ ok: boolean; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.REMINDER_FROM_EMAIL;
  if (!apiKey || !from) {
    return { ok: false, error: 'Email service credentials are not configured.' };
  }
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text: textBody,
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'Email provider error');
    return { ok: false, error: errText.slice(0, 200) };
  }
  return { ok: true };
}

async function sendSmsViaTwilio(to: string, body: string): Promise<{ ok: boolean; error?: string }> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!accountSid || !authToken || !from) {
    return { ok: false, error: 'SMS service credentials are not configured.' };
  }
  const normalizedTo = normalizePhoneForExternal(to);
  const params = new URLSearchParams({
    To: normalizedTo,
    From: from,
    Body: body,
  });
  const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const resp = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'SMS provider error');
    return { ok: false, error: errText.slice(0, 200) };
  }
  return { ok: true };
}

async function sendWhatsAppViaTwilio(to: string, body: string): Promise<{ ok: boolean; error?: string }> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const rawFrom = process.env.TWILIO_WHATSAPP_FROM?.trim();
  if (!accountSid || !authToken || !rawFrom) {
    return { ok: false, error: 'WhatsApp service credentials are not configured.' };
  }
  const from = rawFrom.startsWith('whatsapp:') ? rawFrom : `whatsapp:${rawFrom}`;
  const normalizedTo = `whatsapp:${normalizePhoneForExternal(to)}`;
  const params = new URLSearchParams({
    To: normalizedTo,
    From: from,
    Body: body,
  });
  const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const resp = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'WhatsApp provider error');
    return { ok: false, error: errText.slice(0, 200) };
  }
  return { ok: true };
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/config/notifications', (_req, res) => {
    res.json(getNotificationServiceStatus());
  });

  const clipText = (value: unknown, maxLen: number): string => {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  };

  app.get('/api/books/lookup-isbn/:code', verifyBearerToken, async (req, res) => {
    const rawCode = typeof req.params.code === 'string' ? req.params.code : '';
    const isbn = rawCode.replace(/[^0-9Xx]/g, '').toUpperCase();
    if (!/^[0-9]{9}[0-9X]$|^[0-9]{13}$/.test(isbn)) {
      res.status(400).json({ error: 'Barcode is not a valid 10- or 13-digit ISBN.' });
      return;
    }

    // 1. Try Open Library first
    try {
      const olUrl = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`;
      const olResp = await fetch(olUrl, { signal: AbortSignal.timeout(6000) });
      if (olResp.ok) {
        const olData = (await olResp.json()) as Record<
          string,
          {
            title?: string;
            subtitle?: string;
            authors?: Array<{ name?: string }>;
            publishers?: Array<{ name?: string }>;
            subjects?: Array<{ name?: string }>;
            notes?: string;
            excerpts?: Array<{ text?: string }>;
          }
        >;
        const entry = olData[`ISBN:${isbn}`];
        if (entry?.title) {
          const fullTitle = entry.subtitle ? `${entry.title}: ${entry.subtitle}` : entry.title;
          const authors = Array.isArray(entry.authors)
            ? entry.authors.map((a) => clipText(a?.name, 80)).filter(Boolean).join(', ')
            : '';
          const publisher = Array.isArray(entry.publishers) ? clipText(entry.publishers[0]?.name, 120) : '';
          const category = Array.isArray(entry.subjects) ? clipText(entry.subjects[0]?.name, 60) : '';
          const rawNotes = typeof entry.notes === 'string' ? entry.notes : entry.excerpts?.[0]?.text || '';

          res.json({
            found: true,
            source: 'open_library',
            book: {
              isbn,
              title: clipText(fullTitle, 180),
              author: clipText(authors, 120),
              publisher,
              category,
              description: clipText(rawNotes, 800),
            },
          });
          return;
        }
      }
    } catch {
      // Fall through to Google Books
    }

    // 2. Fallback to Google Books public API
    try {
      const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}&maxResults=1`;
      const gbResp = await fetch(gbUrl, { signal: AbortSignal.timeout(6000) });
      if (gbResp.ok) {
        const gbData = (await gbResp.json()) as {
          items?: Array<{
            volumeInfo?: {
              title?: string;
              subtitle?: string;
              authors?: string[];
              publisher?: string;
              categories?: string[];
              description?: string;
            };
          }>;
        };
        const info = gbData.items?.[0]?.volumeInfo;
        if (info?.title) {
          const fullTitle = info.subtitle ? `${info.title}: ${info.subtitle}` : info.title;
          const authors = Array.isArray(info.authors) ? info.authors.filter(Boolean).join(', ') : '';
          const category = Array.isArray(info.categories) ? clipText(info.categories[0], 60) : '';
          res.json({
            found: true,
            source: 'google_books',
            book: {
              isbn,
              title: clipText(fullTitle, 180),
              author: clipText(authors, 120),
              publisher: clipText(info.publisher, 120),
              category,
              description: clipText(info.description, 800),
            },
          });
          return;
        }
      }
    } catch {
      // Return not found cleanly
    }

    res.json({ found: false, source: 'none', book: null });
  });

  app.post('/api/reminders/draft-ai', verifyBearerToken, async (req, res) => {
    const body = req.body as {
      studentName?: unknown;
      bookTitle?: unknown;
      bookCode?: unknown;
      dueDate?: unknown;
      daysLeft?: unknown;
      reminderType?: unknown;
      channel?: unknown;
      libraryName?: unknown;
      estimatedFine?: unknown;
      currencyCode?: unknown;
    };

    const studentName = clipText(body.studentName, 100);
    const bookTitle = clipText(body.bookTitle, 180);
    const bookCode = clipText(body.bookCode, 60);
    const dueDate = clipText(body.dueDate, 40);
    const libraryName = clipText(body.libraryName, 100) || 'Smart Library';
    const currencyCode = clipText(body.currencyCode, 8) || 'INR';
    const channel = typeof body.channel === 'string' ? body.channel : 'whatsapp';
    const reminderType = typeof body.reminderType === 'string' ? body.reminderType : 'due_2_days';
    const daysLeft = typeof body.daysLeft === 'number' && Number.isFinite(body.daysLeft) ? Math.round(body.daysLeft) : 0;
    const estimatedFine =
      typeof body.estimatedFine === 'number' && Number.isFinite(body.estimatedFine) && body.estimatedFine > 0
        ? Math.round(body.estimatedFine * 100) / 100
        : 0;

    if (!studentName || !bookTitle || !dueDate) {
      res.status(400).json({ error: 'Student name, book title, and due date are required.' });
      return;
    }
    if (!['whatsapp', 'sms', 'email', 'in_app'].includes(channel)) {
      res.status(400).json({ error: 'Invalid reminder channel.' });
      return;
    }
    if (!['due_2_days', 'due_1_day', 'overdue'].includes(reminderType)) {
      res.status(400).json({ error: 'Invalid reminder stage.' });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({ error: 'AI drafting is not configured on the server (missing GEMINI_API_KEY).' });
      return;
    }

    const stageDescription =
      reminderType === 'due_2_days'
        ? 'friendly first reminder — book is due in 2 days'
        : reminderType === 'due_1_day'
        ? 'polite final reminder — book is due tomorrow (1 day left)'
        : `respectful overdue notice — book is ${Math.max(1, Math.abs(daysLeft))} day(s) past due`;

    const channelRules =
      channel === 'sms'
        ? 'Channel is SMS. Keep message crisp, plain text (no markdown, no emojis), under 260 characters, and include book title, due date, and library name.'
        : channel === 'whatsapp'
        ? 'Channel is WhatsApp. Keep message warm, concise, easy to scan (under 420 characters), natural line breaks allowed, at most 1 subtle emoji if fitting, and include book title, book code if provided, due date, and library name.'
        : channel === 'email'
        ? 'Channel is Email. Write a clear subject line and a polite, concise paragraph under 650 characters with book details and next steps.'
        : 'Channel is In-App alert. Keep message concise and clear under 320 characters.';

    const fineLine = estimatedFine > 0 ? `Current estimated late fine: ${estimatedFine} ${currencyCode}.` : 'No fine accrued yet.';

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction:
          'You are a helpful, courteous university librarian drafting due-date reminder messages for students. Output strictly valid JSON with "subject" (max 90 chars) and "message" keys. Never fabricate URLs, phone numbers, or payment links. Do not use placeholders like [Name].',
        input: [
          `Library: ${libraryName}`,
          `Student: ${studentName}`,
          `Book: "${bookTitle}"${bookCode ? ` (Code: ${bookCode})` : ''}`,
          `Due Date: ${dueDate}`,
          `Stage: ${stageDescription}`,
          fineLine,
          channelRules,
        ].join('\n'),
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              subject: { type: 'string' },
              message: { type: 'string' },
            },
            required: ['subject', 'message'],
          },
        },
      });

      const rawOutput = (interaction.output_text || '').trim();
      if (!rawOutput) {
        res.status(502).json({ error: 'AI returned an empty reminder draft.' });
        return;
      }

      let subject = '';
      let message = '';
      try {
        const parsed = JSON.parse(rawOutput) as { subject?: unknown; message?: unknown };
        subject = typeof parsed.subject === 'string' ? parsed.subject.trim() : '';
        message = typeof parsed.message === 'string' ? parsed.message.trim() : '';
      } catch {
        subject =
          reminderType === 'due_2_days'
            ? `Reminder: "${bookTitle}" due in 2 days`
            : reminderType === 'due_1_day'
            ? `Final Reminder: "${bookTitle}" due tomorrow`
            : `Overdue Notice: "${bookTitle}"`;
        message = rawOutput;
      }

      if (!message) {
        res.status(502).json({ error: 'Could not parse AI-generated reminder message.' });
        return;
      }

      res.json({
        subject: (subject || `Library Reminder: ${bookTitle}`).slice(0, 160),
        message: message.slice(0, 1000),
        aiGenerated: true,
      });
    } catch (err) {
      console.error('AI reminder draft failed:', err);
      res.status(502).json({ error: 'AI message drafting service is temporarily unavailable.' });
    }
  });

  app.post('/api/reminders/send', verifyBearerToken, async (req, res) => {
    const body = req.body as {
      channel?: unknown;
      studentEmail?: unknown;
      studentPhoneNumber?: unknown;
      subject?: unknown;
      message?: unknown;
    };

    const channel = typeof body.channel === 'string' ? body.channel : '';
    const studentEmail = typeof body.studentEmail === 'string' ? body.studentEmail.trim() : '';
    const studentPhoneNumber = typeof body.studentPhoneNumber === 'string' ? body.studentPhoneNumber.trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';

    if (!['email', 'sms', 'whatsapp', 'in_app'].includes(channel)) {
      res.status(400).json({ error: 'Invalid reminder channel.' });
      return;
    }
    if (!subject || subject.length > 160 || !message || message.length > 1000) {
      res.status(400).json({ error: 'Subject and message are required within allowed length limits.' });
      return;
    }

    if (channel === 'in_app') {
      res.json({
        deliveryStatus: 'in_app_delivered',
        detail: 'Reminder recorded in the student portal inbox.',
      });
      return;
    }

    const status = getNotificationServiceStatus();

    if (channel === 'email') {
      if (!isValidEmail(studentEmail)) {
        res.status(400).json({ error: 'Invalid student email address.' });
        return;
      }
      const mailtoUrl = buildMailtoUrl(studentEmail, subject, message);
      if (!status.emailConfigured) {
        res.json({
          deliveryStatus: 'pending_config',
          mailtoUrl,
          detail: 'Saved to the student portal inbox. Use Open Email to send it right away from your mail app.',
        });
        return;
      }
      const result = await sendEmailViaResend(studentEmail, subject, message);
      if (!result.ok) {
        res.status(502).json({
          deliveryStatus: 'failed',
          mailtoUrl,
          detail: result.error || 'Failed to deliver email reminder.',
        });
        return;
      }
      res.json({
        deliveryStatus: 'sent',
        mailtoUrl,
        detail: `Email reminder sent to ${studentEmail}.`,
      });
      return;
    }

    if (channel === 'sms') {
      if (!isValidPhone(studentPhoneNumber)) {
        res.status(400).json({ error: 'Invalid student phone number.' });
        return;
      }
      const smsText = `${subject}: ${message}`;
      const smsUrl = buildSmsUrl(studentPhoneNumber, smsText);
      if (!status.smsConfigured) {
        res.json({
          deliveryStatus: 'pending_config',
          smsUrl,
          detail: 'Saved to the student portal inbox. Use Open SMS to send it right away from your messaging app.',
        });
        return;
      }
      const result = await sendSmsViaTwilio(studentPhoneNumber, smsText);
      if (!result.ok) {
        res.status(502).json({
          deliveryStatus: 'failed',
          smsUrl,
          detail: result.error || 'Failed to deliver SMS reminder.',
        });
        return;
      }
      res.json({
        deliveryStatus: 'sent',
        smsUrl,
        detail: `SMS reminder sent to ${studentPhoneNumber}.`,
      });
      return;
    }

    if (channel === 'whatsapp') {
      if (!isValidPhone(studentPhoneNumber)) {
        res.status(400).json({ error: 'Invalid student phone number for WhatsApp.' });
        return;
      }
      const whatsappText = `${subject}\n\n${message}`;
      const whatsappUrl = buildWhatsAppUrl(studentPhoneNumber, whatsappText);
      if (!status.whatsappConfigured) {
        res.json({
          deliveryStatus: 'pending_config',
          whatsappUrl,
          detail: 'Saved to the student portal inbox. Use Open WhatsApp to send it right away.',
        });
        return;
      }
      const result = await sendWhatsAppViaTwilio(studentPhoneNumber, `*${subject}*\n\n${message}`);
      if (!result.ok) {
        res.status(502).json({
          deliveryStatus: 'failed',
          whatsappUrl,
          detail: result.error || 'Failed to deliver WhatsApp reminder.',
        });
        return;
      }
      res.json({
        deliveryStatus: 'sent',
        whatsappUrl,
        detail: `WhatsApp reminder sent to ${studentPhoneNumber}.`,
      });
    }
  });

  app.post('/api/payments/verify-reference', verifyBearerToken, (req, res) => {
    const body = req.body as {
      paymentId?: unknown;
      amount?: unknown;
      reference?: unknown;
      gatewaySignature?: unknown;
    };

    const paymentId = typeof body.paymentId === 'string' ? body.paymentId.trim() : '';
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    const amount = typeof body.amount === 'number' ? body.amount : NaN;
    const gatewaySignature = typeof body.gatewaySignature === 'string' ? body.gatewaySignature.trim() : '';

    if (!paymentId || !/^[A-Za-z0-9_-]{1,128}$/.test(paymentId)) {
      res.status(400).json({ error: 'Invalid payment ID.' });
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) {
      res.status(400).json({ error: 'Invalid payment amount.' });
      return;
    }
    if (reference.length < 6 || reference.length > 120 || !/^[A-Za-z0-9\-_/.:]+$/.test(reference)) {
      res.status(400).json({ error: 'Please provide a valid transaction / UTR reference (6-120 characters).' });
      return;
    }

    const secret = process.env.PAYMENT_VERIFICATION_SECRET;
    if (secret && gatewaySignature) {
      const expected = crypto
        .createHmac('sha256', secret)
        .update(`${paymentId}:${amount.toFixed(2)}:${reference}`)
        .digest('hex');
      const sigBuf = Buffer.from(gatewaySignature, 'utf8');
      const expBuf = Buffer.from(expected, 'utf8');
      if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
        res.json({
          verified: true,
          mode: 'gateway_signature',
          message: 'Payment signature verified by server.',
        });
        return;
      }
      res.status(400).json({
        verified: false,
        mode: 'gateway_signature_mismatch',
        message: 'Payment verification signature did not match.',
      });
      return;
    }

    // Without a configured payment gateway signature, never auto-complete payments.
    res.json({
      verified: false,
      mode: 'manual_admin_review_required',
      message: 'Reference format validated. A library administrator must confirm receipt against bank/UPI statements before marking this payment completed.',
    });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname);
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Smart Library Management System server listening on port ${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
