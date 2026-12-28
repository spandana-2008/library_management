import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'student' | 'admin';

export interface StudentRecord {
  id: string;
  uid: string;
  studentName: string;
  email: string;
  phoneNumber: string;
  usn: string;
  department: string;
  libraryCardNumber: string;
  role: 'student';
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AdminRecord {
  id: string;
  uid: string;
  adminName: string;
  email: string;
  phoneNumber: string;
  role: 'admin';
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface BookRecord {
  id: string;
  bookCode: string;
  barcode: string;
  title: string;
  author: string;
  category: string;
  isbn?: string;
  publisher?: string;
  shelfLocation?: string;
  description?: string;
  totalQuantity: number;
  availableQuantity: number;
  borrowingCharge: number;
  dailyFineRate: number;
  loanDurationDays: number;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type IssueStatus = 'issued' | 'returned' | 'overdue';

export interface BookIssueRecord {
  id: string;
  studentId: string;
  studentName: string;
  studentLibraryCardNumber: string;
  studentPhoneNumber: string;
  studentEmail: string;
  bookId: string;
  bookCode: string;
  bookTitle: string;
  issueDate: Timestamp;
  dueDate: Timestamp;
  returnDate?: Timestamp | null;
  status: IssueStatus;
  borrowingCharge: number;
  fineAmount: number;
  issuedBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface BookReturnRecord {
  id: string;
  issueId: string;
  studentId: string;
  studentName: string;
  bookId: string;
  bookCode: string;
  bookTitle: string;
  returnDate: Timestamp;
  overdueDays: number;
  fineAssessed: number;
  conditionNotes?: string;
  processedBy: string;
  createdAt: Timestamp | null;
}

export type PaymentChargeType = 'borrowing_fee' | 'overdue_fine' | 'damage_fee';
export type PaymentStatus = 'pending' | 'verification_submitted' | 'completed' | 'rejected';

export interface PaymentRecord {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  bookId: string;
  bookTitle: string;
  issueId: string;
  amount: number;
  chargeType: PaymentChargeType;
  status: PaymentStatus;
  paymentReference: string;
  verificationNotes: string;
  verifiedBy: string;
  paidAt?: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type ReminderType = 'due_2_days' | 'due_1_day' | 'overdue' | 'payment_due' | 'general';
export type ReminderChannel = 'email' | 'sms' | 'whatsapp' | 'in_app';
export type DeliveryStatus = 'sent' | 'pending_config' | 'failed' | 'in_app_delivered';

export interface NotificationRecord {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  studentPhoneNumber: string;
  issueId?: string;
  bookTitle?: string;
  reminderType: ReminderType;
  channel: ReminderChannel;
  subject: string;
  message: string;
  deliveryStatus: DeliveryStatus;
  isRead: boolean;
  sentBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface LibrarySettingsRecord {
  libraryName: string;
  paymentReceiverId: string;
  paymentPayeeName: string;
  currencyCode: 'INR' | 'USD';
  defaultLoanDays: number;
  defaultDailyFine: number;
  updatedAt: Timestamp | null;
}

export interface NotificationConfigStatus {
  emailConfigured: boolean;
  smsConfigured: boolean;
  whatsappConfigured: boolean;
  aiConfigured: boolean;
  paymentWebhookConfigured: boolean;
}
