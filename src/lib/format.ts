import type { Timestamp } from 'firebase/firestore';
import type { BookIssueRecord } from '../types';

export function formatCurrency(amount: number, currencyCode: 'INR' | 'USD' = 'INR'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat(currencyCode === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: currencyCode,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function timestampToDate(ts: Timestamp | Date | null | undefined): Date | null {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  if (typeof (ts as Timestamp).toDate === 'function') {
    return (ts as Timestamp).toDate();
  }
  return null;
}

export function formatDate(ts: Timestamp | Date | null | undefined): string {
  const d = timestampToDate(ts);
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(ts: Timestamp | Date | null | undefined): string {
  const d = timestampToDate(ts);
  if (!d) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getDaysUntil(ts: Timestamp | Date | null | undefined): number {
  const d = timestampToDate(ts);
  if (!d) return 0;
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDue = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((startOfDue - startOfToday) / (1000 * 60 * 60 * 24));
}

export function computeEffectiveIssueStatus(issue: BookIssueRecord): 'issued' | 'returned' | 'overdue' {
  if (issue.status === 'returned') return 'returned';
  const days = getDaysUntil(issue.dueDate);
  if (days < 0) return 'overdue';
  return 'issued';
}

export function computeLiveOverdueFine(issue: BookIssueRecord, fallbackDailyFine: number): {
  overdueDays: number;
  fineAmount: number;
} {
  if (issue.status === 'returned') {
    return { overdueDays: 0, fineAmount: issue.fineAmount };
  }
  const daysLeft = getDaysUntil(issue.dueDate);
  if (daysLeft >= 0) {
    return { overdueDays: 0, fineAmount: issue.fineAmount };
  }
  const overdueDays = Math.abs(daysLeft);
  const calculated = overdueDays * fallbackDailyFine;
  return { overdueDays, fineAmount: Math.max(issue.fineAmount, calculated) };
}

export function buildUpiPaymentUri(
  receiverId: string,
  payeeName: string,
  amount: number,
  note: string,
  currencyCode: 'INR' | 'USD' = 'INR'
): string {
  const safeAmount = Math.max(0.01, Number.isFinite(amount) ? amount : 0.01).toFixed(2);
  if (currencyCode === 'INR' && receiverId.includes('@')) {
    const params = new URLSearchParams({
      pa: receiverId,
      pn: payeeName,
      am: safeAmount,
      cu: 'INR',
      tn: note.slice(0, 60),
    });
    return `upi://pay?${params.toString()}`;
  }
  return `PAY:${receiverId}|PAYEE:${payeeName}|AMT:${safeAmount}|CUR:${currencyCode}|REF:${note.slice(0, 40)}`;
}
