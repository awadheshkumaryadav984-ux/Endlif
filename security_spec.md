# ENDLIF Firestore Security Specification (`security_spec.md`)

## 1. Core Data Invariants
1. **Authentication & Verification**: Every read and write in Firestore requires an authenticated Firebase user (`request.auth != null`) with a verified email (`request.auth.token.email_verified == true`).
2. **PII Isolation**: User email addresses, phone numbers, dates of birth, and gender are stored exclusively under `/users/{userId}/private/{docId}` and readable/writable only by `request.auth.uid == userId`. The root `/users/{userId}` document stores only non-PII `displayName` and `photoUrl` and never permits collection listing.
3. **Device FCM Token Ownership**: FCM registration tokens under `/users/{userId}/deviceTokens/{tokenId}` belong strictly to `{userId}` (`ownerUid == request.auth.uid`) and cannot be read, overwritten, or enumerated by any other user.
4. **Safety Circle & Check-In Privacy**: `/users/{userId}/circleMembers/{memberId}`, `/users/{userId}/checkInStatus/{statusId}`, and `/users/{userId}/notifications/{notificationId}` are strictly scoped to `{userId}` (`ownerUid == request.auth.uid`). Parent `/users/{userId}` existence is verified on creation to prevent orphaned sub-documents.
5. **Emergency SOS Access Control**: `/sosIncidents/{incidentId}` (which contains live GPS coordinates and Maps links) is accessible ONLY to its creator (`ownerUid == request.auth.uid`) OR explicitly authorized Safety Circle recipients listed in `authorizedUids` (max 20) or `authorizedEmails` (max 20, verified email match). Unrelated users are denied `get` and `list` access.
6. **Terminal State Locking**: Once an SOS incident reaches `status == 'cancelled'` or `status == 'resolved'`, no subsequent client updates are allowed.
7. **Temporal & Schema Integrity**: All `createdAt` and `updatedAt` timestamps must match `request.time`; `ownerUid` and `createdAt` are immutable after creation; shadow/extra keys are rejected on both `create` and `update`.

---

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)

1. **Unauthenticated SOS Read**: Unauthenticated client calls `getDoc(doc(db, 'sosIncidents/INC-2026-AB12C'))`.
2. **Cross-User SOS Location Snooping**: Signed-in user `bob` (not in `authorizedUids` or `authorizedEmails`) calls `getDoc` on Alice's incident `/sosIncidents/INC-2026-ALICE`.
3. **Blanket Incident Listing**: Signed-in user calls `getDocs(collection(db, 'sosIncidents'))` without filtering for their own UID/authorized membership.
4. **Unverified Email Access**: Signed-in user with `email_verified: false` attempts to read `/sosIncidents/INC-2026-ALICE` where `authorizedEmails` includes their email.
5. **Cross-User Device Token Hijack**: User `eve` tries `setDoc(doc(db, 'users/alice/deviceTokens/tok_1'), { ownerUid: 'alice', token: '...', ... })`.
6. **Cross-User PII Read**: User `eve` tries `getDoc(doc(db, 'users/alice/private/profile'))`.
7. **Identity Spoofing on Incident Create**: User `eve` tries creating `/sosIncidents/INC-2026-SPOOF` with `{ ownerUid: 'alice', ... }`.
8. **Shadow Field Injection on Profile**: User `alice` updates `/users/alice` with `{ displayName: 'Alice', isAdmin: true, updatedAt: serverTimestamp() }`.
9. **Terminal State Bypass on SOS**: Owner `alice` tries updating `/sosIncidents/INC-2026-CLOSED` (whose existing status is `'cancelled'`) back to `{ status: 'active', updatedAt: serverTimestamp() }`.
10. **Forged Client Timestamp**: User `alice` creates `/users/alice/notifications/notif_1` with `{ ..., createdAt: Timestamp.fromMillis(1000) }` instead of `request.time`.
11. **Oversized ID Poisoning**: User `alice` attempts `setDoc` at `/sosIncidents/${'A'.repeat(200)}` or `/sosIncidents/invalid$id`.
12. **Unbounded Circle Array Overflow**: User `alice` creates `/sosIncidents/INC-2026-OVERFLOW` with `authorizedUids` containing 25 entries (`> 20`).
