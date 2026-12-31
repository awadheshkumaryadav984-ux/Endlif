# ENDLIF Production Deployment Runbook

**Architecture:** Vercel (static Vite SPA) + Google Cloud Run (Express + SSE streaming API) + Firebase (Auth, Firestore named DB, FCM HTTP v1).

> **Current live check (Dec 31, 2026):**
> - `https://endlif.vercel.app/` returns `HTTP 200` with HSTS (`strict-transport-security`).
> - `https://endlif.vercel.app/api/health` currently returns `HTTP 404` because the Cloud Run backend and `/api/*` rewrite are not yet attached.

---

## 1. Deploy Firestore Security Rules

The repo includes `firebase.json` bound to the named database `ai-studio-endlif-580cd00f-37a5-41f3-80aa-80e66e6c5d26`:

```bash
npm run lint:rules
firebase deploy --only firestore:rules --project magnetic-elysium-lv8b6
```

---

## 2. Deploy the Express Backend to Google Cloud Run

1. Grant the Cloud Run runtime service account IAM roles:
   - `roles/datastore.user` (Firestore persistence for `serverTokens`, `serverCheckIns`, `serverSosIncidents`)
   - `roles/firebasecloudmessaging.admin` (or `roles/firebase.sdkAdminServiceAgent`) for FCM HTTP v1
2. Create secrets in Secret Manager: `GEMINI_API_KEY`, `CRON_SECRET` (`openssl rand -hex 32`), and optionally `SMS_GATEWAY_API_KEY`.
3. Deploy from the repository root:

```bash
gcloud run deploy endlif-api \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,APP_URL=https://endlif.vercel.app,ALLOWED_ORIGINS=https://endlif.vercel.app,FIREBASE_VAPID_KEY=<YOUR_VAPID_KEY>" \
  --set-secrets "GEMINI_API_KEY=GEMINI_API_KEY:latest,CRON_SECRET=CRON_SECRET:latest"
```

4. Verify backend health (replace `<CLOUD_RUN_URL>`):

```bash
curl -sS https://<CLOUD_RUN_URL>/api/health
# Expected: {"status":"ok",...,"persistence":{"mode":"firestore","hydrated":true,...}}
```

---

## 3. Connect Vercel Frontend to Cloud Run

1. Add this rewrite **above** the SPA fallback rewrite in `vercel.json`:

```json
{
  "source": "/api/:path*",
  "destination": "https://<CLOUD_RUN_URL>/api/:path*"
}
```

2. Set Vercel Environment Variable:
   - `VITE_FIREBASE_VAPID_KEY` = your Firebase Web Push public VAPID key.
3. Add `endlif.vercel.app` (and any custom domain) to **Firebase Console → Authentication → Settings → Authorized domains**.
4. Deploy Vercel and verify:

```bash
curl -sS https://endlif.vercel.app/api/health
```

---

## 4. Configure Cloud Scheduler (Check-In Escalation Cron)

Cloud Run instances may scale to zero or run multiple replicas. Trigger the authenticated cron endpoint every 5 minutes:

```bash
gcloud scheduler jobs create http endlif-checkin-eval \
  --schedule="*/5 * * * *" \
  --uri="https://<CLOUD_RUN_URL>/api/internal/cron/evaluate-checkins" \
  --http-method=POST \
  --headers="x-cron-secret=<CRON_SECRET>" \
  --location=asia-south1
```

---

## 5. Post-Deploy Emergency Workflow Checklist

- [ ] **Health & Persistence:** `GET https://endlif.vercel.app/api/health` returns `200` with `persistence.mode: "firestore"`.
- [ ] **Auth Gate:** Unauthenticated `POST /api/sos/activate` and `POST /api/checkin/circle` return `401`.
- [ ] **Cron Security:** `POST /api/internal/cron/evaluate-checkins` without `x-cron-secret` returns `401` (or `503` if unset).
- [ ] **Achyuta Streaming:** Send a safety query and verify live SSE streaming + crisis helpline cards (`14416`, `112`).
- [ ] **Home & Help SOS:** Verify Hold-to-Activate SOS requires holding (no single-tap accidental trigger), GPS reads real coordinates, and regional helpline presets dial correctly.
- [ ] **Safety Circle & Web Push:** Add a guardian with explicit consent, register a device in Notification Center, and verify FCM push delivery & safe `Open Maps` link.
- [ ] **Offline Banner:** Toggle offline in DevTools → verify amber banner shows the active regional unified number (`Call 112` / `Call 911`).
- [ ] **Security Headers:** Verify `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Strict-Transport-Security`.
