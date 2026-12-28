import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  buildFallbackReminderDraft,
  computeDueReminderCandidates,
  hasReminderBeenSent,
  requestAiReminderDraft,
  type ReminderCandidate,
} from '../../lib/autoReminders';
import {
  formatCurrency,
  formatDate,
  formatDateTime,
} from '../../lib/format';
import type {
  BookIssueRecord,
  DeliveryStatus,
  LibrarySettingsRecord,
  NotificationConfigStatus,
  NotificationRecord,
  PaymentRecord,
  ReminderChannel,
  ReminderType,
} from '../../types';
import { StatusLabel } from '../StatusLabel';

interface AdminRemindersSectionProps {
  adminUid: string;
  issues: BookIssueRecord[];
  payments: PaymentRecord[];
  notifications: NotificationRecord[];
  settings: LibrarySettingsRecord;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error' | 'info', text: string) => void;
}

function normalizePhoneDigitsForLink(raw: string): { e164: string; digits: string } {
  const trimmed = raw.trim();
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (!digitsOnly) return { e164: '', digits: '' };
  if (trimmed.startsWith('+')) {
    return { e164: `+${digitsOnly}`, digits: digitsOnly };
  }
  if (digitsOnly.length === 10) {
    return { e164: `+91${digitsOnly}`, digits: `91${digitsOnly}` };
  }
  return { e164: `+${digitsOnly}`, digits: digitsOnly };
}

function buildDirectLink(
  channel: ReminderChannel,
  phone: string,
  subject: string,
  message: string,
  email?: string
): string | null {
  if (channel === 'email') {
    const trimmedEmail = (email || '').trim();
    if (!trimmedEmail) return null;
    return `mailto:${encodeURIComponent(trimmedEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
  }
  if (channel !== 'whatsapp' && channel !== 'sms') return null;
  const { e164, digits } = normalizePhoneDigitsForLink(phone);
  if (!digits) return null;
  if (channel === 'whatsapp') {
    const text = `${subject}\n\n${message}`.trim();
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }
  const text = `${subject}: ${message}`.trim();
  return `sms:${e164}?body=${encodeURIComponent(text)}`;
}

function formatChannelName(channel: ReminderChannel): string {
  switch (channel) {
    case 'whatsapp':
      return 'WhatsApp';
    case 'sms':
      return 'SMS';
    case 'email':
      return 'Email';
    default:
      return 'In-App';
  }
}

export function AdminRemindersSection({
  adminUid,
  issues,
  payments,
  notifications,
  settings,
  onRefresh,
  onNotify,
}: AdminRemindersSectionProps) {
  const [config, setConfig] = useState<NotificationConfigStatus>({
    emailConfigured: false,
    smsConfigured: false,
    whatsappConfigured: false,
    aiConfigured: false,
    paymentWebhookConfigured: false,
  });
  const [channel, setChannel] = useState<ReminderChannel>('whatsapp');
  const [sendingBatch, setSendingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState('');
  const [launchLinks, setLaunchLinks] = useState<Record<string, { url: string; channel: ReminderChannel }>>({});

  // AI Composer modal state
  const [composerItem, setComposerItem] = useState<ReminderCandidate | null>(null);
  const [composerChannel, setComposerChannel] = useState<ReminderChannel>('whatsapp');
  const [composerSubject, setComposerSubject] = useState('');
  const [composerMessage, setComposerMessage] = useState('');
  const [draftingAi, setDraftingAi] = useState(false);
  const [draftSource, setDraftSource] = useState<'ai' | 'template' | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [sendingComposer, setSendingComposer] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/config/notifications')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: NotificationConfigStatus | null) => {
        if (active && data) setConfig(data);
      })
      .catch(() => {
        // Leave defaults
      });
    return () => {
      active = false;
    };
  }, []);

  const reminderCandidates = useMemo<ReminderCandidate[]>(
    () => computeDueReminderCandidates(issues, settings.defaultDailyFine),
    [issues, settings.defaultDailyFine]
  );

  const studentsWithPendingPayments = useMemo(() => {
    const map = new Map<
      string,
      { studentId: string; studentName: string; studentEmail: string; totalAmount: number; count: number; bookTitles: string[] }
    >();
    payments
      .filter((p) => p.status !== 'completed')
      .forEach((p) => {
        const prev = map.get(p.studentId);
        if (prev) {
          prev.totalAmount += p.amount;
          prev.count += 1;
          if (!prev.bookTitles.includes(p.bookTitle)) prev.bookTitles.push(p.bookTitle);
        } else {
          map.set(p.studentId, {
            studentId: p.studentId,
            studentName: p.studentName,
            studentEmail: p.studentEmail,
            totalAmount: p.amount,
            count: 1,
            bookTitles: [p.bookTitle],
          });
        }
      });
    return Array.from(map.values());
  }, [payments]);

  const requestAiDraft = useCallback(
    (item: ReminderCandidate, targetChannel: ReminderChannel) =>
      requestAiReminderDraft(item, targetChannel, settings),
    [settings]
  );

  const openComposer = async (item: ReminderCandidate, initialChannel: ReminderChannel = channel) => {
    setComposerItem(item);
    setComposerChannel(initialChannel);
    const fallback = buildFallbackReminderDraft(item, settings.libraryName);
    setComposerSubject(fallback.subject);
    setComposerMessage(fallback.message);
    setDraftSource(null);
    setDraftNotice(null);
    setDraftingAi(true);
    const draft = await requestAiDraft(item, initialChannel);
    setComposerSubject(draft.subject);
    setComposerMessage(draft.message);
    setDraftSource(draft.source);
    if (draft.error) setDraftNotice(draft.error);
    setDraftingAi(false);
  };

  const handleRegenerateDraft = async (targetChannel: ReminderChannel = composerChannel) => {
    if (!composerItem) return;
    setDraftingAi(true);
    setDraftNotice(null);
    const draft = await requestAiDraft(composerItem, targetChannel);
    setComposerSubject(draft.subject);
    setComposerMessage(draft.message);
    setDraftSource(draft.source);
    if (draft.error) setDraftNotice(draft.error);
    setDraftingAi(false);
  };

  const dispatchReminder = async (params: {
    targetChannel: ReminderChannel;
    studentId: string;
    studentName: string;
    studentEmail: string;
    studentPhoneNumber: string;
    issueId: string;
    bookTitle: string;
    reminderType: ReminderType;
    subject: string;
    message: string;
  }): Promise<{
    notificationId: string;
    deliveryStatus: DeliveryStatus;
    detail?: string;
    externalUrl?: string;
  }> => {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) throw new Error('Authentication session expired. Please sign in again.');

    const res = await fetch('/api/reminders/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        channel: params.targetChannel,
        studentEmail: params.studentEmail,
        studentPhoneNumber: params.studentPhoneNumber,
        subject: params.subject,
        message: params.message,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      deliveryStatus?: DeliveryStatus;
      detail?: string;
      error?: string;
      whatsappUrl?: string;
      smsUrl?: string;
      mailtoUrl?: string;
    };

    const deliveryStatus: DeliveryStatus =
      data.deliveryStatus || (res.ok ? 'in_app_delivered' : 'failed');

    const notifRef = doc(collection(db, 'notifications'));
    await setDoc(notifRef, {
      studentId: params.studentId,
      studentName: params.studentName,
      studentEmail: params.studentEmail,
      studentPhoneNumber: params.studentPhoneNumber,
      issueId: params.issueId,
      bookTitle: params.bookTitle,
      reminderType: params.reminderType,
      channel: params.targetChannel,
      subject: params.subject.slice(0, 160),
      message: params.message.slice(0, 1000),
      deliveryStatus,
      isRead: false,
      sentBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const externalUrl =
      params.targetChannel === 'whatsapp'
        ? data.whatsappUrl || buildDirectLink('whatsapp', params.studentPhoneNumber, params.subject, params.message) || undefined
        : params.targetChannel === 'sms'
        ? data.smsUrl || buildDirectLink('sms', params.studentPhoneNumber, params.subject, params.message) || undefined
        : params.targetChannel === 'email'
        ? data.mailtoUrl || buildDirectLink('email', params.studentPhoneNumber, params.subject, params.message, params.studentEmail) || undefined
        : undefined;

    if (externalUrl) {
      setLaunchLinks((prev) => ({
        ...prev,
        [notifRef.id]: { url: externalUrl, channel: params.targetChannel },
      }));
    }

    return {
      notificationId: notifRef.id,
      deliveryStatus,
      detail: data.detail || data.error,
      externalUrl,
    };
  };

  const handleSendFromComposer = async () => {
    if (!composerItem) return;
    const trimmedSubject = composerSubject.trim();
    const trimmedMessage = composerMessage.trim();
    if (!trimmedSubject || !trimmedMessage) {
      onNotify('error', 'Please enter both a subject and a message before sending.');
      return;
    }

    setSendingComposer(true);
    try {
      const result = await dispatchReminder({
        targetChannel: composerChannel,
        studentId: composerItem.issue.studentId,
        studentName: composerItem.issue.studentName,
        studentEmail: composerItem.issue.studentEmail,
        studentPhoneNumber: composerItem.issue.studentPhoneNumber,
        issueId: composerItem.issue.id,
        bookTitle: composerItem.issue.bookTitle,
        reminderType: composerItem.reminderType,
        subject: trimmedSubject,
        message: trimmedMessage,
      });

      await onRefresh();
      const chName = formatChannelName(composerChannel);
      if (result.deliveryStatus === 'sent') {
        onNotify('success', `Reminder sent via ${chName} to ${composerItem.issue.studentName}.`);
      } else if (result.deliveryStatus === 'pending_config') {
        onNotify(
          'info',
          `Saved to student inbox. Click "Open ${chName}" in the dispatch log to send the drafted message right away.`
        );
      } else if (result.deliveryStatus === 'in_app_delivered') {
        onNotify('success', `In-app reminder delivered to ${composerItem.issue.studentName}.`);
      } else {
        onNotify('error', result.detail || 'External provider reported a delivery failure; alert saved to inbox.');
      }
      setComposerItem(null);
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.CREATE, 'notifications');
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not send reminder.'));
      }
    } finally {
      setSendingComposer(false);
    }
  };

  const handleSendAllScheduled = async () => {
    if (reminderCandidates.length === 0) {
      onNotify('info', 'No books are currently 2 days away, 1 day away, or overdue.');
      return;
    }
    setSendingBatch(true);
    setBatchProgress(`Drafting 1/${reminderCandidates.length}...`);
    try {
      let deliveredCount = 0;
      let awaitingCount = 0;
      let failedCount = 0;

      for (let i = 0; i < reminderCandidates.length; i += 1) {
        const item = reminderCandidates[i];
        setBatchProgress(`Drafting & sending ${i + 1}/${reminderCandidates.length}...`);
        const draft = await requestAiDraft(item, channel);
        const result = await dispatchReminder({
          targetChannel: channel,
          studentId: item.issue.studentId,
          studentName: item.issue.studentName,
          studentEmail: item.issue.studentEmail,
          studentPhoneNumber: item.issue.studentPhoneNumber,
          issueId: item.issue.id,
          bookTitle: item.issue.bookTitle,
          reminderType: item.reminderType,
          subject: draft.subject,
          message: draft.message,
        });
        if (result.deliveryStatus === 'sent' || result.deliveryStatus === 'in_app_delivered') {
          deliveredCount += 1;
        } else if (result.deliveryStatus === 'pending_config') {
          awaitingCount += 1;
        } else {
          failedCount += 1;
        }
      }

      await onRefresh();
      const chName = formatChannelName(channel);
      if (awaitingCount > 0) {
        onNotify(
          'info',
          `Processed ${reminderCandidates.length} ${chName} reminder(s): ${deliveredCount} delivered, ${awaitingCount} ready with direct launch links (awaiting server provider credentials)${failedCount > 0 ? `, ${failedCount} failed` : ''}.`
        );
      } else if (failedCount > 0) {
        onNotify(
          'error',
          `Sent ${deliveredCount} reminder(s), but ${failedCount} failed external delivery. Check the dispatch log.`
        );
      } else {
        onNotify('success', `Successfully drafted and sent ${deliveredCount} ${chName} reminder(s).`);
      }
    } catch (error) {
      onNotify('error', formatReadableError(error, 'Batch reminder dispatch encountered an error.'));
    } finally {
      setSendingBatch(false);
      setBatchProgress('');
    }
  };

  const deliveryLabel = (status: NotificationRecord['deliveryStatus']) => {
    switch (status) {
      case 'sent':
        return { tone: 'green' as const, label: 'Sent' };
      case 'in_app_delivered':
        return { tone: 'blue' as const, label: 'In-app' };
      case 'pending_config':
        return { tone: 'amber' as const, label: 'Awaiting Provider' };
      default:
        return { tone: 'red' as const, label: 'Failed' };
    }
  };

  const composerDirectUrl = composerItem
    ? buildDirectLink(
        composerChannel,
        composerItem.issue.studentPhoneNumber,
        composerSubject,
        composerMessage,
        composerItem.issue.studentEmail
      )
    : null;

  const isSelectedProviderConfigured =
    channel === 'whatsapp'
      ? config.whatsappConfigured
      : channel === 'sms'
      ? config.smsConfigured
      : channel === 'email'
      ? config.emailConfigured
      : true;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Reminders &amp; Messaging</h1>
          <p className="text-sm text-slate-500 mt-1">
            Auto-draft personalized due-date messages for WhatsApp, SMS, or email 2 days and 1 day before due dates and for overdue books.
          </p>
        </div>
        <button
          type="button"
          disabled={sendingBatch || reminderCandidates.length === 0}
          onClick={() => void handleSendAllScheduled()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F2557] hover:bg-[#193575] disabled:opacity-60 rounded-xl shadow-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {sendingBatch ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {sendingBatch
            ? batchProgress || 'Sending...'
            : `Auto-Draft & Send All (${reminderCandidates.length})`}
        </button>
      </div>

      {/* Service Configuration + Channel Switch */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <div className="flex items-center gap-2 text-slate-700">
              <MessageCircle className="w-4 h-4 text-emerald-600" />
              <span>WhatsApp:</span>
              <StatusLabel
                tone={config.whatsappConfigured ? 'green' : 'amber'}
                label={config.whatsappConfigured ? 'Connected' : 'Direct Link Mode'}
              />
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <MessageSquare className="w-4 h-4 text-slate-500" />
              <span>SMS:</span>
              <StatusLabel
                tone={config.smsConfigured ? 'green' : 'amber'}
                label={config.smsConfigured ? 'Connected' : 'Direct Link Mode'}
              />
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <Mail className="w-4 h-4 text-slate-500" />
              <span>Email:</span>
              <StatusLabel
                tone={config.emailConfigured ? 'green' : 'amber'}
                label={config.emailConfigured ? 'Connected' : 'Direct Link Mode'}
              />
            </div>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl self-start lg:self-auto">
            {([
              { key: 'whatsapp', label: 'WhatsApp' },
              { key: 'sms', label: 'SMS' },
              { key: 'email', label: 'Email' },
              { key: 'in_app', label: 'In-App' },
            ] as const).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setChannel(opt.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  channel === opt.key ? 'bg-white text-[#0F2557] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {!isSelectedProviderConfigured && channel !== 'in_app' && (
          <p className="text-xs text-amber-800 bg-amber-50/70 border border-amber-200/80 rounded-xl px-3.5 py-2.5">
            Direct Link Mode is active for {formatChannelName(channel)}: every reminder saves straight to the student portal inbox and gives you a one-click{' '}
            <strong>Open {formatChannelName(channel)}</strong> button pre-filled with the AI-drafted message.
          </p>
        )}
      </div>

      {/* Scheduled Queue: 2-day, 1-day, Overdue */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Scheduled Reminder Queue
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatic reminders send when the Admin Portal opens (2 days before, 1 day before, and daily while overdue).
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
            <BellRing className="w-3.5 h-3.5" />
            {reminderCandidates.length} due
          </span>
        </div>
        {reminderCandidates.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No students currently have books due in 2 days, due tomorrow, or overdue.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/80 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-6">Student</th>
                  <th className="py-3 px-4">Book &amp; Due Date</th>
                  <th className="py-3 px-4">Reminder Stage</th>
                  <th className="py-3 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 text-sm">
                {reminderCandidates.map((item) => (
                  <tr key={item.issue.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-6">
                      <p className="font-medium text-slate-900">{item.issue.studentName}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        <span className="font-mono">{item.issue.studentPhoneNumber || 'No phone'}</span> · {item.issue.studentEmail}
                      </p>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900">{item.issue.bookTitle}</p>
                      <p className="text-xs tabular-nums text-slate-500 mt-0.5">
                        Due {formatDate(item.issue.dueDate)}
                        {item.estimatedFine > 0 ? ` · Est. fine ${formatCurrency(item.estimatedFine, settings.currencyCode)}` : ''}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="space-y-1">
                        <StatusLabel
                          tone={item.reminderType === 'overdue' ? 'red' : 'amber'}
                          label={
                            item.reminderType === 'due_2_days'
                              ? '1st Reminder (2d left)'
                              : item.reminderType === 'due_1_day'
                              ? '2nd Reminder (1d left)'
                              : `Overdue (${Math.abs(item.daysLeft)}d late)`
                          }
                        />
                        {hasReminderBeenSent(item.issue.id, item.reminderType, notifications) && (
                          <p className="text-[11px] font-medium text-emerald-700">Auto-notified</p>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openComposer(item, channel)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F2557] hover:bg-[#193575] rounded-lg transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        AI Send
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Students with pending payments */}
        <section className="lg:col-span-5 bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200/80">
            <h2 className="text-base font-semibold text-slate-900">Students with Pending Payments</h2>
          </div>
          {studentsWithPendingPayments.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-500">
              All student dues are currently settled.
            </div>
          ) : (
            <ul className="divide-y divide-slate-200/70">
              {studentsWithPendingPayments.map((s) => (
                <li key={s.studentId} className="px-6 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{s.studentName}</p>
                    <p className="text-xs text-slate-500 truncate mt-0.5">{s.bookTitles.join(', ')}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold font-mono tabular-nums text-amber-800">
                      {formatCurrency(s.totalAmount, settings.currencyCode)}
                    </p>
                    <p className="text-xs text-slate-500">{s.count} item(s)</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Sent Notifications Log */}
        <section className="lg:col-span-7 bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200/80">
            <h2 className="text-base font-semibold text-slate-900">Recent Dispatch Log</h2>
          </div>
          {notifications.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-500">
              No reminders have been sent yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-6">Student &amp; Subject</th>
                    <th className="py-2.5 px-4">Channel</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-6 text-right">Time / Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 text-xs">
                  {notifications.slice(0, 12).map((n) => {
                    const meta = deliveryLabel(n.deliveryStatus);
                    const storedLink = launchLinks[n.id];
                    const fallbackLink =
                      !storedLink && n.channel !== 'in_app'
                        ? buildDirectLink(n.channel, n.studentPhoneNumber, n.subject, n.message, n.studentEmail)
                        : null;
                    const activeLinkUrl = storedLink?.url || fallbackLink;
                    const activeLinkChannel = storedLink?.channel || n.channel;
                    return (
                      <tr key={n.id}>
                        <td className="py-3 px-6">
                          <p className="font-medium text-slate-900">{n.studentName}</p>
                          <p className="text-slate-500 mt-0.5 truncate max-w-xs">{n.subject}</p>
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-700 whitespace-nowrap">
                          {formatChannelName(n.channel)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <StatusLabel tone={meta.tone} label={meta.label} />
                        </td>
                        <td className="py-3 px-6 text-right whitespace-nowrap">
                          <div className="flex flex-col items-end gap-1">
                            <span className="font-mono tabular-nums text-slate-500">
                              {formatDateTime(n.createdAt)}
                            </span>
                            {activeLinkUrl && activeLinkChannel !== 'in_app' && (
                              <a
                                href={activeLinkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#0F2557] hover:underline"
                              >
                                Open {formatChannelName(activeLinkChannel)}
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* AI Reminder Composer Modal */}
      {composerItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-composer-title"
        >
          <div className="w-full max-w-xl bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4">
              <div>
                <h3 id="ai-composer-title" className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#0F2557]" />
                  Draft &amp; Send Due-Date Reminder
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  To <span className="font-medium text-slate-700">{composerItem.issue.studentName}</span> ·{' '}
                  <span className="font-mono">{composerItem.issue.studentPhoneNumber || composerItem.issue.studentEmail}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setComposerItem(null)}
                aria-label="Close reminder composer"
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                  {([
                    { key: 'whatsapp', label: 'WhatsApp' },
                    { key: 'sms', label: 'SMS' },
                    { key: 'email', label: 'Email' },
                    { key: 'in_app', label: 'In-App' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        setComposerChannel(opt.key);
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                        composerChannel === opt.key ? 'bg-white text-[#0F2557] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={draftingAi}
                  onClick={() => void handleRegenerateDraft(composerChannel)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F2557] bg-slate-100 hover:bg-slate-200/80 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${draftingAi ? 'animate-spin' : ''}`} />
                  {draftingAi ? 'Drafting...' : 'Regenerate Draft'}
                </button>
              </div>

              {draftNotice && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200/80 rounded-xl px-3.5 py-2.5">
                  {draftNotice}
                </p>
              )}

              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="composer-subject" className="text-xs font-medium text-slate-700">
                      Subject
                    </label>
                    <span className="text-xs text-slate-400">
                      {draftSource === 'ai' ? 'AI-drafted' : draftSource === 'template' ? 'Standard draft' : ''}
                    </span>
                  </div>
                  <input
                    id="composer-subject"
                    type="text"
                    maxLength={160}
                    value={composerSubject}
                    onChange={(e) => setComposerSubject(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F2557]/20 focus:border-[#0F2557]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="composer-message" className="text-xs font-medium text-slate-700">
                      Message
                    </label>
                    <span className="text-xs font-mono tabular-nums text-slate-400">
                      {composerMessage.length}/1000
                    </span>
                  </div>
                  <textarea
                    id="composer-message"
                    rows={5}
                    maxLength={1000}
                    value={composerMessage}
                    onChange={(e) => setComposerMessage(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F2557]/20 focus:border-[#0F2557] resize-none leading-relaxed"
                  />
                </div>
              </div>

              {(composerChannel === 'whatsapp' || composerChannel === 'sms') && !composerItem.issue.studentPhoneNumber && (
                <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200/80 rounded-xl px-3.5 py-2.5">
                  This student record does not have a phone number yet. Switch to Email or In-App, or update the student profile first.
                </p>
              )}

              <div className="pt-2 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  {composerDirectUrl && composerChannel !== 'in_app' && (
                    <a
                      href={composerDirectUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-xl transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open {formatChannelName(composerChannel)}
                    </a>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setComposerItem(null)}
                    className="px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={sendingComposer || draftingAi}
                    onClick={() => void handleSendFromComposer()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0F2557] hover:bg-[#193575] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                  >
                    {sendingComposer ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    {sendingComposer ? 'Sending...' : `Send via ${formatChannelName(composerChannel)}`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
