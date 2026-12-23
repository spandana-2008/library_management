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
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = payload.users?.[0];
    if (!user?.localId || !user?.email || !user.emailVerified) {
      res.status(403).json({ error: 'A verified email account is required.' });
      return;
    }
    (req as Request & { caller?: VerifiedCaller }).caller = {
      uid: user.localId,
      email: user.email,
      emailVerified: Boolean(user.emailVerified),
    };
    next();
  } catch {
    res.status(502).json({ error: 'Authentication verification service temporarily unavailable.' });
  }
}

function getNotificationServiceStatus() {
  const emailConfigured = Boolean(process.env.RESEND_API_KEY && process.env.REMINDER_FROM_EMAIL);
  const smsConfigured = Boolean(
    process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER
  );
  const paymentWebhookConfigured = Boolean(process.env.PAYMENT_VERIFICATION_SECRET);
  return {
    emailConfigured,
    smsConfigured,
    paymentWebhookConfigured,
  };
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
  const normalizedTo = to.replace(/[^\d+]/g, '');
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

    if (!['email', 'sms', 'in_app'].includes(channel)) {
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
      if (!status.emailConfigured) {
        res.json({
          deliveryStatus: 'pending_config',
          detail: 'Email provider is not configured on the server (set RESEND_API_KEY and REMINDER_FROM_EMAIL). Saved as in-app reminder.',
        });
        return;
      }
      const result = await sendEmailViaResend(studentEmail, subject, message);
      if (!result.ok) {
        res.status(502).json({
          deliveryStatus: 'failed',
          detail: result.error || 'Failed to deliver email reminder.',
        });
        return;
      }
      res.json({
        deliveryStatus: 'sent',
        detail: `Email reminder sent to ${studentEmail}.`,
      });
      return;
    }

    if (channel === 'sms') {
      if (!isValidPhone(studentPhoneNumber)) {
        res.status(400).json({ error: 'Invalid student phone number.' });
        return;
      }
      if (!status.smsConfigured) {
        res.json({
          deliveryStatus: 'pending_config',
          detail: 'SMS provider is not configured on the server (set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER). Saved as in-app reminder.',
        });
        return;
      }
      const result = await sendSmsViaTwilio(studentPhoneNumber, `${subject}: ${message}`);
      if (!result.ok) {
        res.status(502).json({
          deliveryStatus: 'failed',
          detail: result.error || 'Failed to deliver SMS reminder.',
        });
        return;
      }
      res.json({
        deliveryStatus: 'sent',
        detail: `SMS reminder sent to ${studentPhoneNumber}.`,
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
