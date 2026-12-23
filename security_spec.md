# Security Specification — Smart Library Management System

## 1. Data Invariants

1. **Identity & Role Integrity**: A student document at `/students/{studentId}` must have `uid == studentId == request.auth.uid` and `role == 'student'`. Students can never create or update documents in `/admins/{adminId}` or escalate their own role.
2. **Email Verification Gate**: All privileged and write operations require `request.auth.token.email_verified == true`.
3. **PII Isolation**: Student email, phone number, and USN in `/students/{studentId}` are readable strictly by the owning student (`request.auth.uid == studentId`) or a verified administrator.
4. **Catalog Protection**: `/books/{bookId}` is readable by authenticated users for browsing and search, and writable exclusively by administrators. `availableQuantity` must always be `>= 0` and `<= totalQuantity`.
5. **Relational Integrity**: Creating a `/bookIssues/{issueId}` document requires both the referenced `/students/{studentId}` and `/books/{bookId}` documents to exist.
6. **Payment Verification Lock**: A payment document cannot transition to `status == 'completed'` from a student client. Students may only submit a non-empty `paymentReference` to move a payment from `'pending'` to `'verification_submitted'`. Only a verified administrator can mark a payment `'completed'` or `'rejected'`.
7. **List Query Enforcement**: Every `allow list` rule on student-scoped collections (`bookIssues`, `bookReturns`, `payments`, `notifications`) strictly checks `isAdmin() || resource.data.studentId == request.auth.uid`.
8. **Temporal Integrity & Field Allowlists**: `createdAt` and `updatedAt` are validated against `request.time`. All creates enforce `hasAll` and `hasOnly`, and all updates enforce `affectedKeys().hasOnly(...)`.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Self-Assigned Admin Role (Students)**: Student registers with `{"role": "admin"}` -> `PERMISSION_DENIED`.
2. **Ghost Field Injection (Shadow Update)**: Student updates profile with `{"studentName": "A", "isVerified": true, "updatedAt": request.time}` -> `PERMISSION_DENIED`.
3. **Unverified Admin Email Spoof**: Request with `email: "spandana.1330@gmail.com"` and `email_verified: false` reading `/admins` -> `PERMISSION_DENIED`.
4. **Cross-Student PII Read**: Student A attempts `GET /students/studentB` -> `PERMISSION_DENIED`.
5. **Unscoped Student Issue List**: Student A runs `list` on `/bookIssues` without filtering `studentId == studentA` -> `PERMISSION_DENIED`.
6. **Student Self-Completing Payment**: Student updates `/payments/pay1` setting `{"status": "completed", "updatedAt": request.time}` -> `PERMISSION_DENIED`.
7. **Student Payment Amount Tampering**: Student updates `/payments/pay1` setting `{"amount": 0, "status": "verification_submitted", "paymentReference": "UTR123", "updatedAt": request.time}` -> `PERMISSION_DENIED`.
8. **Orphan Book Issue**: Admin attempts to create `/bookIssues/i1` with non-existent `bookId: "missing-book"` -> `PERMISSION_DENIED`.
9. **Negative Inventory Book**: Admin updates `/books/b1` setting `availableQuantity: -1` -> `PERMISSION_DENIED`.
10. **Oversized Document ID Poisoning**: User attempts `GET /books/<200-char-invalid-id>` -> `PERMISSION_DENIED`.
11. **Student Forging Notification**: Student creates `/notifications/n1` claiming `deliveryStatus: "sent"` -> `PERMISSION_DENIED`.
12. **Client Timestamp Forgery**: Student registers with `createdAt` set to a past client timestamp instead of `request.time` -> `PERMISSION_DENIED`.

## 3. Test Plan

See `firestore.rules.test.ts` for automated assertion coverage across all 12 scenarios using `@firebase/rules-unit-testing` patterns.
