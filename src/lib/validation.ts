// Validation limits & regex patterns synchronized verbatim with firebase-blueprint.json

export const FIELD_LIMITS = {
  uid: { min: 1, max: 128, pattern: /^[a-zA-Z0-9_-]+$/ },
  studentName: { min: 1, max: 120 },
  adminName: { min: 1, max: 120 },
  email: { min: 3, max: 160, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  phoneNumber: { min: 7, max: 24, pattern: /^[+0-9\s\-()]+$/ },
  usn: { min: 3, max: 32, pattern: /^[A-Za-z0-9&/_-]+$/ },
  department: { min: 2, max: 80 },
  libraryCardNumber: { min: 3, max: 40, pattern: /^[A-Za-z0-9&/_-]+$/ },
  bookCode: { min: 2, max: 40, pattern: /^[A-Za-z0-9_-]+$/ },
  barcode: { min: 2, max: 64, pattern: /^[A-Za-z0-9_-]+$/ },
  title: { min: 1, max: 180 },
  author: { min: 1, max: 120 },
  category: { min: 2, max: 60 },
  isbn: { max: 32 },
  publisher: { max: 120 },
  shelfLocation: { max: 40 },
  description: { max: 800 },
  paymentReference: { min: 6, max: 120 },
  verificationNotes: { max: 300 },
  conditionNotes: { max: 400 },
  subject: { min: 1, max: 160 },
  message: { min: 1, max: 1000 },
} as const;

export const DEPARTMENT_SUGGESTIONS = [
  'Computer Science & Engineering',
  'Information Science & Engineering',
  'Electronics & Communication',
  'Electrical & Electronics',
  'Mechanical Engineering',
  'Civil Engineering',
  'Artificial Intelligence & ML',
  'Mathematics',
  'Physics',
  'Management Studies',
] as const;

export function validateStudentInput(input: {
  studentName: string;
  email: string;
  phoneNumber: string;
  usn: string;
  department: string;
  libraryCardNumber: string;
}): string | null {
  const name = input.studentName.trim();
  const email = input.email.trim();
  const phone = input.phoneNumber.trim();
  const usn = input.usn.trim();
  const dept = input.department.trim();
  const card = input.libraryCardNumber.trim();

  if (name.length < FIELD_LIMITS.studentName.min || name.length > FIELD_LIMITS.studentName.max) {
    return 'Student name must be between 1 and 120 characters.';
  }
  if (!FIELD_LIMITS.email.pattern.test(email) || email.length > FIELD_LIMITS.email.max) {
    return 'Please enter a valid email address.';
  }
  if (
    phone.length < FIELD_LIMITS.phoneNumber.min ||
    phone.length > FIELD_LIMITS.phoneNumber.max ||
    !FIELD_LIMITS.phoneNumber.pattern.test(phone)
  ) {
    return 'Phone number must be 7-24 characters (digits, +, spaces, hyphens).';
  }
  if (
    usn.length < FIELD_LIMITS.usn.min ||
    usn.length > FIELD_LIMITS.usn.max ||
    !FIELD_LIMITS.usn.pattern.test(usn)
  ) {
    return 'USN must be 3-32 characters (letters, numbers, hyphens, underscores, slashes, or &).';
  }
  if (dept.length < FIELD_LIMITS.department.min || dept.length > FIELD_LIMITS.department.max) {
    return 'Department must be between 2 and 80 characters.';
  }
  if (
    card.length < FIELD_LIMITS.libraryCardNumber.min ||
    card.length > FIELD_LIMITS.libraryCardNumber.max ||
    !FIELD_LIMITS.libraryCardNumber.pattern.test(card)
  ) {
    return 'Library Card Number must be 3-40 characters (letters, numbers, hyphens, underscores, slashes, or &).';
  }
  return null;
}

export function validateBookInput(input: {
  bookCode: string;
  barcode: string;
  title: string;
  author: string;
  category: string;
  totalQuantity: number;
  availableQuantity: number;
  borrowingCharge: number;
  dailyFineRate: number;
  loanDurationDays: number;
}): string | null {
  const code = input.bookCode.trim();
  const barcode = input.barcode.trim();
  const title = input.title.trim();
  const author = input.author.trim();
  const category = input.category.trim();

  if (code.length < 2 || code.length > 40 || !FIELD_LIMITS.bookCode.pattern.test(code)) {
    return 'Book ID must be 2-40 characters (letters, numbers, hyphens, underscores).';
  }
  if (barcode.length < 2 || barcode.length > 64 || !FIELD_LIMITS.barcode.pattern.test(barcode)) {
    return 'Barcode must be 2-64 characters (letters, numbers, hyphens, underscores).';
  }
  if (title.length < 1 || title.length > 180) {
    return 'Book title must be between 1 and 180 characters.';
  }
  if (author.length < 1 || author.length > 120) {
    return 'Author name must be between 1 and 120 characters.';
  }
  if (category.length < 2 || category.length > 60) {
    return 'Category must be between 2 and 60 characters.';
  }
  if (!Number.isInteger(input.totalQuantity) || input.totalQuantity < 0 || input.totalQuantity > 10000) {
    return 'Total quantity must be a whole number between 0 and 10,000.';
  }
  if (
    !Number.isInteger(input.availableQuantity) ||
    input.availableQuantity < 0 ||
    input.availableQuantity > input.totalQuantity
  ) {
    return 'Available quantity must be between 0 and total quantity.';
  }
  if (!Number.isFinite(input.borrowingCharge) || input.borrowingCharge < 0 || input.borrowingCharge > 50000) {
    return 'Borrowing charge must be between 0 and 50,000.';
  }
  if (!Number.isFinite(input.dailyFineRate) || input.dailyFineRate < 0 || input.dailyFineRate > 1000) {
    return 'Daily fine rate must be between 0 and 1,000.';
  }
  if (!Number.isInteger(input.loanDurationDays) || input.loanDurationDays < 1 || input.loanDurationDays > 180) {
    return 'Loan duration must be between 1 and 180 days.';
  }
  return null;
}

export function sanitizeIdSegment(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}
