import { useEffect, useMemo, useState } from 'react';
import { BellRing, Mail, MessageSquare, Send } from 'lucide-react';
import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  computeEffectiveIssueStatus,
  formatCurrency,
  formatDate,
  formatDateTime,
  getDaysUntil,
} from '../../lib/format';
import type {
  BookIssueRecord,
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
    paymentWebhookConfigured: false,
  });
  const [channel, setChannel] = useState<ReminderChannel>('email');
  const [sendingBatch, setSendingBatch] = useState(false);
  const [sendingSingleId, setSendingSingleId] = useState<string | null>(null);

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

  const reminderCandidates = useMemo(() => {
    return issues
      .filter((issue) => issue.status !== 'returned')
      .map((issue) => {
        const daysLeft = getDaysUntil(issue.dueDate);
        const eff = computeEffectiveIssueStatus(issue);
        let reminderType: ReminderType | null = null;
        if (daysLeft === 2) reminderType = 'due_2_days';
        else if (daysLeft === 1) reminderType = 'due_1_day';
        else if (daysLeft < 0 || eff === 'overdue') reminderType = 'overdue';
        return { issue, daysLeft, reminderType };
      })
      .filter((item) => item.reminderType !== null)
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }, [issues]);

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

  const dispatchReminder = async (params: {
    studentId: string;
    studentName: string;
    studentEmail: string;
    studentPhoneNumber: string;
    issueId: string;
    bookTitle: string;
    reminderType: ReminderType;
    subject: string;
    message: string;
  }) => {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) throw new Error('Authentication session expired. Please sign in again.');

    const res = await fetch('/api/reminders/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        channel,
        studentEmail: params.studentEmail,
        studentPhoneNumber: params.studentPhoneNumber,
        subject: params.subject,
        message: params.message,
      }),
    });

    const data = (await res.json()) as {
      deliveryStatus?: NotificationRecord['deliveryStatus'];
      detail?: string;
      error?: string;
    };

    const deliveryStatus: NotificationRecord['deliveryStatus'] =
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
      channel,
      subject: params.subject.slice(0, 160),
      message: params.message.slice(0, 1000),
      deliveryStatus,
      isRead: false,
      sentBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return deliveryStatus;
  };

  const handleSendSingle = async (item: {
    issue: BookIssueRecord;
    daysLeft: number;
    reminderType: ReminderType | null;
  }) => {
    if (!item.reminderType) return;
    setSendingSingleId(item.issue.id);
    try {
      const dueStr = formatDate(item.issue.dueDate);
      const subject =
        item.reminderType === 'due_2_days'
          ? `Reminder: "${item.issue.bookTitle}" due in 2 days`
          : item.reminderType === 'due_1_day'
          ? `Final Reminder: "${item.issue.bookTitle}" due tomorrow`
          : `Overdue Notice: "${item.issue.bookTitle}" past due date`;
      const message =
        item.reminderType === 'overdue'
          ? `Dear ${item.issue.studentName}, "${item.issue.bookTitle}" (${item.issue.bookCode}) was due on ${dueStr} and is now ${Math.abs(item.daysLeft)} day(s) overdue. Please return it promptly to minimize late fines.`
          : `Dear ${item.issue.studentName}, please return or renew "${item.issue.bookTitle}" (${item.issue.bookCode}) on or before ${dueStr} to avoid overdue fines.`;

      const status = await dispatchReminder({
        studentId: item.issue.studentId,
        studentName: item.issue.studentName,
        studentEmail: item.issue.studentEmail,
        studentPhoneNumber: item.issue.studentPhoneNumber,
        issueId: item.issue.id,
        bookTitle: item.issue.bookTitle,
        reminderType: item.reminderType,
        subject,
        message,
      });

      await onRefresh();
      if (status === 'sent') {
        onNotify('success', `Reminder sent via ${channel.toUpperCase()} to ${item.issue.studentName}.`);
      } else if (status === 'pending_config') {
        onNotify(
          'info',
          `Saved in student portal inbox. Configure ${channel === 'email' ? 'RESEND_API_KEY & REMINDER_FROM_EMAIL' : 'Twilio SMS credentials'} on the server to dispatch externally.`
        );
      } else if (status === 'in_app_delivered') {
        onNotify('success', `In-app reminder delivered to ${item.issue.studentName}.`);
      } else {
        onNotify('error', 'External provider reported a delivery failure; alert saved to inbox.');
      }
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.CREATE, 'notifications');
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not send reminder.'));
      }
    } finally {
      setSendingSingleId(null);
    }
  };

  const handleSendAllScheduled = async () => {
    if (reminderCandidates.length === 0) {
      onNotify('info', 'No books are currently 2 days away, 1 day away, or overdue.');
      return;
    }
    setSendingBatch(true);
    try {
      let sentCount = 0;
      let queuedCount = 0;
      for (const item of reminderCandidates) {
        if (!item.reminderType) continue;
        const dueStr = formatDate(item.issue.dueDate);
        const subject =
          item.reminderType === 'due_2_days'
            ? `Reminder: "${item.issue.bookTitle}" due in 2 days`
            : item.reminderType === 'due_1_day'
            ? `Final Reminder: "${item.issue.bookTitle}" due tomorrow`
            : `Overdue Notice: "${item.issue.bookTitle}" past due date`;
        const message =
          item.reminderType === 'overdue'
            ? `Dear ${item.issue.studentName}, "${item.issue.bookTitle}" was due on ${dueStr} and is overdue. Please return it promptly.`
            : `Dear ${item.issue.studentName}, "${item.issue.bookTitle}" is due on ${dueStr}. Please return it on time to avoid fines.`;

        const st = await dispatchReminder({
          studentId: item.issue.studentId,
          studentName: item.issue.studentName,
          studentEmail: item.issue.studentEmail,
          studentPhoneNumber: item.issue.studentPhoneNumber,
          issueId: item.issue.id,
          bookTitle: item.issue.bookTitle,
          reminderType: item.reminderType,
          subject,
          message,
        });
        if (st === 'sent' || st === 'in_app_delivered') sentCount += 1;
        else queuedCount += 1;
      }
      await onRefresh();
      onNotify(
        'success',
        queuedCount > 0
          ? `Processed ${sentCount + queuedCount} reminders (${sentCount} delivered, ${queuedCount} stored in-app awaiting external email/SMS credentials).`
          : `Successfully sent ${sentCount} reminder(s).`
      );
    } catch (error) {
      onNotify('error', formatReadableError(error, 'Batch reminder dispatch encountered an error.'));
    } finally {
      setSendingBatch(false);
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Reminders &amp; Messaging</h1>
          <p className="text-sm text-slate-500 mt-1">
            Schedule reminders 2 days and 1 day before the due date, notify overdue borrowers, and review pending payment accounts.
          </p>
        </div>
        <button
          type="button"
          disabled={sendingBatch || reminderCandidates.length === 0}
          onClick={() => void handleSendAllScheduled()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <BellRing className="w-4 h-4" />
          {sendingBatch ? 'Sending...' : `Send All Due Reminders (${reminderCandidates.length})`}
        </button>
      </div>

      {/* Service Configuration + Channel Switch */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <Mail className="w-4 h-4 text-slate-500" />
            <span>Email Service:</span>
            <StatusLabel
              tone={config.emailConfigured ? 'green' : 'amber'}
              label={config.emailConfigured ? 'Configured' : 'Not Configured'}
            />
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <MessageSquare className="w-4 h-4 text-slate-500" />
            <span>SMS Service:</span>
            <StatusLabel
              tone={config.smsConfigured ? 'green' : 'amber'}
              label={config.smsConfigured ? 'Configured' : 'Not Configured'}
            />
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {([
            { key: 'email', label: 'Email' },
            { key: 'sms', label: 'SMS' },
            { key: 'in_app', label: 'In-App' },
          ] as const).map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setChannel(opt.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                channel === opt.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scheduled Queue: 2-day, 1-day, Overdue */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Scheduled Reminder Queue (2 Days Before · 1 Day Before · Overdue)
          </h2>
        </div>
        {reminderCandidates.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No students currently have books due in 2 days, due tomorrow, or overdue.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-5">Student</th>
                  <th className="py-3 px-4">Book &amp; Due Date</th>
                  <th className="py-3 px-4">Reminder Stage</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {reminderCandidates.map((item) => (
                  <tr key={item.issue.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-slate-900">{item.issue.studentName}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {item.issue.studentEmail} · <span className="font-mono">{item.issue.studentPhoneNumber}</span>
                      </p>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900">{item.issue.bookTitle}</p>
                      <p className="text-xs tabular-nums text-slate-500 mt-0.5">
                        Due {formatDate(item.issue.dueDate)}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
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
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={sendingSingleId === item.issue.id}
                        onClick={() => void handleSendSingle(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-60 rounded-lg transition-colors"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {sendingSingleId === item.issue.id ? 'Sending...' : 'Send Now'}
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
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Students with Pending Payments</h2>
          </div>
          {studentsWithPendingPayments.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-slate-500">
              All student dues are currently settled.
            </div>
          ) : (
            <ul className="divide-y divide-slate-200">
              {studentsWithPendingPayments.map((s) => (
                <li key={s.studentId} className="px-5 py-3.5 flex items-center justify-between gap-4">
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
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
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
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-5">Student &amp; Subject</th>
                    <th className="py-2.5 px-4">Channel</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-5 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {notifications.slice(0, 12).map((n) => {
                    const meta = deliveryLabel(n.deliveryStatus);
                    return (
                      <tr key={n.id}>
                        <td className="py-3 px-5">
                          <p className="font-medium text-slate-900">{n.studentName}</p>
                          <p className="text-slate-500 mt-0.5 truncate max-w-xs">{n.subject}</p>
                        </td>
                        <td className="py-3 px-4 uppercase font-mono text-slate-600">{n.channel}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <StatusLabel tone={meta.tone} label={meta.label} />
                        </td>
                        <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatDateTime(n.createdAt)}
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
    </div>
  );
}
