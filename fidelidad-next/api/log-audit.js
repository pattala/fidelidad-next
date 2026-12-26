// api/log-audit.js
// Endpoint genérico para registrar eventos de auditoría desde el frontend.

import admin from "firebase-admin";
import { applyStrictCors, extractApiKeyHeader, extractBearerToken, isValidApiSecret, resolveAuthenticatedCaller } from "../utils/authUtils.js";
import { pruneOperationalAuditLogs } from "../utils/auditUtils.js";

// ---------- Inicialización Firebase Admin ----------
function initFirebaseAdmin() {
    if (!admin.apps.length) {
        const raw = process.env.GOOGLE_CREDENTIALS_JSON;
        if (!raw) throw new Error("GOOGLE_CREDENTIALS_JSON missing");
        let sa;
        try { sa = JSON.parse(raw); }
        catch { throw new Error("Invalid GOOGLE_CREDENTIALS_JSON"); }
        admin.initializeApp({
            credential: admin.credential.cert({
                projectId: sa.project_id,
                clientEmail: sa.client_email,
                privateKey: sa.private_key?.replace(/\\n/g, "\n"),
            }),
        });
    }
    return admin;
}

export default async function handler(req, res) {
    applyStrictCors(req, res, "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method Not Allowed" });

    try {
        initFirebaseAdmin();
        const db = admin.firestore();
        const SECRET = (process.env.API_SECRET_KEY || "").trim();
        const apiKey = extractApiKeyHeader(req);

        let authorized = isValidApiSecret(apiKey, SECRET) || isValidApiSecret(extractBearerToken(req), SECRET);
        let verifiedExecutor = "system";
        if (!authorized) {
            const caller = await resolveAuthenticatedCaller(db, admin.auth(), req, { allowedRoles: ["admin", "editor"] });
            authorized = caller.isAdminOrEditor;
            if (authorized) {
                verifiedExecutor = caller.email || caller.uid || caller.role || "admin";
            }
        }
        if (!authorized) {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }

        const { type, status, summary, details } = req.body || {};

        if (!type || !summary) {
            return res.status(400).json({ ok: false, error: "Missing type or summary" });
        }

        await db.collection("audit_logs").add({
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type,
            status: status || "success",
            summary,
            details: details || [],
            executor: verifiedExecutor
        });

        await pruneOperationalAuditLogs(db, { maxTotal: 1000, deleteBatchSize: 100 });

        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error("[log-audit] Error:", error);
        return res.status(500).json({ ok: false, error: error.message });
    }
}
