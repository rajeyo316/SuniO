# Sunio Firestore Security Specification

## Phase 0: Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`expenses`, `reminders`, `groceries`, `money_lent`, `thoughts`, `conversations`, `messages`, `activity_log`, `inbox_events`, `learning_memory`, `background_jobs`) must carry `ownerId == userId` and match `request.auth.uid`.
2. Users must be authenticated with a verified email (`request.auth != null && request.auth.token.email_verified == true`).
3. Every document ID path parameter (`userId`, `expenseId`, `reminderId`, `groceryId`, `moneyLentId`, `thoughtId`, `conversationId`, `messageId`, `activityId`, `eventId`, `memoryId`, `jobId`) must pass `isValidId()` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`) on single-document operations.
4. Immutable ownership/identity fields (`id`, `ownerId`, `created_at`) cannot be altered on update.
5. Terminal state locking: once a `reminder` has `status == 'completed'` or a `money_lent` record has `status == 'repaid'`, status rollback via direct client updates is blocked (server Admin SDK handles explicit administrative corrections if needed).
6. System-managed logs/jobs (`activity_log`, `background_jobs`, `meta`) forbid arbitrary client mutation or deletion.

## The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-Tenant Read**: User B attempts `get(/users/{userA}/expenses/1)`.
2. **Cross-Tenant List**: User B attempts `list(/users/{userA}/expenses)` without matching `ownerId == request.auth.uid`.
3. **Owner Spoofing on Create**: User B creates `/users/{userB}/expenses/1` with `ownerId: userA`.
4. **Shadow / Ghost Field Injection**: User A creates an expense with extra field `isAdmin: true`.
5. **Unverified Email Bypass**: User with `email_verified: false` attempts to write `/users/{uid}/expenses/1`.
6. **ID Poisoning**: User A attempts `create(/users/{uid}/expenses/<1500-char-junk>)` or `../admin`.
7. **Value Type Poisoning**: User A updates an expense `amount` to `"free"` (string) or negative `-100`.
8. **Immutable Field Tampering**: User A updates `created_at` or `id` on an existing expense.
9. **Terminal State Bypass**: Client attempts to mutate a `repaid` `money_lent` record back to `pending`.
10. **Oversized String Exhaustion**: User A creates a thought with `content` > 2000 chars.
11. **Unbounded Array Injection**: User A writes a message with > 100 `actions` items.
12. **System Audit Tampering**: User A attempts to delete or update `/users/{uid}/activity_log/1` or `/users/{uid}/meta/counters`.
