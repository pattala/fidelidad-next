import admin from "firebase-admin";
import { updateNextExpirationDate } from "../utils/_expiration-utils.js";
import {
    applyStrictCors,
    extractApiKeyHeader,
    extractBearerToken,
    isValidApiSecret,
    resolveAuthenticatedCaller
} from "../utils/authUtils.js";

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
                privateKey: creds.private_key?.replace(/\\n/g, "\n")
            })
        });
    }
    return admin;
}

const mbRateStore = new Map();
const SAFE_CHANCE_ID_RE = /^[a-zA-Z0-9_-]{4,100}$/;

function getClientIp(req) {
    const fwd = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
    return fwd || String(req?.headers?.["x-real-ip"] || req?.socket?.remoteAddress || "unknown");
}

function checkRateLimit(bucketKey, maxRequests = 30, windowMs = 60_000) {
    const now = Date.now();
    if (mbRateStore.size > 2000) {
        for (const [k, v] of mbRateStore.entries()) {
            if (now > v.resetAt) mbRateStore.delete(k);
        }
    }
    const existing = mbRateStore.get(bucketKey);
    if (!existing || now > existing.resetAt) {
        mbRateStore.set(bucketKey, { count: 1, resetAt: now + windowMs });
        return true;
    }
    if (existing.count >= maxRequests) return false;
    existing.count += 1;
    return true;
}

function toPublicChanceSummary(docId, data, nowMs = Date.now()) {
    const expMs = data?.expiresAt?.toDate ? data.expiresAt.toDate().getTime() : null;
    const isExpired = data?.status === "pending" && expMs !== null && expMs < nowMs;
    return {
        id: docId,
        status: isExpired ? "expired" : (data?.status || "pending"),
        expiresAtMs: expMs,
        qrScanned: Boolean(data?.qrScanned)
    };
}

export default async function handler(req, res, deps = {}) {
    applyStrictCors(req, res, "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(200).end();

    const adminApp = deps.app || initFirebaseAdmin();
    const db = deps.db || adminApp.firestore();
    const authService = deps.auth || adminApp.auth?.();
    const SECRET = (deps.apiSecretKey !== undefined ? deps.apiSecretKey : process.env.API_SECRET_KEY || "").trim();

    const isPrivilegedCaller = async () => {
        const apiKey = extractApiKeyHeader(req);
        const bearer = extractBearerToken(req);
        if (isValidApiSecret(apiKey, SECRET) || isValidApiSecret(bearer, SECRET)) return true;
        if (bearer) {
            const caller = await resolveAuthenticatedCaller(db, authService, req, { allowedRoles: ["admin", "editor"] });
            return caller.isAdminOrEditor;
        }
        return false;
    };

    // GET: modos públicos sanitizados (lookup, status) + modos admin protegidos (config, list, cleanup)
    if (req.method === "GET") {
        try {
            const action = String(req.query?.action || "status").trim();

            // 1. Lookup público seguro para QR genérico del mostrador (solo devuelve ID y expiración, SIN PII ni montos)
            if (action === "lookup") {
                const rawDni = String(req.query?.dni || "").replace(/\D/g, "");
                const rawUid = String(req.query?.uid || "").trim();
                const nowMs = Date.now();

                if (rawUid) {
                    // Si busca por UID, validar que coincida con el usuario logueado o admin
                    const bearer = extractBearerToken(req);
                    let uidAllowed = await isPrivilegedCaller();
                    if (!uidAllowed && bearer && authService) {
                        try {
                            const decoded = await authService.verifyIdToken(bearer);
                            uidAllowed = decoded?.uid === rawUid;
                        } catch {
                            uidAllowed = false;
                        }
                    }
                    if (!uidAllowed) {
                        return res.status(401).json({ ok: false, error: "Unauthorized" });
                    }
                    const snap = await db.collection("mystery_box_chances")
                        .where("clientId", "==", rawUid)
                        .where("status", "==", "pending")
                        .limit(20)
                        .get();
                    const chances = snap.docs
                        .map((d) => toPublicChanceSummary(d.id, d.data(), nowMs))
                        .filter((c) => c.status === "pending");
                    return res.status(200).json({ ok: true, chances });
                }

                if (!checkRateLimit(`mb_lookup_${getClientIp(req)}`, 30, 60_000)) {
                    return res.status(429).json({ ok: false, error: "Demasiados intentos. Esperá un minuto." });
                }

                if (rawDni.length < 6 || rawDni.length > 15) {
                    return res.status(400).json({ ok: false, error: "Ingresá un DNI válido (entre 6 y 15 dígitos)." });
                }

                const snap = await db.collection("mystery_box_chances")
                    .where("clientDni", "==", rawDni)
                    .where("status", "==", "pending")
                    .limit(10)
                    .get();

                const chances = snap.docs
                    .map((d) => ({
                        summary: toPublicChanceSummary(d.id, d.data(), nowMs),
                        createdMs: d.data()?.createdAt?.toDate ? d.data().createdAt.toDate().getTime() : 0
                    }))
                    .filter((item) => item.summary.status === "pending")
                    .sort((a, b) => b.createdMs - a.createdMs)
                    .map((item) => item.summary);

                return res.status(200).json({ ok: true, chances });
            }

            // 2. Status público sanitizado para /play/:id (sin devolver DNI, teléfono, nombre ni monto)
            if (action === "status") {
                const id = String(req.query?.id || "").trim();
                if (!id || !SAFE_CHANCE_ID_RE.test(id)) {
                    return res.status(400).json({ ok: false, error: "ID de caja sorpresa inválido" });
                }
                const mbRef = db.collection("mystery_box_chances").doc(id);
                const snap = await mbRef.get();
                if (!snap.exists) {
                    return res.status(404).json({ ok: false, error: "Caja Sorpresa no encontrada." });
                }
                const data = snap.data() || {};
                const expDate = data.expiresAt?.toDate ? data.expiresAt.toDate() : null;
                if (data.status === "pending" && expDate && expDate.getTime() < Date.now()) {
                    await mbRef.update({ status: "expired" }).catch(() => {});
                    data.status = "expired";
                }
                return res.status(200).json({ ok: true, chance: toPublicChanceSummary(snap.id, data) });
            }

            // 3. Modos administrativos/diagnóstico (PROTEGIDOS)
            if (!(await isPrivilegedCaller())) {
                return res.status(401).json({ ok: false, error: "Unauthorized" });
            }

            if (action === "config") {
                const configSnap = await db.collection("config").doc("general").get();
                const configData = configSnap.exists ? configSnap.data() : null;
                const mb = configData?.mysteryBox || null;
                return res.status(200).json({
                    ok: true,
                    configExists: configSnap.exists,
                    mysteryBoxExists: !!mb,
                    mysteryBoxEnabled: mb?.enabled ?? "FIELD_MISSING",
                    prizeScalesCount: mb?.prizeScales?.length ?? 0,
                    prizeScales: mb?.prizeScales || [],
                    allMysteryBoxKeys: mb ? Object.keys(mb) : []
                });
            }

            if (action === "list") {
                const snap = await db.collection("mystery_box_chances").get();
                const chances = snap.docs.map((d) => ({
                    id: d.id,
                    status: d.data().status,
                    clientName: d.data().clientName || d.data().userName,
                    amount: d.data().amount,
                    createdAt: d.data().createdAt?.toDate?.() || d.data().createdAt,
                    expiresAt: d.data().expiresAt?.toDate?.() || d.data().expiresAt,
                    clientId: d.data().clientId || d.data().userId
                }));
                return res.status(200).json({ ok: true, total: chances.length, chances });
            }

            if (action === "cleanup") {
                const snap = await db.collection("mystery_box_chances").get();
                const batch = db.batch();
                snap.docs.forEach((d) => batch.delete(d.ref));
                await batch.commit();
                return res.status(200).json({
                    ok: true,
                    deleted: snap.size,
                    message: `Se eliminaron ${snap.size} registros de mystery_box_chances`
                });
            }

            return res.status(400).json({ ok: false, error: "Acción no válida" });
        } catch (e) {
            return res.status(500).json({ ok: false, error: e.message });
        }
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    try {
        if (!checkRateLimit(`mb_post_${getClientIp(req)}`, 30, 60_000)) {
            return res.status(429).json({ ok: false, error: "Demasiados intentos. Esperá un minuto." });
        }

        const { id, action = "play" } = req.body || {};
        const cleanId = String(id || "").trim();
        if (!cleanId || !SAFE_CHANCE_ID_RE.test(cleanId)) {
            return res.status(400).json({ ok: false, error: "ID de caja sorpresa inválido o faltante" });
        }

        const mbRef = db.collection("mystery_box_chances").doc(cleanId);

        if (action === "scan") {
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(mbRef);
                if (!docSnap.exists) return;
                const data = docSnap.data() || {};
                if (data.status === "pending" && !data.qrScanned) {
                    t.update(mbRef, { qrScanned: true });
                }
            });
            return res.status(200).json({ ok: true });
        }

        if (action === "reject") {
            await db.runTransaction(async (t) => {
                const docSnap = await t.get(mbRef);
                if (!docSnap.exists) throw new Error("Caja Sorpresa no encontrada.");
                const data = docSnap.data() || {};
                if (data.status !== "pending") {
                    throw new Error("Esta caja ya fue jugada o expiró.");
                }
                t.update(mbRef, {
                    status: "rejected",
                    rejectedAt: adminApp.firestore.Timestamp.now()
                });
            });
            return res.status(200).json({ ok: true });
        }

        // Acción principal: jugar la Caja Sorpresa de forma transaccional en backend
        const result = await db.runTransaction(async (t) => {
            const docSnap = await t.get(mbRef);
            if (!docSnap.exists) {
                throw new Error("Caja Sorpresa no encontrada.");
            }

            const data = docSnap.data();
            if (data.status !== "pending") {
                throw new Error("Esta caja ya fue jugada o expiró.");
            }

            const now = adminApp.firestore.Timestamp.now();
            if (data.expiresAt && data.expiresAt.toDate() < now.toDate()) {
                throw new Error("El tiempo límite para abrir esta caja ha expirado.");
            }

            const configSnap = await t.get(db.collection("config").doc("general"));
            const configData = configSnap.exists ? configSnap.data() : {};
            const mysteryBoxConfig = configData?.mysteryBox || {};
            const simOffsetDays = configData?.enableDateSimulator ? (Number(configData?.simulatedOffsetDays) || 0) : 0;
            const effectivePlayDate = new Date(now.toDate().getTime() + simOffsetDays * 24 * 60 * 60 * 1000);
            const effectivePlayTs = adminApp.firestore.Timestamp.fromDate(effectivePlayDate);

            if (!mysteryBoxConfig.enabled) {
                throw new Error("El sistema de Cajas Sorpresa no está habilitado en la configuración. Verificá en Ajustes > Motor de Sorteos que esté ACTIVADO.");
            }

            let pointsWon = 0;
            if (data.isManualBox === true) {
                const minManual = Math.max(1, Number(data.manualMinPoints ?? mysteryBoxConfig.manualMinPoints ?? 2) || 2);
                const maxManual = Math.max(minManual, Number(data.manualMaxPoints ?? mysteryBoxConfig.manualMaxPoints ?? 5) || 5);
                pointsWon = Math.floor(Math.random() * (maxManual - minManual + 1)) + minManual;
            } else {
                if (!mysteryBoxConfig.prizeScales || !mysteryBoxConfig.prizeScales.length) {
                    throw new Error("No hay escalas de premios configuradas. Verificá en Ajustes > Motor de Sorteos > Escalas de Premios que haya al menos un rango.");
                }

                const random = Math.random() * 100;
                let cumulative = 0;
                let selectedScale = mysteryBoxConfig.prizeScales[mysteryBoxConfig.prizeScales.length - 1];

                for (const scale of mysteryBoxConfig.prizeScales) {
                    cumulative += scale.probabilityPct;
                    if (random <= cumulative) {
                        selectedScale = scale;
                        break;
                    }
                }

                pointsWon = Math.floor(Math.random() * (selectedScale.maxPoints - selectedScale.minPoints + 1)) + selectedScale.minPoints;
            }

            let userDoc = null;
            let userRef = null;
            if (data.clientId) {
                userRef = db.collection("users").doc(data.clientId);
                userDoc = await t.get(userRef);
            }

            t.update(mbRef, {
                status: "played",
                pointsWon,
                playedAt: effectivePlayTs
            });

            let hasUser = false;
            if (userRef && userDoc && userDoc.exists) {
                hasUser = true;
                const userData = userDoc.data();
                const expDays = Number(mysteryBoxConfig.pointsExpirationDays || 15);
                const expDate = new Date(effectivePlayDate.getTime() + expDays * 24 * 60 * 60 * 1000);
                expDate.setHours(12, 0, 0, 0);

                const newPoints = (Number(userData.points ?? userData.puntos) || 0) + pointsWon;

                t.update(userRef, {
                    points: (userData.points || 0) + pointsWon,
                    puntos: (userData.puntos ?? userData.points ?? 0) + pointsWon,
                    updatedAt: adminApp.firestore.FieldValue.serverTimestamp()
                });

                const historyRef = db.collection("users").doc(data.clientId).collection("points_history").doc();
                t.set(historyRef, {
                    type: "credit",
                    amount: pointsWon,
                    date: effectivePlayTs,
                    concept: data.isManualBox ? "Premio Caja Sorpresa (Mostrador)" : "Premio Caja Sorpresa",
                    moneySpent: 0,
                    source: data.isManualBox ? "caja_sorpresa_muestra" : "caja_sorpresa",
                    expiresAt: adminApp.firestore.Timestamp.fromDate(expDate),
                    remainingPoints: pointsWon,
                    balanceAfter: newPoints
                });
            }

            return {
                pointsWon,
                clientId: hasUser ? data.clientId : null,
                effectivePlayDate
            };
        });

        // Sincronizar caché de vencimientos con formato unificado (Timestamp + hora Argentina + nextExpirationAmount)
        if (result.clientId) {
            const updateExpFn = deps.updateNextExpirationDate || updateNextExpirationDate;
            await updateExpFn(db, result.clientId, result.effectivePlayDate).catch((e) =>
                console.error("[play-mystery-box] Error updating expiration cache:", e)
            );
        }

        return res.status(200).json({ ok: true, pointsWon: result.pointsWon });
    } catch (e) {
        console.error("Error playing mystery box:", e);
        return res.status(400).json({ ok: false, error: e.message || "Error interno al procesar el premio." });
    }
}
