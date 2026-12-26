// /api/engine-campaigns.js
// Gestor de campañas: Maneja el auto-despacho (broadcast) y mantenimiento de campañas activas.

import admin from "firebase-admin";
import nodemailer from "nodemailer";
import { buildHtmlLayout } from "../utils/emailLayout.js";
import { getEffectiveDate, isInsideTimeWindow } from "../utils/timeUtils.js";
import {
    applyStrictCors,
    extractApiKeyHeader,
    extractBearerToken,
    isValidApiSecret,
    resolveAuthenticatedCaller,
    verifyQStashJwt
} from "../utils/authUtils.js";

const DEFAULT_TEMPLATES = {
    campaign: "🚀 ¡Nueva Campaña!: {titulo}. {descripcion}. ¡No te la pierdas! 🔥",
    offer: "🔥 ¡Oferta Especial! {titulo}: {detalle}. Válido hasta el {vencimiento}. 📢",
    flashOffer: "⚡ ¡OFERTA FLASH! {titulo}: {detalle}. Solo disponible hoy hasta las {horario} hs. 🔥"
};

function createMailTransporter() {
    return nodemailer.createTransport({
        service: "gmail",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
}

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getAbsoluteUrl(url, baseUrl) {
    const clean = String(url || "").trim();
    if (!clean) return "";
    if (/^https?:\/\//i.test(clean)) return clean;
    if (!clean.startsWith("/") || clean.startsWith("//")) return "";
    const base = String(baseUrl || "").replace(/\/$/, "");
    return `${base}${clean}`;
}

function initFirebaseAdmin() {
    if (!admin.apps.length) {
        const credsRaw = (process.env.GOOGLE_CREDENTIALS_JSON || "").trim();
        if (!credsRaw) {
            console.error("[Firebase Admin Campaigns] MISSING GOOGLE_CREDENTIALS_JSON");
            throw new Error("Missing credentials.");
        }
        let creds;
        try {
            creds = JSON.parse(credsRaw);
        } catch {
            creds = JSON.parse(credsRaw.replace(/\\n/g, "\n"));
        }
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

/**
 * Ejecuta el motor de campañas programadas y mantenimiento preventivo.
 * Reglas estrictas:
 * - Nada automático se ejecuta o envía fuera de la ventana horaria del panel (incluidas Flash).
 * - Solo lee `users` si efectivamente hay una campaña lista para difundir.
 * - Solo escribe en `audit_logs` cuando hay difusiones reales, desactivaciones o errores.
 */
export async function executeCampaignsEngine({
    db,
    app = admin,
    config: providedConfig = null,
    now: providedNow = null,
    reqHost = "",
    triggerSource = "auto",
    isManualSim = false,
    simulatedDateParam = null,
    transporterOverride = null
}) {
    const configSnap = providedConfig ? null : await db.collection("config").doc("general").get();
    const config = providedConfig || (configSnap?.exists ? configSnap.data() : {
        enableDuplicateControl: true,
        messaging: { engineAllowedStartHour: "09:00", engineAllowedEndHour: "22:00" }
    });

    const now = providedNow || (await getEffectiveDate(db, simulatedDateParam));
    const arFormatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Argentina/Buenos_Aires",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    const todayStr = arFormatter.format(now);
    const todayDay = now.getDay();

    const startConfig = config.messaging?.engineAllowedStartHour ?? "09:00";
    const endConfig = config.messaging?.engineAllowedEndHour ?? "22:00";
    const isWithinNotificationWindow = isInsideTimeWindow(startConfig, endConfig, now);

    let executorDetail = "SISTEMA (Auto)";
    if (triggerSource === "dashboard" || triggerSource === "sidebar_manual" || triggerSource === "manual") {
        executorDetail = "SISTEMA (Panel)";
    } else if (triggerSource === "qstash") {
        executorDetail = "SISTEMA (QStash)";
    } else if (triggerSource === "pwa") {
        executorDetail = "SISTEMA (PWA)";
    }
    if (simulatedDateParam) {
        executorDetail = `SIMULADOR (${executorDetail.replace("SISTEMA ", "")})`;
    }

    const updateHeartbeat = async (extra = {}) => {
        try {
            await db.collection("config").doc("campaignCheck").set({
                lastRunDate: todayStr,
                lastRunTimestamp: admin.firestore.Timestamp.fromDate(now),
                trigger: triggerSource,
                insideWindow: isWithinNotificationWindow,
                ...extra
            }, { merge: true });
        } catch (hbErr) {
            console.error("[Engine-Campaigns] Heartbeat error:", hbErr?.message);
        }
    };

    // Todo envío o vencimiento automático espera al horario configurado en el panel (incluidas Flash).
    if (!isWithinNotificationWindow && !isManualSim) {
        await updateHeartbeat({ skipped: true, reason: "outside_window", notified: 0, deactivated: 0 });
        return {
            ok: true,
            skipped: true,
            reason: "Fuera de ventana horaria",
            results: { processed: 0, notified: 0, deactivated: 0, skipped: 0, details: [] }
        };
    }

    if (config.simulationConfig?.campaigns === false && !isManualSim) {
        await updateHeartbeat({ skipped: true, reason: "simulator_disabled", notified: 0, deactivated: 0 });
        return {
            ok: true,
            skipped: true,
            reason: "Campañas desactivadas en el simulador",
            results: { processed: 0, notified: 0, deactivated: 0, skipped: 0, details: [] }
        };
    }

    const results = {
        processed: 0,
        notified: 0,
        deactivated: 0,
        skipped: 0,
        details: []
    };

    try {
        const snapshot = await db.collection("campanas").where("active", "==", true).get();

        // Cache lazy de usuarios para no leer `users` si ninguna campaña dispara en este pulso.
        let cachedUsersPayload = null;
        const loadUsersOnce = async () => {
            if (cachedUsersPayload) return cachedUsersPayload;
            const usersSnap = await db.collection("users").get();
            const userDocs = [];
            usersSnap.forEach((u) => {
                const uData = u.data();
                if (uData.role === "admin") return;
                const validTokens = (uData.fcmTokens || [])
                    .map((t) => (typeof t === "object" && t !== null ? t.token : t))
                    .filter((t) => t && typeof t === "string" && t.length > 10);
                userDocs.push({
                    id: u.id,
                    ref: u.ref,
                    data: uData,
                    validTokens,
                    email: uData.email || "",
                    name: uData.name || uData.nombre || "Socio"
                });
            });
            cachedUsersPayload = userDocs;
            return cachedUsersPayload;
        };

        const transporter = transporterOverride || createMailTransporter();
        const PWA_URL = process.env.PWA_URL || (reqHost ? `https://${reqHost}` : "");
        const iconUrl = config.logoUrl ? getAbsoluteUrl(config.logoUrl, PWA_URL) : "";

        for (const doc of snapshot.docs) {
            const camp = doc.data();
            const campId = doc.id;
            results.processed++;

            // --- A. MANTENIMIENTO PREVENTIVO (Dentro de horario; las vencidas de noche se marcan al día siguiente) ---
            if (camp.endDate && camp.endDate < todayStr) {
                await doc.ref.update({ active: false });
                results.deactivated++;
                continue;
            }

            if (!camp.isFlash && camp.endDate === todayStr && camp.endTime) {
                const [endH, endM] = camp.endTime.split(":").map(Number);
                const endTimeDate = new Date(now);
                endTimeDate.setHours(endH, endM, 0, 0);

                if (now > endTimeDate) {
                    await doc.ref.update({ active: false });
                    results.deactivated++;
                    continue;
                }
            }

            // --- B. DIFUSIÓN AUTOMÁTICA ---
            if (!camp.autoBroadcast) {
                results.skipped++;
                continue;
            }

            if (camp.broadcastSentAt === todayStr && !isManualSim) {
                results.skipped++;
                continue;
            }

            if (!camp.isFlash) {
                const hasBeenSentBefore = !!camp.broadcastSentAt;
                const isScheduledForToday =
                    Array.isArray(camp.additionalBroadcastDates) &&
                    camp.additionalBroadcastDates.includes(todayStr);

                if (hasBeenSentBefore && !isScheduledForToday && !isManualSim) {
                    results.skipped++;
                    continue;
                }
            }

            const campStartDate = camp.startDate || camp.flashDate || null;
            if (campStartDate && campStartDate > todayStr) {
                results.skipped++;
                continue;
            }

            const targetDays = camp.isFlash ? camp.flashDays : camp.daysOfWeek;
            if (Array.isArray(targetDays) && targetDays.length > 0 && !targetDays.includes(todayDay)) {
                results.skipped++;
                continue;
            }

            if (camp.startTime) {
                const [startH, startM] = camp.startTime.split(":").map(Number);
                const startTimeDate = new Date(now);
                startTimeDate.setHours(startH, startM, 0, 0);

                if (camp.isFlash) {
                    const leadMins = camp.broadcastLeadMins || 0;
                    startTimeDate.setMinutes(startTimeDate.getMinutes() - leadMins);
                }

                if (now < startTimeDate && !isManualSim) {
                    results.skipped++;
                    continue;
                }

                if (camp.isFlash) {
                    const sixHoursLater = new Date(startTimeDate);
                    sixHoursLater.setHours(sixHoursLater.getHours() + 6);
                    if (now > sixHoursLater && !isManualSim) {
                        results.skipped++;
                        continue;
                    }
                }
            }

            // --- EJECUCIÓN DEL BROADCAST ---
            console.log(`[Engine-Campaigns] Executing Broadcast for: ${camp.name}`);

            const tituloCamp = camp.isFlash ? (camp.flashTitle || camp.title || camp.name) : (camp.title || camp.name);
            const descCamp = camp.isFlash ? (camp.flashDescription || camp.description || "") : (camp.description || "");
            const premio = camp.rewardText || (camp.rewardValue ? camp.rewardValue.toString() : "");
            const puntos = camp.rewardValue ? camp.rewardValue.toString() : "";
            const horario = camp.endTime || "23:59";
            const hora_inicio = camp.startTime || "";
            const vencimiento = camp.endDate
                ? new Date(camp.endDate + "T00:00:00").toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" })
                : "agotar stock";

            let template = "";
            let msg = "";
            if (camp.isFlash) {
                template = config.messaging?.templates?.flashOffer || DEFAULT_TEMPLATES.flashOffer;
                msg = template
                    .replace(/{titulo}/g, tituloCamp)
                    .replace(/{detalle}/g, descCamp || (premio ? `¡${premio}!` : ""))
                    .replace(/{descripcion}/g, descCamp)
                    .replace(/{horario}/g, horario)
                    .replace(/{hora_inicio}/g, hora_inicio)
                    .replace(/{premio}/g, premio)
                    .replace(/{puntos}/g, puntos);
            } else if (camp.rewardType === "INFO" || camp.rewardType === "TEXT") {
                template = config.messaging?.templates?.offer || DEFAULT_TEMPLATES.offer;
                msg = template
                    .replace(/{titulo}/g, tituloCamp)
                    .replace(/{detalle}/g, descCamp || (premio ? `¡${premio}!` : ""))
                    .replace(/{descripcion}/g, descCamp)
                    .replace(/{vencimiento}/g, vencimiento)
                    .replace(/{premio}/g, premio)
                    .replace(/{puntos}/g, puntos);
            } else {
                template = config.messaging?.templates?.campaign || DEFAULT_TEMPLATES.campaign;
                msg = template
                    .replace(/{titulo}/g, tituloCamp)
                    .replace(/{descripcion}/g, descCamp || "¡Sumá más puntos!")
                    .replace(/{detalle}/g, descCamp || "¡Sumá más puntos!")
                    .replace(/{premio}/g, premio)
                    .replace(/{puntos}/g, puntos)
                    .replace(/{vencimiento}/g, vencimiento);
            }

            msg = msg
                .replace(/{hora_inicio}/g, hora_inicio)
                .replace(/{horario}/g, horario)
                .replace(/{descripcion}/g, descCamp)
                .replace(/{titulo}/g, tituloCamp);

            const title = camp.isFlash
                ? "⚡ ¡OFERTA FLASH!"
                : (camp.rewardType === "INFO" || camp.rewardType === "TEXT" ? "🎁 ¡Oferta Especial!" : "🚀 ¡Nueva Campaña!");
            const body = msg;
            const url = camp.link || "/";

            const userDocs = await loadUsersOnce();
            if (userDocs.length === 0) {
                results.skipped++;
                continue;
            }

            try {
                // Candado anti-duplicados atómico
                const shouldBroadcast = await db.runTransaction(async (transaction) => {
                    const freshDoc = await transaction.get(doc.ref);
                    if (!freshDoc.exists) return false;

                    const freshData = freshDoc.data();
                    if (freshData.broadcastSentAt === todayStr && !isManualSim) {
                        return false;
                    }

                    transaction.update(doc.ref, { broadcastSentAt: todayStr });
                    return true;
                });

                if (!shouldBroadcast) {
                    console.log(`[Engine-Campaigns] Carrera evitada. Campaña ${camp.name} ya enviada hoy.`);
                    results.skipped++;
                    continue;
                }

                // 1. Push individualizado
                let totalPushTokens = 0;
                if (config.messaging?.pushEnabled !== false) {
                    const messages = [];
                    userDocs.forEach((u) => {
                        const personalizedBody = body
                            .replace(/{nombre}/g, u.name.split(" ")[0])
                            .replace(/{nombre_completo}/g, u.name);

                        u.validTokens.forEach((token) => {
                            totalPushTokens++;
                            messages.push({
                                token,
                                data: {
                                    id: db.collection("_ids").doc().id,
                                    title,
                                    body: personalizedBody,
                                    url,
                                    click_action: url,
                                    type: "campaign",
                                    icon: iconUrl,
                                    badge: iconUrl
                                },
                                notification: { title, body: personalizedBody },
                                android: {
                                    priority: "high",
                                    notification: {
                                        sound: "default",
                                        channelId: "fidelidad-notif-channel"
                                    }
                                },
                                webpush: {
                                    headers: { Urgent: "high" },
                                    fcmOptions: { link: `${PWA_URL}${url.startsWith("/") ? url : "/" + url}` }
                                }
                            });
                        });
                    });

                    if (messages.length > 0 && app?.messaging) {
                        for (let i = 0; i < messages.length; i += 500) {
                            const chunk = messages.slice(i, i + 500);
                            try {
                                await app.messaging().sendEach(chunk);
                            } catch (pError) {
                                console.error("[Engine-Campaigns] Push chunk error:", pError.message);
                            }
                        }
                    }
                }

                // 2. Emails directos (reutilizando u.id ya cargado, sin re-consultar users)
                const emailableUsers = userDocs.filter((u) => Boolean(u.email));
                if (emailableUsers.length > 0 && config.messaging?.emailEnabled !== false && process.env.SMTP_USER && process.env.SMTP_PASS) {
                    const emailPromises = emailableUsers.map(async (u) => {
                        const personalizedBody = body
                            .replace(/{nombre}/g, u.name.split(" ")[0])
                            .replace(/{nombre_completo}/g, u.name);
                        const safeTitle = escapeHtml(title);
                        const safeBodyHtml = escapeHtml(personalizedBody).replace(/\n/g, "<br/>");
                        const safeActionHref = (url && url !== "/") ? escapeHtml(getAbsoluteUrl(url, PWA_URL)) : "";
                        const htmlContent = buildHtmlLayout(
                            `<div style="color:#333">
                                <h2 style="color:#6366f1;margin-top:0">${safeTitle}</h2>
                                <p style="font-size:16px;line-height:1.6">${safeBodyHtml}</p>
                                ${safeActionHref ? `<p><a href="${safeActionHref}" style="background:#6366f1;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Ver Oferta</a></p>` : ""}
                             </div>`,
                            config
                        );

                        try {
                            const sendInfo = await transporter.sendMail({
                                from: `"${config.siteName || "Club Fidelidad"}" <${process.env.SMTP_USER}>`,
                                to: u.email,
                                subject: title,
                                html: htmlContent
                            });

                            return db.collection("audit_logs").add({
                                timestamp: admin.firestore.Timestamp.fromDate(now),
                                type: "email_notification",
                                status: "success",
                                summary: `Email enviado a ${u.name} (${u.email}): "${title}"`,
                                details: [{ userId: u.id, userName: u.name, to: u.email, subject: title, messageId: sendInfo.messageId, campName: camp.name }],
                                executor: executorDetail,
                                simulated: !!simulatedDateParam
                            });
                        } catch (e) {
                            console.error(`[Engine-Campaigns] Campaign email error for ${u.email}:`, e.message);
                            return db.collection("audit_logs").add({
                                timestamp: admin.firestore.Timestamp.fromDate(now),
                                type: "campaign_email_failed",
                                status: "failed",
                                summary: `Error al enviar email a ${u.name} (${u.email})`,
                                details: [{ email: u.email, error: e.message, campName: camp.name }],
                                executor: executorDetail,
                                simulated: !!simulatedDateParam
                            });
                        }
                    });
                    await Promise.allSettled(emailPromises);
                }

                // 3. Inbox
                if (config.messaging?.inboxEnabled !== false) {
                    const inboxBatch = db.batch();
                    userDocs.forEach((u) => {
                        const inboxRef = u.ref.collection("inbox").doc();
                        const personalizedBody = body
                            .replace(/{nombre}/g, u.name.split(" ")[0])
                            .replace(/{nombre_completo}/g, u.name);
                        inboxBatch.set(inboxRef, {
                            title,
                            body: personalizedBody,
                            url,
                            type: "campaign",
                            read: false,
                            date: admin.firestore.Timestamp.fromDate(now),
                            sentAt: admin.firestore.Timestamp.fromDate(now),
                            status: "sent"
                        });
                    });
                    await inboxBatch.commit();
                }

                results.notified++;
                results.details.push({ id: campId, name: camp.name, tokens: totalPushTokens });

                // Auditoría real para que GlobalAlerts muestre la alerta de CSV pendiente
                const affected = userDocs.map((u) => ({ id: u.id, name: u.name, email: u.email }));
                await db.collection("audit_logs").add({
                    timestamp: admin.firestore.Timestamp.fromDate(now),
                    type: "campaign_broadcast",
                    status: "success",
                    summary: `Difusión automática: ${camp.name}`,
                    details: [{
                        campId,
                        notifiedCount: totalPushTokens,
                        userCount: userDocs.length,
                        affectedUsers: affected,
                        title,
                        trigger: triggerSource || "auto",
                        action: "campaign_broadcasted",
                        campName: camp.name,
                        timestamp: now.toISOString()
                    }],
                    executor: executorDetail,
                    simulated: !!simulatedDateParam
                });
            } catch (err) {
                console.error(`Error broadcasting campaign ${campId}:`, err);
                results.details.push({ id: campId, name: camp.name, error: err.message });
            }
        }

        // Registrar en audit_logs SOLO si efectivamente se difundió o desactivó al menos una campaña
        if (results.notified > 0 || results.deactivated > 0) {
            await db.collection("audit_logs").add({
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                type: "campaign_engine_execution",
                status: "success",
                summary: `Motor de campañas: ${results.notified} difusión(es), ${results.deactivated} desactivada(s).`,
                details: [results],
                executor: executorDetail,
                triggerSource,
                simulated: !!simulatedDateParam
            });
        }

        await updateHeartbeat({ skipped: false, notified: results.notified, deactivated: results.deactivated });

        return { ok: true, skipped: false, results };
    } catch (error) {
        console.error("[Engine-Campaigns] Fatal Error:", error);
        try {
            await db.collection("audit_logs").add({
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                type: "campaign_engine_execution",
                status: "failed",
                summary: `Falla en motor de campañas: ${error.message}`,
                executor: executorDetail,
                triggerSource,
                simulated: !!simulatedDateParam
            });
        } catch (auditErr) {
            console.error("Failed to record audit error:", auditErr);
        }
        throw error;
    }
}

export default async function handler(req, res) {
    applyStrictCors(req, res, "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(200).end();

    const SECRET = (process.env.API_SECRET_KEY || "").trim();
    const CRON_SECRET = (process.env.CRON_SECRET || "").trim();
    const apiKey = extractApiKeyHeader(req);
    const bearer = extractBearerToken(req);
    const upstashSig = req.headers["upstash-signature"] || req.headers["Upstash-Signature"];

    const qstashVerify = upstashSig
        ? verifyQStashJwt(upstashSig, [process.env.QSTASH_CURRENT_SIGNING_KEY, process.env.QSTASH_NEXT_SIGNING_KEY])
        : { ok: false };

    const app = initFirebaseAdmin();
    const db = app.firestore();

    const hasCronAuth = Boolean(CRON_SECRET && isValidApiSecret(bearer, CRON_SECRET));

    let authorized = Boolean(
        qstashVerify.ok ||
        isValidApiSecret(apiKey, SECRET) ||
        isValidApiSecret(bearer, SECRET) ||
        hasCronAuth
    );

    if (!authorized && bearer) {
        const caller = await resolveAuthenticatedCaller(db, app.auth(), req, { allowedRoles: ["admin", "editor"] });
        authorized = caller.isAdminOrEditor;
    }

    if (!authorized) {
        return res.status(401).json({ ok: false, error: "Unauthorized" });
    }

    if (req.query?.mode === "downloadCSV") {
        try {
            const campId = req.query.campId || req.body?.campId;
            if (!campId) return res.status(400).json({ ok: false, error: "campId is required" });
            const campDoc = await db.collection("campanas").doc(campId).get();
            if (!campDoc.exists) return res.status(404).json({ ok: false, error: "Campaign not found" });
            const bonus = campDoc.data();
            const configDoc = await db.collection("config").doc("general").get();
            const configObj = configDoc.exists ? configDoc.data() : {};

            let template = "";
            if (bonus.isFlash) {
                template = configObj?.messaging?.templates?.flashOffer || DEFAULT_TEMPLATES.flashOffer;
            } else if (bonus.rewardType === "INFO" || bonus.rewardType === "TEXT") {
                template = configObj?.messaging?.templates?.offer || DEFAULT_TEMPLATES.offer;
            } else {
                template = configObj?.messaging?.templates?.campaign || DEFAULT_TEMPLATES.campaign;
            }

            const usersSnap = await db.collection("users").get();
            let csvContent = "Nombre,Telefono,Mensaje\n";
            usersSnap.forEach((docSnap) => {
                const data = docSnap.data();
                const rawPhone = data.phone || data.telefono || "";
                if (data.role === "admin" || !rawPhone) return;
                let phoneNum = String(rawPhone).replace(/\D/g, "");
                if (!phoneNum.startsWith("54") && phoneNum.length === 10) phoneNum = "549" + phoneNum;
                const userName = data.name || data.nombre || "";
                const firstName = userName.split(" ")[0];
                let msg = template.replace(/{nombre}/g, firstName).replace(/{nombre_completo}/g, userName);
                if (bonus.isFlash) {
                    const horario = bonus.endTime || "23:59";
                    const hora_inicio = bonus.startTime || "00:00";
                    msg = msg.replace(/{titulo}/g, bonus.flashTitle || bonus.title || bonus.name)
                        .replace(/{detalle}/g, bonus.flashDescription || bonus.description || (bonus.rewardText ? `¡${bonus.rewardText}!` : ""))
                        .replace(/{horario}/g, horario)
                        .replace(/{hora_inicio}/g, hora_inicio);
                } else if (bonus.rewardType === "INFO" || bonus.rewardType === "TEXT") {
                    const vencimiento = bonus.endDate ? new Date(bonus.endDate + "T00:00:00").toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" }) : "agotar stock";
                    msg = msg.replace(/{titulo}/g, bonus.title || bonus.name)
                        .replace(/{detalle}/g, bonus.description || (bonus.rewardText ? `¡${bonus.rewardText}!` : ""))
                        .replace(/{vencimiento}/g, vencimiento);
                } else {
                    msg = msg.replace(/{titulo}/g, bonus.title || bonus.name)
                        .replace(/{descripcion}/g, bonus.description || "");
                }
                const escapeCSV = (str) => `"${String(str).replace(/"/g, '""')}"`;
                csvContent += `${escapeCSV(userName)},${phoneNum},${escapeCSV(msg)}\n`;
            });
            return res.status(200).json({ ok: true, csvContent });
        } catch (error) {
            console.error("Error generating CSV:", error);
            return res.status(500).json({ ok: false, error: error.message });
        }
    }

    try {
        const simulatedDateStr = req.body?.simulatedDate || req.query?.simulatedDate || null;
        const triggerSource = req.query?.trigger || req.body?.trigger || (qstashVerify.ok ? "qstash" : "api");
        const isManualSim = req.body?.isManual === true || req.query?.isManual === "true" || req.query?.ignoreDeduplication === "true";

        const out = await executeCampaignsEngine({
            db,
            app,
            reqHost: req.headers?.host || "",
            triggerSource,
            isManualSim,
            simulatedDateParam: simulatedDateStr
        });

        return res.status(200).json(out);
    } catch (error) {
        return res.status(500).json({ ok: false, error: error.message });
    }
}
