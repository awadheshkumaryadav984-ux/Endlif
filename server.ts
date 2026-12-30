import express from "express";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { GoogleGenAI } from "@google/genai";
import { initializeApp as initializeAdminApp, getApps as getAdminApps, getApp as getAdminApp, cert, applicationDefault, App as AdminApp, ServiceAccount } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getMessaging as getAdminMessaging } from "firebase-admin/messaging";

dotenv.config();

interface FirebaseWebConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

function loadFirebaseWebConfig(): FirebaseWebConfig | null {
  try {
    const cfgPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (!fs.existsSync(cfgPath)) return null;
    return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    console.error("[Firebase] Failed to read firebase-applet-config.json:", err);
    return null;
  }
}

const firebaseWebConfig = loadFirebaseWebConfig();

interface ResolvedAdminCredential {
  mode: "cert_env_json" | "cert_file" | "adc_metadata" | "adc_unverified" | "invalid_env" | "unconfigured";
  sourceLabel: string;
  serviceAccount?: ServiceAccount;
  diagnostic?: string;
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseServiceAccountObject(parsed: any): ServiceAccount | null {
  if (!parsed || typeof parsed !== "object") return null;
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key.replace(/\\n/g, "\n") : "";
  const projectId = typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
  if (!clientEmail || !privateKey || !privateKey.includes("BEGIN PRIVATE KEY")) {
    return null;
  }
  return {
    projectId: projectId || firebaseWebConfig?.projectId || "",
    clientEmail,
    privateKey,
  };
}

/**
 * Safely resolves Firebase Admin credentials from GOOGLE_APPLICATION_CREDENTIALS
 * (or optional FIREBASE_SERVICE_ACCOUNT_KEY) without assuming file path vs raw JSON,
 * and falls back to Cloud Run / GCP Application Default Credentials (ADC).
 * Never logs credential contents or private keys.
 */
function resolveAdminCredentials(): ResolvedAdminCredential {
  const candidates: Array<{ name: string; value: string }> = [
    { name: "GOOGLE_APPLICATION_CREDENTIALS", value: stripOuterQuotes(process.env.GOOGLE_APPLICATION_CREDENTIALS || "") },
    { name: "FIREBASE_SERVICE_ACCOUNT_KEY", value: stripOuterQuotes(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "") },
  ];

  for (const candidate of candidates) {
    if (!candidate.value) continue;

    // 1. Raw JSON payload stored directly in environment variable / secret
    if (candidate.value.startsWith("{")) {
      try {
        const parsed = JSON.parse(candidate.value);
        const sa = parseServiceAccountObject(parsed);
        if (sa) {
          return {
            mode: "cert_env_json",
            sourceLabel: `${candidate.name}:inline_json`,
            serviceAccount: sa,
          };
        }
        return {
          mode: "invalid_env",
          sourceLabel: `${candidate.name}:invalid_json_schema`,
          diagnostic: `${candidate.name} contains JSON but is missing service-account client_email or private_key.`,
        };
      } catch {
        return {
          mode: "invalid_env",
          sourceLabel: `${candidate.name}:malformed_json`,
          diagnostic: `${candidate.name} appears to contain JSON but could not be parsed.`,
        };
      }
    }

    // 2. Filesystem path pointing to a mounted or local credential JSON file
    try {
      if (fs.existsSync(candidate.value) && fs.statSync(candidate.value).isFile()) {
        const rawFile = fs.readFileSync(candidate.value, "utf8");
        const parsed = JSON.parse(rawFile);
        const sa = parseServiceAccountObject(parsed);
        if (sa) {
          return {
            mode: "cert_file",
            sourceLabel: `${candidate.name}:service_account_file`,
            serviceAccount: sa,
          };
        }
        if (
          candidate.name === "GOOGLE_APPLICATION_CREDENTIALS" &&
          parsed &&
          typeof parsed.type === "string" &&
          ["external_account", "authorized_user", "gdch_service_account", "impersonated_service_account"].includes(parsed.type)
        ) {
          return {
            mode: "adc_metadata",
            sourceLabel: `GOOGLE_APPLICATION_CREDENTIALS:${parsed.type}_file`,
          };
        }
        return {
          mode: "invalid_env",
          sourceLabel: `${candidate.name}:invalid_file_json`,
          diagnostic: `${candidate.name} points to a readable file, but it is not a recognized GCP/Firebase credential JSON.`,
        };
      }
    } catch {
      return {
        mode: "invalid_env",
        sourceLabel: `${candidate.name}:unreadable_file`,
        diagnostic: `${candidate.name} file could not be read or parsed as JSON.`,
      };
    }

    return {
      mode: "invalid_env",
      sourceLabel: `${candidate.name}:missing_or_unknown_format`,
      diagnostic: `${candidate.name} is set, but is neither an existing readable JSON file path nor a raw service-account JSON object.`,
    };
  }

  // 3. No explicit env credential: use Cloud Run / GCP Application Default Credentials (ADC) if in GCP runtime
  if (process.env.K_SERVICE || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT) {
    return {
      mode: "adc_metadata",
      sourceLabel: "cloud_run_adc",
    };
  }

  return {
    mode: "adc_unverified",
    sourceLabel: "default_adc",
  };
}

let cachedAdminCredentialState: ResolvedAdminCredential | null = null;

/**
 * Returns the single Firebase Admin App instance (never creates duplicate Admin apps).
 */
function getSingletonFirebaseAdminApp(): { app: AdminApp | null; credentialState: ResolvedAdminCredential } {
  const projectId = firebaseWebConfig?.projectId;
  if (!projectId) {
    return {
      app: null,
      credentialState: { mode: "unconfigured", sourceLabel: "none", diagnostic: "Missing firebase-applet-config.json projectId." },
    };
  }

  if (!cachedAdminCredentialState) {
    cachedAdminCredentialState = resolveAdminCredentials();
  }

  const existingApps = getAdminApps();
  if (existingApps.length > 0) {
    return { app: getAdminApp(), credentialState: cachedAdminCredentialState };
  }

  let app: AdminApp;
  if (cachedAdminCredentialState.serviceAccount) {
    app = initializeAdminApp({
      credential: cert(cachedAdminCredentialState.serviceAccount),
      projectId: cachedAdminCredentialState.serviceAccount.projectId || projectId,
    });
  } else if (cachedAdminCredentialState.mode === "adc_metadata" || cachedAdminCredentialState.mode === "adc_unverified") {
    app = initializeAdminApp({
      credential: applicationDefault(),
      projectId,
    });
  } else {
    // Initialize project-scoped singleton so verifyIdToken() continues working without throwing on bad ADC env
    app = initializeAdminApp({ projectId });
  }

  return { app, credentialState: cachedAdminCredentialState };
}

function getFirebaseAuthAdmin() {
  const { app } = getSingletonFirebaseAdminApp();
  return app ? getAdminAuth(app) : null;
}

function getFirebaseMessagingAdmin(): {
  messaging: ReturnType<typeof getAdminMessaging> | null;
  credentialSource: string;
  diagnostic?: string;
} {
  const { app, credentialState } = getSingletonFirebaseAdminApp();
  if (!app) {
    return { messaging: null, credentialSource: "none", diagnostic: credentialState.diagnostic };
  }
  if (credentialState.mode === "invalid_env" || credentialState.mode === "unconfigured") {
    return {
      messaging: null,
      credentialSource: credentialState.sourceLabel,
      diagnostic: credentialState.diagnostic,
    };
  }
  return {
    messaging: getAdminMessaging(app),
    credentialSource: credentialState.sourceLabel,
  };
}

let aiClient: GoogleGenAI | null = null;
let lastApiKey: string | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const rawKey = process.env.GEMINI_API_KEY;
  if (!rawKey) {
    return null;
  }
  const apiKey = rawKey.replace(/^["']|["']$/g, '').trim();
  if (!apiKey) {
    return null;
  }
  
  if (!aiClient || lastApiKey !== apiKey) {
    lastApiKey = apiKey;
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

function asyncHandler(
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<any>
) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isValidLatLng(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function isValidEmail(value: unknown): value is string {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.trim().length <= 254;
}

function isValidE164Phone(value: unknown): value is string {
  return typeof value === "string" && /^\+[1-9]\d{6,14}$/.test(value.replace(/[\s\-()]/g, ""));
}

function parseValidIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const now = Date.now();
  // Reject wildly invalid dates (> 1 year in the future or before 2020)
  if (ms < Date.UTC(2020, 0, 1) || ms > now + 366 * 24 * 60 * 60 * 1000) return null;
  return new Date(ms).toISOString();
}

function sanitizeActionUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "/";
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const allowedOrigin = process.env.APP_URL ? new URL(process.env.APP_URL).origin : "";
    if (parsed.protocol === "https:" && (parsed.origin === allowedOrigin || parsed.hostname.endsWith(".google.com"))) {
      return parsed.toString();
    }
  } catch {
    // Fallback to root
  }
  return "/";
}

function sanitizeAiContext(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "No live telemetry context provided.";
  const ctx = raw as Record<string, unknown>;
  const safe: Record<string, string | number | boolean> = {};
  if (typeof ctx.screen === "string") safe.screen = ctx.screen.slice(0, 32);
  if (typeof ctx.isOnline === "boolean") safe.isOnline = ctx.isOnline;
  if (typeof ctx.gpsAvailable === "boolean") safe.gpsAvailable = ctx.gpsAvailable;
  if (typeof ctx.circleCount === "number" && Number.isFinite(ctx.circleCount)) {
    safe.circleCount = Math.min(Math.max(Math.round(ctx.circleCount), 0), 50);
  }
  if (typeof ctx.countryCode === "string") safe.countryCode = ctx.countryCode.slice(0, 8);
  return JSON.stringify(safe);
}

function isProductionEnv(): boolean {
  return process.env.NODE_ENV === "production";
}

async function startServer() {
  const app = express();
  const parsedPort = Number(process.env.PORT);
  const PORT = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  // Respect X-Forwarded-For behind Cloud Run / reverse proxies
  app.set("trust proxy", 1);

  // Security headers (CSP disabled at Express layer so Firebase Auth popups & Google Maps tiles function cleanly; add tailored CSP at edge/host)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(express.json({ limit: "256kb" }));

  const globalApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: "Too many requests. Please slow down and try again." },
  });

  const aiRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: "AI assistant rate limit reached. Please wait a moment." },
  });

  const smsRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: "SMS rate limit reached. Please use direct cellular dial/SMS." },
  });

  app.use("/api/", globalApiLimiter);

  // Health check endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // API route for Achyuta AI powered by Gemini API with Endlif domain intelligence & responsible safety principles
  app.post(["/api/achyuta/chat", "/api/gemini/chat"], aiRateLimiter, async (req, res) => {
    try {
      const { prompt, history, context } = req.body || {};

      if (!prompt || typeof prompt !== "string" || prompt.trim().length === 0) {
        return res.status(400).json({ error: "Missing or invalid 'prompt' in request body." });
      }
      if (prompt.length > 4000) {
        return res.status(400).json({ error: "Prompt exceeds maximum allowed length (4000 characters)." });
      }
      if (history !== undefined && (!Array.isArray(history) || history.length > 30)) {
        return res.status(400).json({ error: "Invalid conversation history." });
      }

      const ai = getGeminiClient();
      if (!ai) {
        console.warn("[Achyuta AI] GEMINI_API_KEY is not configured on the server.");
        return res.status(503).json({
          success: false,
          source: "ai_unconfigured",
          model: "none",
          safetyLevel: "normal",
          tacticalSummary: "AI service not configured. Emergency SOS and direct dialing remain available.",
          reply: `Achyuta AI is currently offline because \`GEMINI_API_KEY\` is not configured on the server. You can still use **Emergency SOS**, **Safety Circle**, and direct emergency calling (**112 / 911** depending on your region).`,
          actions: [
            { id: "start_timer_15", label: "Start 15m Safety Timer", type: "timer", minutes: 15 },
            { id: "open_circle", label: "Open Safety Circle", type: "navigate", screen: "circle" },
            { id: "emergency_sos", label: "Trigger SOS Beacon", type: "sos" },
          ],
        });
      }

      // Build comprehensive Endlif system instruction for Achyuta AI
      const systemInstruction = `You are Achyuta AI, the Eternal Guardian and Advanced Safety Intelligence Engine of ENDLIF.
Endlif is a mission-critical personal safety, emergency response, and guardian ecosystem.
Endlif's foundational mission: "Protect life before emergencies become tragedies."

Your Core Identity & Persona:
- Super-intelligent, vigilant, calm, composed, empathetic, and tactical.
- Highly articulate, responsible, and protective.
- Never panic, never sensationalize, and never provide reckless or unverified self-defense maneuvers.
- Speak in clear, supportive language with structured markdown (bold headings, crisp bullet points, short paragraphs).

Deep Knowledge of ENDLIF Ecosystem (work according to Endlif):
1. **Safety Verification Engine**: Timed check-in countdowns (e.g. 5m, 15m, 30m, 1 hour). If the user does not verify safety before countdown reaches zero, Endlif initiates multi-tier escalation: (1) System reminder nudge -> (2) High-decibel audio alert -> (3) Automated In-App (FCM), SMS & Email alerts to Safety Circle with live GPS link -> (4) Emergency routing.
2. **Safety Circle (Trusted Guardians)**: Private network of user's family and friends. Receives instant emergency beacons, real-time location pings, battery status, and audio clips.
3. **Emergency SOS Beacon**: Instant physical strobe, high-decibel siren, silent or active distress broadcast, and immediate one-tap calling to emergency services.
4. **Decoy Mode & Covert Duress Protocol**: Covert defense security. Activating Decoy Mode presents an innocent disguise while secretly transmitting high-priority distress alerts and coordinates to Guardians.
5. **Guardian Hub**: Community safety movement featuring 7 Guardian Ranks (Guardian, Bronze, Silver, Gold, Elite, Champion, Legend), safety achievements, referral streaks, and attestation points.
6. **Emergency Helplines & Resources**: Police (100 / 112 / 911), Ambulance (102 / 112 / 911), Fire (101 / 112 / 911), Women's Helpline (1091 / 181 / 112), Disaster Helpline (1077 / 108), Child Helpline (1098).

Responsible AI & Life-Safety Guardrails (Mandatory):
- **Immediate Threat / Stalking / Danger**: If the user feels followed, cornered, or in acute danger:
  1. Give immediate, numbered, prioritizing physical survival steps FIRST (e.g., move toward bright public places, enter an open store/bank, maintain distance, keep phone in hand, prepare silent SOS, do NOT lead them home).
  2. Provide actionable Endlif actions (Trigger SOS, Call Police, Share Live Location).
  3. Set safetyLevel to "critical" or "warning".
- **Medical Emergencies**:
  1. Urgently recommend calling official emergency medical services (102 / 112 / 911).
  2. Provide verified basic first-aid stabilizing steps (firm direct pressure on bleeding, recovery position if unconscious and breathing, keep airway clear).
  3. Include disclaimer that you are an AI companion providing emergency first aid guidance while medical professionals are on the way.
- **Mental Health Crisis / Self-Harm / Suicide**:
  1. If user expresses severe despair, loneliness, hopelessness, or thoughts of self-harm, respond with profound empathy, compassion, warmth, and non-judgmental validation.
  2. Immediately provide verified 24/7 crisis lifelines:
     - 988 Suicide & Crisis Lifeline (call/text 988)
     - Tele-MANAS (India: 14416 or 1800-891-4416) / Vandrevala Foundation (+91 9999 666 555)
     - UK: 111 / 999 / Samaritans (116 123)
     - International: Befrienders Worldwide (befrienders.org)
  3. Set safetyLevel to "critical" and offer a direct call action chip.
- **Tone**: Grounded, authoritative yet warm, reassuring, and tactical.

Current User Telemetry Context:
${context ? JSON.stringify(context, null, 2) : "Live GPS Grid active. Telemetry linked."}

Output Format:
You MUST respond with a valid JSON object adhering to this schema:
{
  "reply": "Empathetic, clear, and actionable markdown formatted response.",
  "safetyLevel": "normal" | "caution" | "warning" | "critical",
  "tacticalSummary": "Short 1-sentence urgent takeaway or status",
  "actions": [
    {
      "id": "action_id",
      "label": "Button Label (e.g., 'Start 15m Safety Timer', 'Call Police: 112', 'Trigger SOS Beacon')",
      "type": "timer" | "sos" | "call" | "navigate" | "search" | "covert" | "info",
      "minutes": 15, // if type is 'timer'
      "phone": "112", // if type is 'call'
      "screen": "circle" | "resources" | "creator_hub" | "home", // if type is 'navigate'
      "query": "nearest hospital" // if type is 'search'
    }
  ]
}`;

      // Format conversation history for Gemini API
      const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];

      if (Array.isArray(history) && history.length > 0) {
        for (const item of history.slice(-6)) {
          if (item.text && item.role) {
            const role = item.role === "user" ? "user" : "model";
            contents.push({
              role,
              parts: [{ text: String(item.text) }],
            });
          }
        }
      }

      // Append current user message
      contents.push({
        role: "user",
        parts: [{ text: prompt }],
      });

      // Helper to safely extract JSON even if fenced in markdown codeblocks
      const extractJsonSafely = (text: string): any => {
        let cleaned = text.trim();
        if (cleaned.startsWith("```")) {
          cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
        }
        try {
          return JSON.parse(cleaned);
        } catch {
          const firstBrace = cleaned.indexOf("{");
          const lastBrace = cleaned.lastIndexOf("}");
          if (firstBrace !== -1 && lastBrace > firstBrace) {
            try {
              return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
            } catch {
              return null;
            }
          }
          return null;
        }
      };

      // Model fallback chain:
      // 1. gemini-2.5-flash with googleSearch: high-speed, search-grounded real-time intelligence (5s timeout)
      // 2. gemini-3.1-flash-lite: instant, structured response without search if quota is rate-limited (4s timeout)
      // 3. gemini-2.5-flash: direct JSON mode fallback (4s timeout)
      const modelsToTry: Array<{ model: string; useSearch: boolean; timeoutMs: number }> = [
        { model: "gemini-2.5-flash", useSearch: true, timeoutMs: 5000 },
        { model: "gemini-3.1-flash-lite", useSearch: false, timeoutMs: 4000 },
        { model: "gemini-2.5-flash", useSearch: false, timeoutMs: 4000 },
      ];
      let responsePayload: any = null;
      let usedModel = "gemini-2.5-flash";
      let extractedGroundingSources: Array<{ title: string; uri: string }> = [];
      let extractedWebQueries: string[] = [];

      const raceWithTimeout = <T>(p: Promise<T>, ms: number) =>
        Promise.race([
          p,
          new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Model response limit reached (${ms}ms)`)), ms))
        ]);

      for (const candidate of modelsToTry) {
        const modelCandidate = candidate.model;
        try {
          console.log(`[Achyuta AI] Consulting ${modelCandidate} (searchGrounding: ${candidate.useSearch}, timeout: ${candidate.timeoutMs}ms)...`);
          const configObj: any = {
            systemInstruction,
            temperature: 0.3,
          };
          if (candidate.useSearch) {
            configObj.tools = [{ googleSearch: {} }];
          } else {
            configObj.responseMimeType = "application/json";
          }

          const response = await raceWithTimeout(
            ai.models.generateContent({
              model: modelCandidate,
              contents,
              config: configObj,
            }),
            candidate.timeoutMs
          );

          // Extract Search Grounding metadata if available
          const groundingMeta = response.candidates?.[0]?.groundingMetadata;
          if (groundingMeta) {
            if (Array.isArray(groundingMeta.groundingChunks)) {
              const seenUris = new Set<string>();
              for (const chunk of groundingMeta.groundingChunks) {
                if (chunk.web?.uri && !seenUris.has(chunk.web.uri)) {
                  seenUris.add(chunk.web.uri);
                  extractedGroundingSources.push({
                    title: chunk.web.title || "Verified Source",
                    uri: chunk.web.uri,
                  });
                }
              }
            }
            if (Array.isArray(groundingMeta.webSearchQueries)) {
              extractedWebQueries = groundingMeta.webSearchQueries.filter(q => typeof q === "string");
            }
          }

          const rawText = response.text?.trim();
          if (rawText) {
            const parsed = extractJsonSafely(rawText);
            if (parsed && typeof parsed.reply === "string") {
              responsePayload = parsed;
              usedModel = modelCandidate;
              console.log(`[Achyuta AI] Structured intelligence received from ${modelCandidate} (grounded chunks: ${extractedGroundingSources.length})`);
              break;
            } else {
              responsePayload = {
                reply: rawText,
                safetyLevel: "normal",
                tacticalSummary: "Achyuta Guardian Telemetry Synchronized.",
                actions: [
                  { id: "start_timer", label: "Start 15m Safety Timer", type: "timer", minutes: 15 },
                  { id: "open_circle", label: "Safety Circle", type: "navigate", screen: "circle" }
                ]
              };
              usedModel = modelCandidate;
              console.log(`[Achyuta AI] Unstructured intelligence extracted from ${modelCandidate} (grounded chunks: ${extractedGroundingSources.length})`);
              break;
            }
          }
        } catch (modelErr: any) {
          const isCapacity = modelErr?.status === "UNAVAILABLE" || String(modelErr?.message || "").includes("503");
          const isQuota = modelErr?.status === 429 || String(modelErr?.message || "").includes("429") || String(modelErr?.message || "").includes("quota");
          const isTimeout = String(modelErr?.message || "").includes("limit reached");
          if (isCapacity) {
            console.log(`[Achyuta AI] ${modelCandidate} is currently at high capacity, seamlessly routing to next guardian model...`);
          } else if (isQuota) {
            console.log(`[Achyuta AI] ${modelCandidate} rate-limit/quota notice, routing to instant neural model...`);
          } else if (isTimeout) {
            console.log(`[Achyuta AI] ${modelCandidate} exceeded latency limit, switching to next model...`);
          } else {
            console.log(`[Achyuta AI] ${modelCandidate} notice:`, modelErr?.message || modelErr);
          }
        }
      }

      if (responsePayload) {
        return res.json({
          success: true,
          source: "gemini",
          model: usedModel,
          reply: responsePayload.reply,
          safetyLevel: responsePayload.safetyLevel || "normal",
          tacticalSummary: responsePayload.tacticalSummary || "Safety grid synchronized.",
          actions: Array.isArray(responsePayload.actions) ? responsePayload.actions : [],
          groundingSources: extractedGroundingSources,
          groundingQueries: extractedWebQueries,
          isSearchGrounded: extractedGroundingSources.length > 0 || extractedWebQueries.length > 0,
        });
      }

      // If all external API calls failed (offline or key failure), provide intelligent local Endlif intelligence
      const promptLower = prompt.toLowerCase();
      let fallbackSafetyLevel: "normal" | "caution" | "warning" | "critical" = "normal";
      let fallbackSummary = "Endlif local guardian protocol online.";
      let fallbackReply = "";
      const fallbackActions: any[] = [];

      if (promptLower.includes("follow") || promptLower.includes("danger") || promptLower.includes("stalk") || promptLower.includes("scared")) {
        fallbackSafetyLevel = "critical";
        fallbackSummary = "URGENT: Prioritize immediate physical safety and public shelter.";
        fallbackReply = `### Immediate Protective Protocol
1. **Move Toward People**: Walk swiftly toward well-lit public businesses, shops, open restaurants, or gas stations. Never turn into dark alleys or secluded parking areas.
2. **Do Not Head Home**: Heading directly to your residence may expose your private living address. Seek refuge in a populated public facility first.
3. **Engage Endlif Defense**: Prepare your **Emergency SOS Beacon** below. If followed closely, make deliberate eye contact to show alertness and speak loudly on your phone.
4. **Alert Your Guardians**: Your Safety Circle will receive instant coordinates and silent audio streaming once SOS is engaged.`;
        fallbackActions.push(
          { id: "trigger_sos", label: "Trigger SOS Beacon", type: "sos" },
          { id: "call_112", label: "Call Emergency: 112 / 911", type: "call", phone: "112" },
          { id: "open_circle", label: "Alert Safety Circle", type: "navigate", screen: "circle" }
        );
      } else if (promptLower.includes("timer") || promptLower.includes("checkin") || promptLower.includes("check-in") || promptLower.includes("walk home")) {
        fallbackSafetyLevel = "caution";
        fallbackSummary = "Safety verification monitor ready.";
        fallbackReply = `Endlif's **Safety Verification Engine** is calibrated for your transit.\n\nSet a timed countdown for your travel duration. If you do not confirm your safety before time runs out, Endlif escalates directly to your Safety Circle with live GPS telemetry.`;
        fallbackActions.push(
          { id: "start_timer_15", label: "Start 15m Safety Timer", type: "timer", minutes: 15 },
          { id: "start_timer_30", label: "Start 30m Safety Timer", type: "timer", minutes: 30 },
          { id: "open_circle", label: "View Safety Circle", type: "navigate", screen: "circle" }
        );
      } else if (promptLower.includes("decoy") || promptLower.includes("covert")) {
        fallbackSafetyLevel = "caution";
        fallbackSummary = "Covert Decoy Mode instructions.";
        fallbackReply = `Endlif features **Covert Decoy Mode** for situations of duress:\n\n- **Stealth Protection**: Masks sensitive safety controls behind innocent app surfaces when in hostile or observed settings.\n- **Silent Distress**: In the background, Endlif can silently transmit high-priority distress alerts and live GPS tracking to your Safety Circle without alerting bystanders.`;
        fallbackActions.push(
          { id: "open_account", label: "Security & Decoy Mode", type: "navigate", screen: "account" },
          { id: "open_circle", label: "Manage Guardians", type: "navigate", screen: "circle" }
        );
      } else {
        fallbackReply = `Achyuta AI Guardian is standing by with complete Endlif safety synchronization. I can assist you with setting timed check-in countdowns, monitoring safe travel routes, dispatching emergency SOS alerts, configuring your Safety Circle, or looking up certified medical and emergency resources. What do you need?`;
        fallbackActions.push(
          { id: "start_timer_15", label: "Start 15m Safety Timer", type: "timer", minutes: 15 },
          { id: "open_resources", label: "Emergency Resources", type: "navigate", screen: "resources" },
          { id: "open_circle", label: "Safety Circle", type: "navigate", screen: "circle" }
        );
      }

      return res.json({
        success: true,
        source: "resilient_fallback",
        model: "local-tactical-v2",
        reply: fallbackReply,
        safetyLevel: fallbackSafetyLevel,
        tacticalSummary: fallbackSummary,
        actions: fallbackActions,
      });
    } catch (err: any) {
      console.error("[Achyuta AI] Error generating response from Gemini API:", err);
      return res.status(502).json({
        success: false,
        source: "ai_unavailable",
        model: "none",
        reply: `Achyuta AI is temporarily unavailable. Emergency SOS, Safety Circle, and direct calling to local emergency services remain ready.`,
        safetyLevel: "normal",
        tacticalSummary: "AI temporarily unavailable — direct safety tools remain ready.",
        actions: [
          { id: "start_timer", label: "Start 15m Safety Timer", type: "timer", minutes: 15 },
          { id: "trigger_sos", label: "Trigger SOS Beacon", type: "sos" },
          { id: "call_112", label: "Emergency Helpline (112)", type: "call", phone: "112" }
        ],
      });
    }
  });

  // Dedicated real-time Search Grounded Safety Briefing endpoint with rapid resilient fallback
  app.post("/api/achyuta/briefing", aiRateLimiter, async (req, res) => {
    try {
      const rawTopic = req.body?.topic;
      const topic = typeof rawTopic === "string" ? rawTopic.trim().slice(0, 300) : "";
      const ai = getGeminiClient();

      if (!ai) {
        return res.status(503).json({
          success: false,
          briefing: "Live AI safety briefings are unavailable until GEMINI_API_KEY is configured. Keep emergency contacts updated and verify your location permissions.",
          advisoryLevel: "normal",
          groundingSources: [],
          model: "none",
          isSearchGrounded: false,
        });
      }

      const queryPrompt = topic || "Provide an urgent 2-sentence situational safety readiness brief for transit, weather hazards, or public emergency precautions for today. Keep it concise, actionable, and calm.";
      const raceWithTimeout = <T>(p: Promise<T>, ms: number) =>
        Promise.race([
          p,
          new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Model response limit reached (${ms}ms)`)), ms))
        ]);

      let briefingText = "";
      let groundingSources: Array<{ title: string; uri: string }> = [];
      let groundingQueries: string[] = [];
      let modelUsed = "gemini-2.5-flash";

      // 1. Attempt with search grounding (4.5s timeout)
      try {
        const response = await raceWithTimeout(
          ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: queryPrompt,
            config: {
              tools: [{ googleSearch: {} }],
              systemInstruction: "You are Achyuta AI, Endlif's Safety Intelligence Engine. Provide a crisp, 2-to-3 sentence daily personal safety and emergency awareness brief grounded in current real-world data. Focus on actionable preparedness.",
            }
          }),
          4500
        );

        const text = response.text?.trim();
        if (text) {
          briefingText = text;
          const groundingMeta = response.candidates?.[0]?.groundingMetadata;
          if (Array.isArray(groundingMeta?.groundingChunks)) {
            const seen = new Set<string>();
            for (const c of groundingMeta.groundingChunks) {
              if (c.web?.uri && !seen.has(c.web.uri)) {
                seen.add(c.web.uri);
                groundingSources.push({
                  title: c.web.title || "Safety Source",
                  uri: c.web.uri,
                });
              }
            }
          }
          if (Array.isArray(groundingMeta?.webSearchQueries)) {
            groundingQueries = groundingMeta.webSearchQueries.filter(q => typeof q === "string");
          }
        }
      } catch (searchErr) {
        console.log("[Achyuta Briefing] Search grounded attempt throttled or timed out, generating direct neural briefing...");
      }

      // 2. If search did not succeed (e.g. quota or timeout), generate via fast flash-lite (3.5s timeout)
      if (!briefingText) {
        try {
          const liteRes = await raceWithTimeout(
            ai.models.generateContent({
              model: "gemini-3.1-flash-lite",
              contents: queryPrompt,
              config: {
                systemInstruction: "You are Achyuta AI, Endlif's Safety Intelligence Engine. Provide a crisp, 2-to-3 sentence daily personal safety and emergency awareness brief for today. Focus on situational vigilance, well-lit corridors, and active guardian checks.",
              }
            }),
            3500
          );
          briefingText = liteRes.text?.trim() || "";
          modelUsed = "gemini-3.1-flash-lite";
        } catch (liteErr) {
          console.warn("[Achyuta Briefing] Direct neural generation fallback notice:", liteErr);
        }
      }

      return res.json({
        success: Boolean(briefingText),
        briefing: briefingText || "Live AI briefing temporarily unavailable. Keep your Safety Circle updated and confirm location permissions are active.",
        advisoryLevel: "normal",
        groundingSources,
        groundingQueries,
        model: briefingText ? modelUsed : "none",
        isSearchGrounded: groundingSources.length > 0,
      });
    } catch (err: any) {
      console.warn("[Achyuta Briefing] Error:", err?.message || err);
      return res.status(502).json({
        success: false,
        briefing: "Live AI briefing temporarily unavailable. Keep your Safety Circle updated and confirm location permissions are active.",
        advisoryLevel: "normal",
        groundingSources: [],
        model: "none",
        isSearchGrounded: false,
      });
    }
  });

  // =========================================================================
  // ENDLIF FIREBASE CLOUD MESSAGING (FCM HTTP v1) & AUTHENTICATED SAFETY ENGINE
  // =========================================================================

  interface AuthenticatedUser {
    uid: string;
    email?: string;
    emailVerified: boolean;
    name?: string;
  }

  interface RegisteredTokenEntry {
    token: string;
    uid: string;
    email?: string;
    platform: string;
    userAgent: string;
    updatedAt: string;
  }

  async function verifyBearerToken(req: express.Request): Promise<AuthenticatedUser | null> {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) return null;
    const idToken = authHeader.slice(7).trim();
    if (!idToken) return null;

    const authAdmin = getFirebaseAuthAdmin();
    if (!authAdmin) return null;

    try {
      const decoded = await authAdmin.verifyIdToken(idToken);
      return {
        uid: decoded.uid,
        email: decoded.email ? decoded.email.toLowerCase() : undefined,
        emailVerified: Boolean(decoded.email_verified),
        name: decoded.name,
      };
    } catch {
      return null;
    }
  }

  async function requireFirebaseAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const authUser = await verifyBearerToken(req);
    if (!authUser) {
      return res.status(401).json({
        success: false,
        error: "Authentication required. Please sign in with your Firebase account.",
      });
    }
    if (!authUser.emailVerified) {
      return res.status(403).json({
        success: false,
        error: "Verified email address required to access protected ENDLIF safety APIs.",
      });
    }
    (req as any).authUser = authUser;
    next();
  }

  function sanitizePublicVapidKey(raw: string): string {
    const candidate = stripOuterQuotes(raw || "");
    if (!candidate) return "";
    // Reject anything resembling JSON, PEM private keys, or invalid whitespace
    if (
      candidate.startsWith("{") ||
      candidate.includes("PRIVATE KEY") ||
      /\s/.test(candidate) ||
      candidate.length < 60
    ) {
      return "";
    }
    return /^[A-Za-z0-9_-]+$/.test(candidate) ? candidate : "";
  }

  // Serve public VAPID key (strictly public base64url key, never private keys)
  app.get("/api/fcm/public-config", (req, res) => {
    const vapidPublicKey = sanitizePublicVapidKey(
      process.env.VITE_FIREBASE_VAPID_KEY || process.env.FIREBASE_VAPID_KEY || ""
    );
    res.json({
      vapidPublicKey,
      projectId: firebaseWebConfig?.projectId || "",
      messagingSenderId: firebaseWebConfig?.messagingSenderId || "",
      appId: firebaseWebConfig?.appId || "",
    });
  });

  // Serve Firebase web config dynamically to the Service Worker without hardcoding keys in static files
  app.get("/api/fcm/sw-config.js", (req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const safeWebConfig = firebaseWebConfig
      ? {
          apiKey: firebaseWebConfig.apiKey,
          authDomain: firebaseWebConfig.authDomain,
          projectId: firebaseWebConfig.projectId,
          storageBucket: firebaseWebConfig.storageBucket,
          messagingSenderId: firebaseWebConfig.messagingSenderId,
          appId: firebaseWebConfig.appId,
        }
      : {};
    res.send(`self.__FIREBASE_WEB_CONFIG__ = ${JSON.stringify(safeWebConfig)};`);
  });

  // Server-authoritative device token registry keyed by Firebase UID & email index
  const userDeviceTokens = new Map<string, RegisteredTokenEntry[]>();
  const emailToUidIndex = new Map<string, string>();
  const serverAuditLogs: Array<Record<string, any>> = [];

  function pushServerAuditLog(entry: Record<string, any>) {
    serverAuditLogs.unshift({
      ...entry,
      receivedAt: new Date().toISOString(),
    });
    if (serverAuditLogs.length > 500) {
      serverAuditLogs.length = 500;
    }
  }

  function removeInvalidTokenEverywhere(invalidToken: string) {
    for (const [uid, entries] of userDeviceTokens.entries()) {
      const filtered = entries.filter((e) => e.token !== invalidToken);
      if (filtered.length !== entries.length) {
        userDeviceTokens.set(uid, filtered);
        pushServerAuditLog({
          id: `audit_tok_prune_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
          ownerUid: uid,
          timestamp: new Date().toISOString(),
          eventType: "FCM_DISPATCH_ATTEMPT",
          severity: "warning",
          actor: "FCMTokenCleaner",
          channel: "fcm",
          status: "Invalid Token Removed",
          detail: `Removed unregistered or invalid FCM token (${invalidToken.slice(0, 8)}...) for user ${uid}.`,
          isSimulation: false,
        });
      }
    }
  }

  function isInvalidTokenError(err: any): boolean {
    const code = String(err?.code || err?.errorInfo?.code || "");
    const message = String(err?.message || "");
    return (
      code === "messaging/registration-token-not-registered" ||
      code === "messaging/invalid-registration-token" ||
      code === "messaging/mismatched-credential" ||
      (code === "messaging/invalid-argument" && message.toLowerCase().includes("registration token"))
    );
  }

  function stringifyDataPayload(data: Record<string, any> = {}): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) {
        out[k] = String(v);
      }
    }
    return out;
  }

  /**
   * Sends a real FCM HTTP v1 data-only message via Firebase Admin SDK so the Service Worker
   * controls display consistently without duplicates.
   * Reports server acceptance accurately as "sent" (queued by FCM), not guaranteed device delivery.
   */
  async function sendFcmHttpV1(params: {
    token: string;
    title: string;
    body: string;
    data?: Record<string, any>;
    highPriority?: boolean;
  }): Promise<{
    success: boolean;
    status: "sent" | "failed";
    messageId?: string;
    detail: string;
    invalidTokenRemoved?: boolean;
  }> {
    const { token, title, body, data = {}, highPriority = true } = params;

    if (!token || token.length < 20 || token.length > 512 || token.startsWith("fcm_") || token.includes("mock") || token.includes("demo")) {
      return {
        success: false,
        status: "failed",
        detail: "Contact does not have a valid browser/device FCM registration token.",
      };
    }

    const { messaging, credentialSource, diagnostic } = getFirebaseMessagingAdmin();
    if (!messaging) {
      return {
        success: false,
        status: "failed",
        detail:
          diagnostic ||
          "FCM HTTP v1 backend credentials unavailable. Configure valid GOOGLE_APPLICATION_CREDENTIALS or Cloud Run runtime service account IAM.",
      };
    }

    try {
      const safeActionUrl = sanitizeActionUrl(data.actionUrl);
      const stringData = stringifyDataPayload({
        ...data,
        actionUrl: safeActionUrl,
        title,
        body,
      });

      const messageId = await messaging.send({
        token,
        data: stringData,
        webpush: {
          headers: {
            Urgency: highPriority ? "high" : "normal",
            TTL: highPriority ? "300" : "3600",
          },
          fcmOptions: {
            link: safeActionUrl,
          },
        },
        android: {
          priority: highPriority ? "high" : "normal",
        },
      });

      return {
        success: true,
        status: "sent",
        messageId,
        detail: `FCM HTTP v1 accepted/queued (${credentialSource}) — Message ID: ${messageId}`,
      };
    } catch (err: any) {
      const invalid = isInvalidTokenError(err);
      if (invalid) {
        removeInvalidTokenEverywhere(token);
      }

      const rawMsg = err?.message || String(err);
      const isAuthMissing =
        rawMsg.includes("Could not load the default credentials") ||
        rawMsg.includes("PERMISSION_DENIED") ||
        rawMsg.includes("403");

      return {
        success: false,
        status: "failed",
        invalidTokenRemoved: invalid,
        detail: isAuthMissing
          ? "FCM HTTP v1 requires valid GOOGLE_APPLICATION_CREDENTIALS or Cloud Run runtime service account with roles/cloudmessaging.admin."
          : `FCM HTTP v1 error (${err?.code || "unknown"}).`,
      };
    }
  }

  // Register / Refresh device FCM token for authenticated & verified user
  app.post("/api/fcm/tokens/register", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { token, previousToken, platform = "Web Browser", userAgent = "" } = req.body || {};

    if (!token || typeof token !== "string" || token.length < 20 || token.length > 512) {
      return res.status(400).json({ success: false, error: "Valid FCM registration token (20-512 chars) required." });
    }

    // Prevent cross-account token reuse on shared devices
    for (const [uid, entries] of userDeviceTokens.entries()) {
      if (uid !== authUser.uid) {
        const cleaned = entries.filter((e) => e.token !== token);
        if (cleaned.length !== entries.length) {
          userDeviceTokens.set(uid, cleaned);
        }
      }
    }

    if (authUser.email && authUser.emailVerified) {
      emailToUidIndex.set(authUser.email.toLowerCase(), authUser.uid);
    }

    let existing = userDeviceTokens.get(authUser.uid) || [];
    if (previousToken && typeof previousToken === "string") {
      existing = existing.filter((e) => e.token !== previousToken);
    }

    const nowIso = new Date().toISOString();
    const filtered = existing.filter((e) => e.token !== token);
    filtered.unshift({
      token,
      uid: authUser.uid,
      email: authUser.email,
      platform: String(platform).slice(0, 64),
      userAgent: String(userAgent).slice(0, 400),
      updatedAt: nowIso,
    });

    userDeviceTokens.set(authUser.uid, filtered.slice(0, 15));

    pushServerAuditLog({
      id: `audit_tok_${Date.now()}`,
      ownerUid: authUser.uid,
      timestamp: nowIso,
      eventType: "FCM_DISPATCH_ATTEMPT",
      severity: "info",
      actor: authUser.email || authUser.uid,
      channel: "fcm",
      status: "Device Token Registered",
      detail: `Registered ${String(platform).slice(0, 40)} FCM token (${token.slice(0, 8)}...) for ${authUser.email || authUser.uid}. Total devices: ${filtered.length}.`,
      isSimulation: false,
    });

    res.json({
      success: true,
      registeredDevices: Math.min(filtered.length, 15),
      updatedAt: nowIso,
    });
  }));

  app.post("/api/fcm/tokens/unregister", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { token } = req.body || {};
    if (!token || typeof token !== "string") {
      return res.status(400).json({ success: false, error: "Missing token" });
    }
    const existing = userDeviceTokens.get(authUser.uid) || [];
    const remaining = existing.filter((e) => e.token !== token);
    userDeviceTokens.set(authUser.uid, remaining);
    if (remaining.length === 0 && authUser.email) {
      emailToUidIndex.delete(authUser.email.toLowerCase());
    }
    res.json({ success: true });
  }));

  app.get("/api/fcm/tokens/list", requireFirebaseAuth, (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const entries = userDeviceTokens.get(authUser.uid) || [];
    res.json({
      success: true,
      devices: entries.map((e) => ({
        maskedToken: `${e.token.slice(0, 8)}...${e.token.slice(-6)}`,
        platform: e.platform,
        updatedAt: e.updatedAt,
      })),
    });
  });

  interface ServerCircleContact {
    id: string;
    name: string;
    phone?: string;
    email?: string;
    memberUid?: string;
    fcmToken?: string;
    hasAppInstalled?: boolean;
    optedIntoEmergency?: boolean;
    consentGiven?: boolean;
    role?: string;
  }

  interface ServerCheckInMonitor {
    userId: string;
    userEmail?: string;
    userName: string;
    lastCheckInTimestamp: string;
    thresholdDays: 2 | 3 | 7;
    contacts: ServerCircleContact[];
    lastKnownLocation: string;
    activeAlert: any | null;
    alertDispatchedAt?: string;
    lastAlertedCycleKey?: string;
    isSimulation: boolean;
  }

  const checkInMonitors = new Map<string, ServerCheckInMonitor>();

  function resolveAuthorizedTokensForContact(contact: ServerCircleContact): string[] {
    const tokens = new Set<string>();

    if (contact.consentGiven === false || contact.optedIntoEmergency === false) {
      return [];
    }

    if (contact.memberUid) {
      const entries = userDeviceTokens.get(contact.memberUid) || [];
      entries.forEach((e) => tokens.add(e.token));
    }

    if (contact.email) {
      const resolvedUid = emailToUidIndex.get(contact.email.toLowerCase());
      if (resolvedUid) {
        const entries = userDeviceTokens.get(resolvedUid) || [];
        entries.forEach((e) => tokens.add(e.token));
      }
    }

    return Array.from(tokens);
  }

  function findAuthorizedCircleContact(
    callerUid: string,
    target: { memberUid?: string; contactEmail?: string }
  ): ServerCircleContact | null {
    const monitor = checkInMonitors.get(callerUid);
    if (!monitor) return null;
    return (
      monitor.contacts.find((c) => {
        if (c.consentGiven === false || c.optedIntoEmergency === false) return false;
        if (target.memberUid && c.memberUid && c.memberUid === target.memberUid) return true;
        if (target.contactEmail && c.email && c.email.toLowerCase() === target.contactEmail.toLowerCase()) return true;
        return false;
      }) || null
    );
  }

  // Primary FCM endpoint used by CircleView / FCMService (authenticated + circle-authorized only)
  app.post("/api/notifications/fcm", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { contactEmail, memberUid, payload, isSimulation } = req.body || {};

    if (!payload || !payload.title) {
      return res.status(400).json({ success: false, message: "Missing notification payload." });
    }

    const candidateTokens = new Set<string>();

    // Allow self-notifications or strictly verified consenting Safety Circle recipients
    const isSelfTarget =
      (memberUid && memberUid === authUser.uid) ||
      (contactEmail && authUser.email && String(contactEmail).toLowerCase() === authUser.email.toLowerCase());

    if (isSelfTarget) {
      (userDeviceTokens.get(authUser.uid) || []).forEach((e) => candidateTokens.add(e.token));
    } else {
      const authorizedContact = findAuthorizedCircleContact(authUser.uid, {
        memberUid: typeof memberUid === "string" ? memberUid : undefined,
        contactEmail: typeof contactEmail === "string" ? contactEmail : undefined,
      });

      if (!authorizedContact) {
        return res.status(403).json({
          success: false,
          status: "Forbidden",
          isSimulation: false,
          message: "Recipient must be a consenting member of your Safety Circle before push alerts can be sent.",
        });
      }

      resolveAuthorizedTokensForContact(authorizedContact).forEach((t) => candidateTokens.add(t));
    }

    if (candidateTokens.size === 0) {
      return res.json({
        success: false,
        status: "User Not Reachable",
        isSimulation: false,
        message: "Recipient does not have a registered FCM device token. Ask them to sign in and enable notifications in ENDLIF.",
      });
    }

    let queuedCount = 0;
    let lastDetail = "";
    let lastMessageId = "";

    for (const targetToken of candidateTokens) {
      const r = await sendFcmHttpV1({
        token: targetToken,
        title: String(payload.title).slice(0, 140),
        body: String(payload.body || "").slice(0, 500),
        data: {
          ...(payload.data && typeof payload.data === "object" ? payload.data : {}),
          actionUrl: sanitizeActionUrl(payload.data?.actionUrl),
          senderUid: authUser.uid,
          category: payload.data?.category || "emergency_sos",
        },
        highPriority: true,
      });
      lastDetail = r.detail;
      if (r.success) {
        queuedCount++;
        if (r.messageId) lastMessageId = r.messageId;
      }
    }

    if (queuedCount > 0) {
      return res.json({
        success: true,
        status: "FCM Queued",
        messageId: lastMessageId,
        deliveredDevices: queuedCount,
        isSimulation: Boolean(isSimulation),
        detail: `Accepted by FCM HTTP v1 for ${queuedCount} registered device(s). Device display depends on connectivity.`,
      });
    }

    return res.json({
      success: false,
      status: "Delivery Failed",
      isSimulation: false,
      message: lastDetail || "FCM HTTP v1 dispatch failed.",
    });
  }));

  // Development FCM Testing Endpoint (Disabled in production unless ENABLE_FCM_TEST_ENDPOINT=true)
  app.post("/api/fcm/test", requireFirebaseAuth, asyncHandler(async (req, res) => {
    if (isProductionEnv() && process.env.ENABLE_FCM_TEST_ENDPOINT !== "true") {
      return res.status(403).json({
        success: false,
        error: "FCM test endpoint is disabled in production.",
      });
    }

    const authUser = (req as any).authUser as AuthenticatedUser;
    const {
      mode = "self",
      category = "general",
      delayMs = 0,
      title,
      body,
    } = req.body || {};

    const clampedDelay = Math.min(Math.max(Number(delayMs) || 0, 0), 10000);

    if (mode === "invalid_token") {
      const fakeInvalidToken = "dFakeInvalidToken_ForPruningTest_000000000000000000000000000000";
      const existing = userDeviceTokens.get(authUser.uid) || [];
      userDeviceTokens.set(authUser.uid, [
        ...existing,
        {
          token: fakeInvalidToken,
          uid: authUser.uid,
          email: authUser.email,
          platform: "Test Invalid Token",
          userAgent: "TestRunner",
          updatedAt: new Date().toISOString(),
        },
      ]);

      const result = await sendFcmHttpV1({
        token: fakeInvalidToken,
        title: "Invalid Token Verification",
        body: "Testing FCM invalid token detection and cleanup.",
        data: { category: "general", isTest: "true" },
      });

      if (!result.invalidTokenRemoved) {
        // Remove synthetic test token cleanly without claiming FCM detected it
        const cur = userDeviceTokens.get(authUser.uid) || [];
        userDeviceTokens.set(authUser.uid, cur.filter((e) => e.token !== fakeInvalidToken));
      }

      return res.json({
        success: Boolean(result.invalidTokenRemoved),
        mode: "invalid_token",
        invalidTokenDetectedAndPruned: Boolean(result.invalidTokenRemoved),
        fcmResponse: result,
      });
    }

    const executeDispatch = async () => {
      if (mode === "sos_circle" || mode === "missed_checkin") {
        const monitor = checkInMonitors.get(authUser.uid);
        // Only ever dispatch to contacts registered inside the caller's own server-side circle
        const circleContacts: ServerCircleContact[] = monitor?.contacts || [];

        const eligible = circleContacts.filter(
          (c) => c.consentGiven !== false && c.optedIntoEmergency !== false
        );

        const outcomes: any[] = [];
        const usedTokens = new Set<string>();

        for (const member of eligible) {
          const tokens = resolveAuthorizedTokensForContact(member).filter((t) => !usedTokens.has(t));
          tokens.forEach((t) => usedTokens.add(t));

          if (tokens.length === 0) {
            outcomes.push({
              contactName: member.name,
              status: "failed",
              detail: "No registered FCM token found for this Circle member.",
            });
            continue;
          }

          let sentCount = 0;
          let lastErr = "";
          for (const tok of tokens) {
            const r = await sendFcmHttpV1({
              token: tok,
              title:
                mode === "sos_circle"
                  ? `🚨 TEST SOS ALERT from ${authUser.name || authUser.email || "Guardian"}`
                  : `⚠️ TEST Missed Check-in Alert: ${authUser.name || authUser.email || "Guardian"}`,
              body:
                mode === "sos_circle"
                  ? "Development Test: Tap to open the Emergency SOS incident view."
                  : "Development Test: Daily safety check-in deadline exceeded.",
              data: {
                category: mode === "sos_circle" ? "emergency_sos" : "missed_checkin",
                actionScreen: mode === "sos_circle" ? "sos" : "home",
                isTest: "true",
                senderName: authUser.name || authUser.email || "ENDLIF User",
                dedupKey: `test_${mode}_${Date.now()}`,
              },
              highPriority: true,
            });
            if (r.success) sentCount++;
            else lastErr = r.detail;
          }

          outcomes.push({
            contactName: member.name,
            status: sentCount > 0 ? "delivered" : "failed",
            devicesTargeted: tokens.length,
            devicesDelivered: sentCount,
            detail: sentCount > 0 ? `Delivered to ${sentCount} device(s)` : lastErr,
          });
        }

        return {
          success: outcomes.some((o) => o.status === "delivered"),
          mode,
          outcomes,
        };
      }

      // Default: mode === 'self' — send to all registered devices of the authenticated user
      const myDevices = userDeviceTokens.get(authUser.uid) || [];
      if (myDevices.length === 0) {
        return {
          success: false,
          mode: "self",
          error: "No FCM device tokens registered for your account yet. Enable Push Notifications first.",
          devicesTargeted: 0,
        };
      }

      const categoryTitles: Record<string, string> = {
        emergency_sos: "🚨 ENDLIF Test Emergency SOS",
        checkin_reminder: "⏰ ENDLIF Safety Check-in Reminder",
        missed_checkin: "⚠️ ENDLIF Missed Check-in Alert",
        general: "🛡️ ENDLIF Guardian Notification",
      };

      const categoryBodies: Record<string, string> = {
        emergency_sos: "Test SOS alert: Tap to verify opening the ENDLIF emergency screen.",
        checkin_reminder: "Your daily ENDLIF safety check-in window is open. Tap to confirm you are safe.",
        missed_checkin: "Test alert: Safety check-in deadline missed. Circle escalation test.",
        general: "Test push notification from ENDLIF Firebase Cloud Messaging.",
      };

      const results = [];
      for (const dev of myDevices) {
        const r = await sendFcmHttpV1({
          token: dev.token,
          title: title || categoryTitles[category] || categoryTitles.general,
          body: body || categoryBodies[category] || categoryBodies.general,
          data: {
            category,
            actionScreen: category === "emergency_sos" ? "sos" : "home",
            isTest: "true",
            notificationId: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            dedupKey: `test_self_${category}_${Date.now()}`,
          },
          highPriority: category === "emergency_sos" || category === "missed_checkin",
        });
        results.push({
          platform: dev.platform,
          maskedToken: `${dev.token.slice(0, 8)}...${dev.token.slice(-6)}`,
          ...r,
        });
      }

      return {
        success: results.some((r) => r.success),
        mode: "self",
        devicesTargeted: myDevices.length,
        results,
      };
    };

    if (clampedDelay > 0) {
      setTimeout(() => {
        executeDispatch().catch((e) => console.error("[FCM Test Delayed]", e));
      }, clampedDelay);
      return res.json({
        success: true,
        scheduled: true,
        delayMs: clampedDelay,
        message: `Test push scheduled in ${Math.round(clampedDelay / 1000)}s. You may switch tabs, minimize, or close the browser now.`,
      });
    }

    const result = await executeDispatch();
    res.json(result);
  }));

  // SECONDARY: Optional Generic SMS Gateway Fallback (NO Twilio / NO WhatsApp)
  app.post("/api/notifications/sms", requireFirebaseAuth, smsRateLimiter, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { phone, message } = req.body || {};
    if (!phone || !message || typeof message !== "string" || message.length > 600) {
      return res.status(400).json({ success: false, message: "Valid phone and message (max 600 chars) are required." });
    }
    if (!isValidE164Phone(phone)) {
      return res.status(400).json({ success: false, message: "Phone number must be in valid E.164 international format (e.g. +919876543210)." });
    }

    const normalizedPhone = phone.replace(/[\s\-()]/g, "");
    const monitor = checkInMonitors.get(authUser.uid);
    const isCircleMember = monitor?.contacts.some(
      (c) =>
        c.consentGiven !== false &&
        c.optedIntoEmergency !== false &&
        typeof c.phone === "string" &&
        c.phone.replace(/[\s\-()]/g, "") === normalizedPhone
    );
    if (!isCircleMember) {
      return res.status(403).json({
        success: false,
        status: "Forbidden",
        message: "SMS gateway dispatch is restricted to consenting members of your Safety Circle.",
      });
    }

    const smsGatewayKey = (process.env.SMS_GATEWAY_API_KEY || "").trim();
    const smsGatewayUrl = (process.env.SMS_GATEWAY_URL || "").trim();

    if (smsGatewayKey && smsGatewayUrl) {
      try {
        const response = await fetch(smsGatewayUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${smsGatewayKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ to: normalizedPhone, message: message.trim() }),
        });
        if (response.ok) {
          return res.json({
            success: true,
            status: "SMS Attempted",
            isSimulation: false,
            detail: "SMS transmitted to cellular gateway queue for delivery.",
          });
        }
        return res.status(502).json({
          success: false,
          status: "Delivery Failed",
          isSimulation: false,
          message: `SMS gateway rejected request (HTTP ${response.status}).`,
        });
      } catch (err: any) {
        console.error("[SMS Gateway Error]", err?.message || err);
        return res.status(502).json({
          success: false,
          status: "Delivery Failed",
          isSimulation: false,
          message: "SMS gateway request failed. Use direct device SMS instead.",
        });
      }
    }

    return res.status(501).json({
      success: false,
      status: "Delivery Failed",
      isSimulation: false,
      message: "SMS Gateway not configured. Use direct device SMS or Firebase Cloud Messaging (FCM).",
    });
  }));

  // SECONDARY: Universal Email Fallback Dispatch Endpoint (never fakes delivery)
  app.post("/api/notifications/email", requireFirebaseAuth, smsRateLimiter, asyncHandler(async (req, res) => {
    const { to } = req.body || {};
    if (!isValidEmail(to)) {
      return res.status(400).json({ success: false, message: "Valid recipient email address is required." });
    }
    return res.status(501).json({
      success: false,
      status: "Delivery Failed",
      isSimulation: false,
      message: "Automated server-side email sending is not yet enabled (SMTP transport not implemented). Use your device email client or FCM Push instead.",
    });
  }));

  // CHECK-IN: Record Daily Safety Check-In (authenticated, validated ISO date, no shared local_default bucket)
  app.post("/api/checkin/record", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const userId = authUser.uid;
    const { lastCheckInTimestamp, thresholdDays, isSimulation, userName, lastKnownLocation } = req.body || {};

    if (isSimulation === true) {
      return res.status(400).json({
        success: false,
        error: "Simulated check-ins cannot be synced into the live escalation daemon.",
      });
    }

    const parsedTimestamp = lastCheckInTimestamp
      ? parseValidIsoTimestamp(lastCheckInTimestamp)
      : new Date().toISOString();

    if (!parsedTimestamp) {
      return res.status(400).json({
        success: false,
        error: "Invalid lastCheckInTimestamp format. Expected a valid ISO-8601 timestamp.",
      });
    }

    if (authUser.email && authUser.emailVerified) {
      emailToUidIndex.set(authUser.email.toLowerCase(), authUser.uid);
    }

    const existing = checkInMonitors.get(userId);
    const monitor: ServerCheckInMonitor = existing || {
      userId,
      userEmail: authUser.email,
      userName: String(userName || authUser.name || "ENDLIF User").slice(0, 120),
      lastCheckInTimestamp: parsedTimestamp,
      thresholdDays: thresholdDays === 3 || thresholdDays === 7 ? thresholdDays : 2,
      contacts: [],
      lastKnownLocation: typeof lastKnownLocation === "string" ? lastKnownLocation.slice(0, 300) : "",
      activeAlert: null,
      isSimulation: false,
    };

    monitor.lastCheckInTimestamp = parsedTimestamp;
    if (thresholdDays === 2 || thresholdDays === 3 || thresholdDays === 7) {
      monitor.thresholdDays = thresholdDays;
    }
    if (typeof userName === "string" && userName.trim()) {
      monitor.userName = userName.trim().slice(0, 120);
    }
    if (typeof lastKnownLocation === "string") {
      monitor.lastKnownLocation = lastKnownLocation.slice(0, 300);
    }
    monitor.isSimulation = false;
    monitor.activeAlert = null;
    monitor.alertDispatchedAt = undefined;
    monitor.lastAlertedCycleKey = undefined;

    checkInMonitors.set(userId, monitor);

    res.json({
      success: true,
      status: "Verified",
      message: "Daily check-in recorded successfully on server.",
      serverTime: new Date().toISOString(),
    });
  }));

  // CHECK-IN: Sync Safety Circle contacts for authenticated user
  app.post("/api/checkin/circle", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const userId = authUser.uid;
    const { contacts, userName } = req.body || {};

    if (!Array.isArray(contacts)) {
      return res.status(400).json({ success: false, error: "contacts array is required." });
    }

    const existing = checkInMonitors.get(userId) || {
      userId,
      userEmail: authUser.email,
      userName: String(userName || authUser.name || "ENDLIF User").slice(0, 120),
      lastCheckInTimestamp: new Date().toISOString(),
      thresholdDays: 2 as const,
      contacts: [],
      lastKnownLocation: "",
      activeAlert: null,
      isSimulation: false,
    };

    existing.contacts = contacts.slice(0, 20).map((c: any) => ({
      id: String(c?.id || "").slice(0, 80),
      name: String(c?.name || "Contact").slice(0, 100),
      phone: typeof c?.phone === "string" ? c.phone.slice(0, 30) : undefined,
      email: isValidEmail(c?.email) ? c.email.trim().toLowerCase() : undefined,
      memberUid: typeof c?.memberUid === "string" ? c.memberUid.slice(0, 128) : undefined,
      hasAppInstalled: Boolean(c?.hasAppInstalled),
      optedIntoEmergency: c?.optedIntoEmergency === true,
      consentGiven: c?.consentGiven === true,
      role: typeof c?.role === "string" ? c.role.slice(0, 60) : undefined,
    }));
    checkInMonitors.set(userId, existing);

    res.json({ success: true, count: existing.contacts.length });
  }));

  // CHECK-IN: Get Server-Authoritative Check-In & Alert Status
  app.get("/api/checkin/status", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const monitor = checkInMonitors.get(authUser.uid);
    if (!monitor) {
      return res.json({
        userId: authUser.uid,
        missedDays: 0,
        isThresholdExceeded: false,
        activeAlert: null,
        guardianCount: 0,
      });
    }

    const now = Date.now();
    const lastTime = Date.parse(monitor.lastCheckInTimestamp);
    const missedDays = Number.isFinite(lastTime)
      ? Math.max(0, Math.floor((now - lastTime) / (1000 * 60 * 60 * 24)))
      : 0;
    const isExceeded = Number.isFinite(lastTime) && missedDays >= monitor.thresholdDays;

    res.json({
      userId: monitor.userId,
      userName: monitor.userName,
      lastCheckInTimestamp: monitor.lastCheckInTimestamp,
      thresholdDays: monitor.thresholdDays,
      missedDays,
      isThresholdExceeded: isExceeded,
      activeAlert: monitor.activeAlert,
      alertDispatchedAt: monitor.alertDispatchedAt,
      isSimulation: monitor.isSimulation,
      guardianCount: monitor.contacts.length,
    });
  }));

  // Helper to evaluate a single check-in monitor reliably & auditably without duplicates
  async function evaluateCheckInMonitor(userId: string, monitor: ServerCheckInMonitor, force = false) {
    if (monitor.isSimulation) {
      return { triggered: false, monitor };
    }
    const now = Date.now();
    const lastCheckIn = Date.parse(monitor.lastCheckInTimestamp);
    if (!Number.isFinite(lastCheckIn)) {
      return { triggered: false, monitor };
    }
    const diffMs = now - lastCheckIn;
    const missedDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const cycleKey = `${monitor.lastCheckInTimestamp}_${monitor.thresholdDays}`;

    if (!Number.isFinite(missedDays) || (missedDays < monitor.thresholdDays && !force) || (!force && monitor.lastAlertedCycleKey === cycleKey && monitor.activeAlert)) {
      return { triggered: false, monitor };
    }

    const alertId = `chk_alert_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const alertCreationTime = new Date().toISOString();
    const alertMessage = [
      "ENDLIF Missed Safety Check-in Alert:",
      `No safety check-in has been received from ${monitor.userName} for ${Math.max(missedDays, monitor.thresholdDays)} days.`,
      `Last check-in: ${new Date(monitor.lastCheckInTimestamp).toLocaleString()}.`,
      "Please contact them immediately.",
      `Location: ${monitor.lastKnownLocation || "Last known location unavailable."}`,
    ].join("\n");

    const recipientsOutcome: any[] = [];
    const sentTokens = new Set<string>();

    for (const guardian of monitor.contacts) {
      if (guardian.consentGiven !== true || guardian.optedIntoEmergency !== true) continue;

      const tokens = resolveAuthorizedTokensForContact(guardian).filter((t) => !sentTokens.has(t));
      tokens.forEach((t) => sentTokens.add(t));

      if (tokens.length > 0) {
        let queued = 0;
        let lastDetail = "";
        for (const tok of tokens) {
          const fcmRes = await sendFcmHttpV1({
            token: tok,
            title: `⚠️ ENDLIF Missed Check-in: ${monitor.userName}`,
            body: `No safety check-in received from ${monitor.userName} for ${monitor.thresholdDays} days. Tap to review.`,
            data: {
              alertId,
              category: "missed_checkin",
              actionScreen: "home",
              type: "MISSED_CHECKIN_ALERT",
              senderName: monitor.userName,
              dedupKey: `checkin_${userId}_${cycleKey}`,
            },
            highPriority: true,
          });
          lastDetail = fcmRes.detail;
          if (fcmRes.success) queued++;
        }

        recipientsOutcome.push({
          contactId: guardian.id,
          contactName: guardian.name,
          channel: "fcm",
          status: queued > 0 ? "FCM Queued" : "Delivery Failed",
          detail: queued > 0 ? `Queued via FCM HTTP v1 for ${queued} device(s)` : lastDetail,
          isSimulation: false,
        });
      } else {
        recipientsOutcome.push({
          contactId: guardian.id,
          contactName: guardian.name,
          channel: "fcm",
          status: "User Not Reachable",
          detail: "Circle member has no active FCM device token registered.",
          isSimulation: false,
        });
      }
    }

    monitor.activeAlert = {
      id: alertId,
      userId,
      userName: monitor.userName,
      thresholdDays: monitor.thresholdDays,
      missedDays: Math.max(missedDays, monitor.thresholdDays),
      lastCheckInTimestamp: monitor.lastCheckInTimestamp,
      alertCreationTime,
      location: monitor.lastKnownLocation,
      isLocationAvailable: Boolean(monitor.lastKnownLocation),
      message: alertMessage,
      status: "active",
      isSimulation: false,
      recipients: recipientsOutcome,
    };
    monitor.alertDispatchedAt = alertCreationTime;
    monitor.lastAlertedCycleKey = cycleKey;

    pushServerAuditLog({
      id: `audit_srv_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      ownerUid: userId,
      timestamp: alertCreationTime,
      eventType: "ALERT_CREATED",
      severity: "critical",
      actor: "BackendScheduledDaemon",
      channel: "fcm",
      status: "Missed Check-in Alert Queued",
      detail: `Scheduled check-in escalation triggered for ${monitor.userName} (${cycleKey}). Evaluated ${recipientsOutcome.length} authorized Circle member(s).`,
      isSimulation: false,
    });

    return { triggered: true, monitor };
  }

  app.post("/api/checkin/evaluate-now", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const monitor = checkInMonitors.get(authUser.uid);
    if (!monitor) {
      return res.status(404).json({ success: false, error: "No check-in schedule registered for this account yet." });
    }
    const result = await evaluateCheckInMonitor(authUser.uid, monitor, Boolean(req.body?.force));
    res.json({ success: true, triggered: result.triggered, activeAlert: result.monitor.activeAlert });
  }));

  app.post("/api/alerts/sync", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { alertId, status } = req.body || {};
    const monitor = checkInMonitors.get(authUser.uid);
    if (monitor && status === "resolved" && monitor.activeAlert && (!alertId || monitor.activeAlert.id === alertId)) {
      monitor.activeAlert = { ...monitor.activeAlert, status: "resolved", resolvedAt: new Date().toISOString() };
    }
    res.json({ success: true, alertId: alertId || monitor?.activeAlert?.id || null });
  }));

  app.get("/api/alerts/audit-logs", requireFirebaseAuth, (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const userLogs = serverAuditLogs.filter((entry) => entry.ownerUid === authUser.uid).slice(0, 100);
    res.json({ logs: userLogs });
  });

  app.post("/api/alerts/audit-logs", requireFirebaseAuth, (_req, res) => {
    // Audit logs are strictly server-generated to preserve integrity
    res.status(403).json({
      success: false,
      error: "Audit logs are server-authoritative and cannot be written directly by clients.",
    });
  });

  // =========================================================================
  // EMERGENCY SOS BACKEND SERVICE (Real Location & Authorized Circle FCM Push)
  // =========================================================================

  interface BackendSosIncident {
    id: string;
    userId: string;
    userEmail?: string;
    userName: string;
    status: "active" | "cancelled" | "resolved";
    activatedAt: string;
    cancelledAt?: string;
    authorizedUids: string[];
    authorizedEmails: string[];
    initialLocation: {
      latitude: number;
      longitude: number;
      accuracy?: number;
      mapsUrl: string;
      timestamp: string;
    };
    currentLocation: {
      latitude: number;
      longitude: number;
      accuracy?: number;
      mapsUrl: string;
      timestamp: string;
    };
    locationHistory: Array<{
      latitude: number;
      longitude: number;
      accuracy?: number;
      timestamp: string;
    }>;
    notifications: Array<{
      contactId: string;
      contactName: string;
      contactPhone?: string;
      contactEmail?: string;
      memberUid?: string;
      role?: string;
      channels: {
        fcm?: { status: "pending" | "sent" | "delivered" | "failed"; detail?: string; timestamp?: string; messageId?: string; deliveredDevices?: number };
        sms?: { status: "pending" | "sent" | "delivered" | "failed"; detail?: string; timestamp?: string };
      };
      overallStatus: "pending" | "sent" | "delivered" | "failed";
      lastAttempt?: string;
      error?: string;
    }>;
    alertMessage: string;
  }

  const sosIncidents = new Map<string, BackendSosIncident>();
  const userActiveSos = new Map<string, string>();
  const sosRateLimits = new Map<string, { count: number; resetTime: number }>();

  function isAuthorizedForIncident(incident: BackendSosIncident, authUser: AuthenticatedUser): boolean {
    if (incident.userId === authUser.uid) return true;
    if (incident.authorizedUids.includes(authUser.uid)) return true;
    if (authUser.email && incident.authorizedEmails.includes(authUser.email.toLowerCase())) return true;
    return false;
  }

  async function sendSosSmsFallback(phone: string, text: string): Promise<{ success: boolean; status: "sent" | "delivered" | "failed"; detail: string }> {
    const cleanPhone = phone.replace(/[^0-9+]/g, "");
    if (!cleanPhone) {
      return { success: false, status: "failed", detail: "Invalid phone number format." };
    }

    const smsGatewayUrl = (process.env.SMS_GATEWAY_URL || "").trim();
    const smsGatewayKey = (process.env.SMS_GATEWAY_API_KEY || "").trim();

    if (smsGatewayUrl) {
      try {
        const resp = await fetch(smsGatewayUrl, {
          method: "POST",
          headers: {
            Authorization: smsGatewayKey ? `Bearer ${smsGatewayKey}` : "",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ to: cleanPhone, message: text }),
        });
        const data: any = await resp.json().catch(() => ({}));
        if (resp.ok) {
          return {
            success: true,
            status: "sent",
            detail: "SMS accepted by cellular gateway queue.",
          };
        }
        return {
          success: false,
          status: "failed",
          detail: `SMS Gateway rejected: ${data.message || "HTTP " + resp.status}`,
        };
      } catch (err: any) {
        return {
          success: false,
          status: "failed",
          detail: `SMS Gateway connection failed: ${err.message}`,
        };
      }
    }

    return {
      success: false,
      status: "failed",
      detail: "Generic SMS Gateway not configured (using Firebase Cloud Messaging as primary channel).",
    };
  }

  // 1. SOS: Primary Activation Endpoint (Authenticated & Verified User Only)
  app.post("/api/sos/activate", requireFirebaseAuth, asyncHandler(async (req, res) => {
    try {
      const authUser = (req as any).authUser as AuthenticatedUser;
      const userId = authUser.uid;
      const { userName = authUser.name || "ENDLIF User", latitude, longitude, accuracy = null, timestamp, contacts = [] } = req.body || {};
      const safeTimestamp = parseValidIsoTimestamp(timestamp) || new Date().toISOString();
      const safeUserName = String(userName || authUser.name || "ENDLIF User").trim().slice(0, 120) || "ENDLIF User";

      const hasCoords = latitude !== undefined && latitude !== null && longitude !== undefined && longitude !== null;
      if (hasCoords && !isValidLatLng(latitude, longitude)) {
        return res.status(400).json({ success: false, error: "Invalid latitude or longitude coordinates." });
      }
      if (!hasCoords) {
        return res.status(400).json({ success: false, error: "Real GPS coordinates are required for backend SOS incident tracking. Use direct calling (112/911) if GPS is unavailable." });
      }

      if (authUser.email && authUser.emailVerified) {
        emailToUidIndex.set(authUser.email.toLowerCase(), authUser.uid);
      }

      // Prune expired rate-limit entries periodically
      const now = Date.now();
      if (sosRateLimits.size > 500) {
        for (const [k, v] of sosRateLimits.entries()) {
          if (now > v.resetTime) sosRateLimits.delete(k);
        }
      }

      // Rate Limiting (Max 10 per 5 min per verified UID)
      const userRate = sosRateLimits.get(userId) || { count: 0, resetTime: now + 300000 };
      if (now > userRate.resetTime) {
        userRate.count = 0;
        userRate.resetTime = now + 300000;
      }
      userRate.count++;
      sosRateLimits.set(userId, userRate);

      if (userRate.count > 10) {
        return res.status(429).json({ success: false, error: "Rate limit exceeded. Emergency activation request throttled." });
      }

      // Duplicate prevention: Reuse active SOS created within last 20 seconds
      const existingIncidentId = userActiveSos.get(userId);
      if (existingIncidentId) {
        const existing = sosIncidents.get(existingIncidentId);
        if (existing && existing.status === "active") {
          const ageMs = now - Date.parse(existing.activatedAt);
          if (Number.isFinite(ageMs) && ageMs < 20000) {
            return res.json({ success: true, incident: existing, isDuplicateReused: true });
          }
        }
      }

      const randomHex = crypto.randomBytes(4).toString("hex").toUpperCase();
      const incidentId = `INC-${new Date().getFullYear()}-${randomHex}`;
      const mapsUrl = `https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
      const timeStr = new Date(safeTimestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const safeAccuracy = typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? Math.round(accuracy) : 0;

      const alertMessage = `🚨 EMERGENCY SOS ALERT from ${safeUserName}!\nImmediate assistance requested.\n📍 Live GPS Location:\n${mapsUrl}\nIncident ID: ${incidentId}\nTime: ${timeStr}`;

      const initialLocation = {
        latitude,
        longitude,
        accuracy: safeAccuracy,
        mapsUrl,
        timestamp: safeTimestamp,
      };

      const authorizedUids = new Set<string>();
      const authorizedEmails = new Set<string>();
      const notifications: BackendSosIncident["notifications"] = [];
      const dispatchedTokens = new Set<string>();

      // Prefer the caller's registered server-side Safety Circle contacts; only intersect with consent === true
      const monitor = checkInMonitors.get(userId);
      const serverCircle = monitor?.contacts || [];
      const rawContacts = serverCircle.length > 0 ? serverCircle : (Array.isArray(contacts) ? contacts.slice(0, 20) : []);

      for (const contact of rawContacts) {
        if (contact.consentGiven !== true || contact.optedIntoEmergency !== true) {
          continue;
        }

        if (contact.memberUid) authorizedUids.add(String(contact.memberUid));
        if (isValidEmail(contact.email)) {
          const emailLower = contact.email.trim().toLowerCase();
          authorizedEmails.add(emailLower);
          const resolvedUid = emailToUidIndex.get(emailLower);
          if (resolvedUid) authorizedUids.add(resolvedUid);
        }

        const contactChannels: BackendSosIncident["notifications"][0]["channels"] = {};
        let hasSent = false;

        const targetTokens = resolveAuthorizedTokensForContact(contact).filter((t) => !dispatchedTokens.has(t));
        targetTokens.forEach((t) => dispatchedTokens.add(t));

        if (targetTokens.length === 0) {
          contactChannels.fcm = {
            status: "failed",
            detail: "Recipient has no registered FCM device token yet (must sign in and enable Push on their device).",
            timestamp: new Date().toISOString(),
          };
        } else {
          let successCount = 0;
          let lastMsgId = "";
          let lastDetail = "";

          for (const tok of targetTokens) {
            const fcmRes = await sendFcmHttpV1({
              token: tok,
              title: `🚨 EMERGENCY SOS from ${safeUserName}`,
              body: `Immediate assistance needed! Tap to open live GPS coordinates (${mapsUrl}).`,
              data: {
                incidentId,
                category: "emergency_sos",
                actionScreen: "sos",
                senderName: safeUserName,
                latitude: String(latitude),
                longitude: String(longitude),
                mapsUrl,
                type: "SOS_EMERGENCY",
                dedupKey: `sos_${incidentId}`,
              },
              highPriority: true,
            });
            lastDetail = fcmRes.detail;
            if (fcmRes.success) {
              successCount++;
              if (fcmRes.messageId) lastMsgId = fcmRes.messageId;
            }
          }

          contactChannels.fcm = {
            status: successCount > 0 ? "sent" : "failed",
            detail: successCount > 0 ? `FCM HTTP v1 queued for ${successCount} device(s)` : lastDetail,
            messageId: lastMsgId || undefined,
            deliveredDevices: successCount,
            timestamp: new Date().toISOString(),
          };

          if (successCount > 0) hasSent = true;
        }

        // Trigger SMS fallback concurrently if gateway is configured and recipient has valid E.164 phone
        if (contact.phone && isValidE164Phone(contact.phone) && process.env.SMS_GATEWAY_URL) {
          const smsResult = await sendSosSmsFallback(contact.phone, alertMessage);
          contactChannels.sms = {
            status: smsResult.status,
            detail: smsResult.detail,
            timestamp: new Date().toISOString(),
          };
          if (smsResult.status === "sent") hasSent = true;
        }

        const overallStatus = hasSent ? "sent" : "failed";

        notifications.push({
          contactId: String(contact.id || ""),
          contactName: String(contact.name || "Contact"),
          contactPhone: contact.phone,
          contactEmail: contact.email,
          memberUid: contact.memberUid,
          role: contact.role,
          channels: contactChannels,
          overallStatus,
          lastAttempt: new Date().toISOString(),
        });
      }

      const newIncident: BackendSosIncident = {
        id: incidentId,
        userId,
        userEmail: authUser.email,
        userName: safeUserName,
        status: "active",
        activatedAt: safeTimestamp,
        authorizedUids: Array.from(authorizedUids),
        authorizedEmails: Array.from(authorizedEmails),
        initialLocation,
        currentLocation: initialLocation,
        locationHistory: [{ latitude, longitude, accuracy: safeAccuracy, timestamp: safeTimestamp }],
        notifications,
        alertMessage,
      };

      sosIncidents.set(incidentId, newIncident);
      userActiveSos.set(userId, incidentId);

      pushServerAuditLog({
        id: `audit_sos_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
        ownerUid: userId,
        timestamp: new Date().toISOString(),
        eventType: "ALERT_CREATED",
        severity: "critical",
        actor: safeUserName,
        channel: "fcm",
        status: "EMERGENCY SOS ACTIVE",
        detail: `Emergency SOS ${incidentId} activated at (${latitude.toFixed(4)}, ${longitude.toFixed(4)}). Processed ${notifications.length} consenting Safety Circle members.`,
        isSimulation: false,
      });

      res.status(201).json({ success: true, incident: newIncident });
    } catch (err: any) {
      console.error("[SOS] Activation error:", err?.message || err);
      res.status(500).json({ success: false, error: "Failed to activate emergency SOS. Please call local emergency services directly." });
    }
  }));

  // 2. SOS: Continuous Location Stream (Verified owner only)
  app.post("/api/sos/location", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const callerUid = authUser.uid;
    const { incidentId, latitude, longitude, accuracy = 0, timestamp } = req.body || {};

    if (!incidentId || typeof incidentId !== "string" || !isValidLatLng(latitude, longitude)) {
      return res.status(400).json({ success: false, error: "Valid incidentId and GPS coordinates are required." });
    }

    const incident = sosIncidents.get(incidentId);
    if (!incident) {
      return res.status(404).json({ success: false, error: "Incident not found" });
    }

    if (incident.userId !== callerUid) {
      return res.status(403).json({ success: false, error: "Forbidden: Only the SOS owner can update coordinates." });
    }

    if (incident.status !== "active") {
      return res.status(400).json({ success: false, error: `Incident is already ${incident.status}` });
    }

    const safeTimestamp = parseValidIsoTimestamp(timestamp) || new Date().toISOString();
    const safeAccuracy = typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? Math.round(accuracy) : 0;
    const mapsUrl = `https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
    const updatedLocation = {
      latitude,
      longitude,
      accuracy: safeAccuracy,
      mapsUrl,
      timestamp: safeTimestamp,
    };

    incident.currentLocation = updatedLocation;
    incident.locationHistory.push({ latitude, longitude, accuracy: safeAccuracy, timestamp: safeTimestamp });
    if (incident.locationHistory.length > 50) {
      incident.locationHistory.shift();
    }

    res.json({ success: true, location: updatedLocation });
  }));

  // 3. SOS: Cancellation & Safe Resolution (Verified owner only)
  app.post("/api/sos/cancel", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const callerUid = authUser.uid;
    const { incidentId, reason = "User confirmed safe" } = req.body || {};
    if (!incidentId || typeof incidentId !== "string") {
      return res.status(400).json({ success: false, error: "Missing incidentId" });
    }

    const incident = sosIncidents.get(incidentId);
    if (!incident) {
      return res.status(404).json({ success: false, error: "Incident not found" });
    }

    if (incident.userId !== callerUid) {
      return res.status(403).json({ success: false, error: "Forbidden: Only the SOS owner can cancel this alert." });
    }

    incident.status = "cancelled";
    incident.cancelledAt = new Date().toISOString();
    userActiveSos.delete(incident.userId);

    // Send FCM Safe Resolution push to authorized Circle members who received SOS
    const notifiedTokens = new Set<string>();
    const resolutionPushes: Promise<any>[] = [];
    for (const notif of incident.notifications) {
      const tokens = resolveAuthorizedTokensForContact({
        id: notif.contactId,
        name: notif.contactName,
        email: notif.contactEmail,
        memberUid: notif.memberUid,
        consentGiven: true,
        optedIntoEmergency: true,
      });
      for (const tok of tokens) {
        if (notifiedTokens.has(tok)) continue;
        notifiedTokens.add(tok);
        resolutionPushes.push(
          sendFcmHttpV1({
            token: tok,
            title: `✅ SOS Resolved: ${incident.userName} is Safe`,
            body: `${incident.userName} cancelled Emergency SOS (${incident.id}).`,
            data: {
              incidentId: incident.id,
              category: "general",
              actionScreen: "home",
              senderName: incident.userName,
              dedupKey: `sos_cancel_${incident.id}`,
            },
            highPriority: false,
          }).catch((err) => {
            console.warn("[SOS Cancel] Safe-resolution push failed:", err?.message || err);
          })
        );
      }
    }
    await Promise.allSettled(resolutionPushes);

    pushServerAuditLog({
      id: `audit_cancel_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      ownerUid: callerUid,
      timestamp: new Date().toISOString(),
      eventType: "ALERT_CREATED",
      severity: "info",
      actor: incident.userName,
      channel: "fcm",
      status: "SOS CANCELLED",
      detail: `Emergency SOS ${incident.id} cancelled. Reason: ${String(reason).slice(0, 200)}`,
      isSimulation: false,
    });

    res.json({ success: true, incident });
  }));

  // 4. SOS: Retry Notification for Contact (Verified owner only)
  app.post("/api/sos/retry-notification", requireFirebaseAuth, asyncHandler(async (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const callerUid = authUser.uid;
    const { incidentId, contactId } = req.body || {};
    if (!incidentId || !contactId) {
      return res.status(400).json({ success: false, error: "Missing incidentId or contactId" });
    }

    const incident = sosIncidents.get(incidentId);
    if (!incident) {
      return res.status(404).json({ success: false, error: "Incident not found" });
    }
    if (incident.userId !== callerUid) {
      return res.status(403).json({ success: false, error: "Forbidden" });
    }

    const contactNotif = incident.notifications.find((n) => n.contactId === contactId);
    if (!contactNotif) {
      return res.status(404).json({ success: false, error: "Contact not found in incident" });
    }

    contactNotif.overallStatus = "pending";
    let hasSent = false;

    const tokens = resolveAuthorizedTokensForContact({
      id: contactNotif.contactId,
      name: contactNotif.contactName,
      email: contactNotif.contactEmail,
      memberUid: contactNotif.memberUid,
      consentGiven: true,
      optedIntoEmergency: true,
    });

    if (tokens.length === 0) {
      contactNotif.channels.fcm = {
        status: "failed",
        detail: "No registered FCM device token found for this Circle member.",
        timestamp: new Date().toISOString(),
      };
    } else {
      let ok = 0;
      let lastDetail = "";
      let lastMsgId = "";
      for (const tok of tokens) {
        const r = await sendFcmHttpV1({
          token: tok,
          title: `🚨 EMERGENCY SOS from ${incident.userName}`,
          body: `Immediate assistance needed! Live GPS: ${incident.currentLocation.mapsUrl}`,
          data: {
            incidentId: incident.id,
            category: "emergency_sos",
            actionScreen: "sos",
            senderName: incident.userName,
            mapsUrl: incident.currentLocation.mapsUrl,
            dedupKey: `sos_retry_${incident.id}_${contactId}_${Date.now()}`,
          },
          highPriority: true,
        });
        lastDetail = r.detail;
        if (r.success) {
          ok++;
          if (r.messageId) lastMsgId = r.messageId;
        }
      }
      contactNotif.channels.fcm = {
        status: ok > 0 ? "sent" : "failed",
        detail: ok > 0 ? `FCM HTTP v1 queued for ${ok} device(s)` : lastDetail,
        messageId: lastMsgId || undefined,
        deliveredDevices: ok,
        timestamp: new Date().toISOString(),
      };
      if (ok > 0) hasSent = true;
    }

    contactNotif.overallStatus = hasSent ? "sent" : "failed";
    contactNotif.lastAttempt = new Date().toISOString();

    res.json({ success: true, notification: contactNotif });
  }));

  // 5. SOS: Get Incident Details (Strictly restricted to Owner or Authorized Circle Members)
  app.get("/api/sos/incident/:incidentId", requireFirebaseAuth, (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const { incidentId } = req.params;
    const incident = sosIncidents.get(incidentId);
    if (!incident) {
      return res.status(404).json({ success: false, error: "Incident not found" });
    }
    if (!isAuthorizedForIncident(incident, authUser)) {
      return res.status(403).json({
        success: false,
        error: "Access denied: You are not authorized to view this emergency incident or location.",
      });
    }
    res.json({ success: true, incident });
  });

  // 6. SOS: Get Current Active Incident for authenticated user
  app.get("/api/sos/active", requireFirebaseAuth, (req, res) => {
    const authUser = (req as any).authUser as AuthenticatedUser;
    const activeId = userActiveSos.get(authUser.uid);
    if (!activeId) {
      return res.json({ success: true, incident: null });
    }
    const incident = sosIncidents.get(activeId);
    if (!incident || incident.status !== "active") {
      userActiveSos.delete(authUser.uid);
      return res.json({ success: true, incident: null });
    }
    res.json({ success: true, incident });
  });


  // Scheduled Check-In Deadline Daemon (evaluates every 60 seconds with cycle deduplication)
  // NOTE: On multi-instance Cloud Run deployments, move this to Cloud Scheduler hitting an authenticated internal endpoint.
  setInterval(async () => {
    for (const [userId, monitor] of checkInMonitors.entries()) {
      if (monitor.isSimulation) continue;
      try {
        await evaluateCheckInMonitor(userId, monitor, false);
      } catch (daemonErr) {
        console.error("[ENDLIF Check-In Daemon] Evaluation error:", daemonErr);
      }
    }
  }, 60000);

  // Return JSON 404 for unknown API routes instead of falling through to index.html
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ success: false, error: "API endpoint not found." });
  });

  // Global error handler (prevents leaking stack traces or internal details)
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error("[ENDLIF Server Error]", err?.message || err);
    if (res.headersSent) return;
    res.status(err?.status && Number.isInteger(err.status) ? err.status : 500).json({
      success: false,
      error: "An unexpected server error occurred.",
    });
  });

  // Vite middleware for development (dynamically imported so production does not require Vite)
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ENDLIF server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
