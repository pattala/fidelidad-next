import admin from "firebase-admin";
import { applyStrictCors, extractApiKeyHeader, extractBearerToken, isValidApiSecret, resolveAuthenticatedCaller } from "../utils/authUtils.js";

function initFirebaseAdmin() {
    if (!admin.apps.length) {
        const credsRaw = (process.env.GOOGLE_CREDENTIALS_JSON || "").trim();
        if (!credsRaw) throw new Error("Falta GOOGLE_CREDENTIALS_JSON");
        let creds;
        try { creds = JSON.parse(credsRaw); } catch { creds = JSON.parse(credsRaw.replace(/\\n/g, "\n")); }
        admin.initializeApp({
            credential: admin.credential.cert({
                projectId: creds.project_id,
                clientEmail: creds.client_email,
                privateKey: creds.private_key?.replace(/\\n/g, "\n"),
            }),
        });
    }
    return admin;
}

export default async function handler(req, res) {
    applyStrictCors(req, res, "POST, OPTIONS");
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const app = initFirebaseAdmin();
    const db = app.firestore();
    const SECRET = (process.env.API_SECRET_KEY || "").trim();
    const apiKey = extractApiKeyHeader(req);
    const bearer = extractBearerToken(req);

    let authorized = isValidApiSecret(apiKey, SECRET) || isValidApiSecret(bearer, SECRET);
    if (!authorized && bearer) {
        const caller = await resolveAuthenticatedCaller(db, app.auth(), req, { allowedRoles: ["admin", "editor"] });
        authorized = caller.isAdminOrEditor;
    }
    if (!authorized) {
        return res.status(401).json({ ok: false, error: "Unauthorized" });
    }

    const { alertId, action, date } = req.body;
    if (!alertId || !date) return res.status(400).json({ ok: false, error: "Missing alertId or date" });

    try {

        const docRef = db.collection('audit_logs').doc(`daily_alerts_${date}`);
        
        await db.runTransaction(async (transaction) => {
            const doc = await transaction.get(docRef);
            let actions = {};
            
            if (doc.exists) {
                actions = doc.data().actions || {};
            }
            
            if (action === 'delete') {
                delete actions[alertId];
            } else {
                actions[alertId] = action; // 'sent' or 'dismissed'
            }
            
            transaction.set(docRef, { 
                actions, 
                lastUpdate: admin.firestore.FieldValue.serverTimestamp(),
                type: 'daily_alerts_sync' }, { merge: true });

            if (alertId && alertId.startsWith('mb_')) {
                const mbId = alertId.substring(3);
                const mbRef = db.collection('mystery_box_chances').doc(mbId);
                transaction.set(mbRef, { status: 'resolved' }, { merge: true });
            }
        });

        return res.status(200).json({ ok: true });
    } catch (e) {
        console.error("Sync Error:", e);
        return res.status(500).json({ ok: false, error: e.message });
    }
}
