import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { computeEffectiveIssueStatus, formatDate, getDaysUntil } from './format';
import type {
  BookIssueRecord,
  DeliveryStatus,
  LibrarySettingsRecord,
  NotificationConfigStatus,
  NotificationRecord,
  ReminderChannel,
} from '../types';

export type DueReminderStage = 'due_2_days' | 'due_1_day' | 'overdue';

export interface ReminderCandidate {
  issue: BookIssueRecord;
  daysLeft: number;
  reminderType: DueReminderStage;
  estimatedFine: number;
}

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeDueReminderCandidates(
  issues: BookIssueRecord[],
  defaultDailyFine: number
): ReminderCandidate[] {
  return issues
    .filter((issue) => issue.status !== 'returned')
    .map((issue): ReminderCandidate | null => {
      const daysLeft = getDaysUntil(issue.dueDate);
      const eff = computeEffectiveIssueStatus(issue);
      let reminderType: DueReminderStage | null = null;
      if (daysLeft === 2) reminderType = 'due_2_days';
      else if (daysLeft === 1) reminderType = 'due_1_day';
      else if (daysLeft < 0 || eff === 'overdue') reminderType = 'overdue';
      if (!reminderType) return null;
      const estimatedFine =
        issue.fineAmount > 0
          ? issue.fineAmount
          : daysLeft < 0
          ? Math.abs(daysLeft) * (defaultDailyFine || 0)
          : 0;
      return { issue, daysLeft, reminderType, estimatedFine };
    })
    .filter((item): item is ReminderCandidate => item !== null)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export function hasReminderBeenSent(
  issueId: string,
  reminderType: DueReminderStage,
  notifications: NotificationRecord[]
): boolean {
  const todayKey = getLocalDateKey();
  return notifications.some((n) => {
    if (n.issueId !== issueId || n.reminderType !== reminderType) return false;
    if (reminderType === 'due_2_days' || reminderType === 'due_1_day') {
      return true;
    }
    // For overdue books, send at most once per calendar day
    if (!n.createdAt) return true;
    try {
      const dt = typeof n.createdAt.toDate === 'function' ? n.createdAt.toDate() : null;
      if (!dt) return true;
      return getLocalDateKey(dt) === todayKey;
    } catch {
      return true;
    }
  });
}

export function buildFallbackReminderDraft(
  item: ReminderCandidate,
  libraryName: string
): { subject: string; message: string } {
  const dueStr = formatDate(item.issue.dueDate);
  if (item.reminderType === 'due_2_days') {
    return {
      subject: `Reminder: "${item.issue.bookTitle}" due in 2 days`,
      message: `Hi ${item.issue.studentName}, friendly reminder from ${libraryName}: "${item.issue.bookTitle}" (${item.issue.bookCode}) is due on ${dueStr} (in 2 days). Please return or renew it on time to avoid late fines.`,
    };
  }
  if (item.reminderType === 'due_1_day') {
    return {
      subject: `Final Reminder: "${item.issue.bookTitle}" due tomorrow`,
      message: `Hi ${item.issue.studentName}, final reminder from ${libraryName}: "${item.issue.bookTitle}" (${item.issue.bookCode}) is due tomorrow (${dueStr}). Please return or renew it promptly.`,
    };
  }
  const lateDays = Math.max(1, Math.abs(item.daysLeft));
  return {
    subject: `Overdue Notice: "${item.issue.bookTitle}" past due date`,
    message: `Hi ${item.issue.studentName}, "${item.issue.bookTitle}" (${item.issue.bookCode}) from ${libraryName} was due on ${dueStr} and is now ${lateDays} day(s) overdue. Please return it as soon as possible to minimize late charges.`,
  };
}

export function pickBestAutoChannel(config: NotificationConfigStatus): ReminderChannel {
  if (config.whatsappConfigured) return 'whatsapp';
  if (config.smsConfigured) return 'sms';
  if (config.emailConfigured) return 'email';
  return 'in_app';
}

export async function requestAiReminderDraft(
  item: ReminderCandidate,
  targetChannel: ReminderChannel,
  settings: LibrarySettingsRecord
): Promise<{ subject: string; message: string; source: 'ai' | 'template'; error?: string }> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    const fallback = buildFallbackReminderDraft(item, settings.libraryName);
    return { ...fallback, source: 'template', error: 'Authentication expired. Showing standard draft.' };
  }
  try {
    const res = await fetch('/api/reminders/draft-ai', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        studentName: item.issue.studentName,
        bookTitle: item.issue.bookTitle,
        bookCode: item.issue.bookCode,
        dueDate: formatDate(item.issue.dueDate),
        daysLeft: item.daysLeft,
        reminderType: item.reminderType,
        channel: targetChannel,
        libraryName: settings.libraryName,
        estimatedFine: item.estimatedFine,
        currencyCode: settings.currencyCode,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      subject?: string;
      message?: string;
      error?: string;
    };
    if (res.ok && data.message) {
      return {
        subject: (data.subject || `Library Reminder: ${item.issue.bookTitle}`).trim(),
        message: data.message.trim(),
        source: 'ai',
      };
    }
    const fallback = buildFallbackReminderDraft(item, settings.libraryName);
    return {
      ...fallback,
      source: 'template',
      error: data.error || 'Could not generate AI draft; loaded standard template instead.',
    };
  } catch {
    const fallback = buildFallbackReminderDraft(item, settings.libraryName);
    return {
      ...fallback,
      source: 'template',
      error: 'Could not reach the AI drafting service; loaded standard template instead.',
    };
  }
}

export interface AutoReminderCycleResult {
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  channel: ReminderChannel;
}

export async function runAutoReminderCycle(params: {
  adminUid: string;
  issues: BookIssueRecord[];
  notifications: NotificationRecord[];
  settings: LibrarySettingsRecord;
  sessionSentKeys: Set<string>;
}): Promise<AutoReminderCycleResult> {
  const candidates = computeDueReminderCandidates(params.issues, params.settings.defaultDailyFine);
  if (candidates.length === 0) {
    return { sentCount: 0, skippedCount: 0, failedCount: 0, channel: 'in_app' };
  }

  let config: NotificationConfigStatus = {
    emailConfigured: false,
    smsConfigured: false,
    whatsappConfigured: false,
    aiConfigured: false,
    paymentWebhookConfigured: false,
  };
  try {
    const cfgRes = await fetch('/api/config/notifications');
    if (cfgRes.ok) {
      config = (await cfgRes.json()) as NotificationConfigStatus;
    }
  } catch {
    // Default safely to in_app
  }

  const bestChannel = pickBestAutoChannel(config);
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    return { sentCount: 0, skippedCount: candidates.length, failedCount: 0, channel: bestChannel };
  }

  const todayKey = getLocalDateKey();
  let sentCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const item of candidates) {
    const sessionKey = `${item.issue.id}:${item.reminderType}:${todayKey}`;
    if (
      params.sessionSentKeys.has(sessionKey) ||
      hasReminderBeenSent(item.issue.id, item.reminderType, params.notifications)
    ) {
      skippedCount += 1;
      continue;
    }

    const phone = (item.issue.studentPhoneNumber || '').trim();
    const email = (item.issue.studentEmail || '').trim();
    if (phone.length < 7 || email.length < 3) {
      skippedCount += 1;
      continue;
    }

    // Reserve key before network call so concurrent triggers won't duplicate
    params.sessionSentKeys.add(sessionKey);

    try {
      const targetChannel: ReminderChannel =
        (bestChannel === 'whatsapp' || bestChannel === 'sms') && phone.length < 7
          ? 'in_app'
          : bestChannel;

      const draft = await requestAiReminderDraft(item, targetChannel, params.settings);

      let deliveryStatus: DeliveryStatus = 'in_app_delivered';
      if (targetChannel !== 'in_app') {
        const sendRes = await fetch('/api/reminders/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            channel: targetChannel,
            studentEmail: email,
            studentPhoneNumber: phone,
            subject: draft.subject.slice(0, 160),
            message: draft.message.slice(0, 1000),
          }),
        });
        const sendData = (await sendRes.json().catch(() => ({}))) as {
          deliveryStatus?: DeliveryStatus;
        };
        deliveryStatus = sendData.deliveryStatus || (sendRes.ok ? 'sent' : 'failed');
      }

      const notifRef = doc(collection(db, 'notifications'));
      await setDoc(notifRef, {
        studentId: item.issue.studentId,
        studentName: item.issue.studentName,
        studentEmail: email,
        studentPhoneNumber: phone,
        issueId: item.issue.id,
        bookTitle: item.issue.bookTitle,
        reminderType: item.reminderType,
        channel: targetChannel,
        subject: draft.subject.slice(0, 160),
        message: draft.message.slice(0, 1000),
        deliveryStatus,
        isRead: false,
        sentBy: params.adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      sentCount += 1;
    } catch {
      params.sessionSentKeys.delete(sessionKey);
      failedCount += 1;
    }
  }

  return { sentCount, skippedCount, failedCount, channel: bestChannel };
}
