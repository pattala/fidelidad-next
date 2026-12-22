import admin from "firebase-admin";
import nodemailer from "nodemailer";
import { buildHtmlLayout } from "../utils/emailLayout.js";
import { getEffectiveDate, isInsideTimeWindow } from "../utils/timeUtils.js";
import { updateNextExpirationDate } from "../utils/_expiration-utils.js";
import {
    applyStrictCors,
    extractApiKeyHeader,
    extractBearerToken,
    isValidApiSecret,
    resolveAuthenticatedCaller,
    verifyQStashJwt
} from "../utils/authUtils.js";
import { pruneOperationalAuditLogs } from "../utils/auditUtils.js";
import { executeCampaignsEngine } from "./engine-campaigns.js";

// ---------- Inicialización Firebase Admin ----------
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
    try { admin.firestore().settings?.({ preferRest: true }); } catch (_) {}
    return admin;
}

function createMailTransporter() {
    return nodemailer.createTransport({
        service: "gmail",
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        },
        tls: { rejectUnauthorized: false }
    });
}

function getAbsoluteUrl(url, baseUrl) {
    if (!url) return "";
    if (url.startsWith("http")) return url;
    const base = (baseUrl || "").replace(/\/$/, "");
    return `${base}${url.startsWith("/") ? url : `/${url}`}`;
}

function formatDateToDisplay(dateStr) {
    if (!dateStr || typeof dateStr !== "string" || !dateStr.includes("-")) return dateStr;
    const parts = dateStr.split("-");
    if (parts.length !== 3) return dateStr;
    const [y, m, d] = parts;
    return `${d}/${m}/${y}`;
}

export default async function handler(req, res, deps = {}) {
    applyStrictCors(req, res, "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(200).end();

    const simulatedDateStr = req.body?.simulatedDate || req.query?.simulatedDate || null;
    const rawTrigger = String(req.body?.source || req.query?.source || req.query?.trigger || "auto").trim();
    const triggerSource = rawTrigger || "auto";
    const skipDuplicityCheck = req.query?.ignoreDeduplication === "true" || req.body?.ignoreDeduplication === true;
    const mode = String(req.query?.mode || "daily").trim();

    const apiKey = extractApiKeyHeader(req);
    const bearer = extractBearerToken(req);
    const cronHeader = req.headers["x-vercel-cron"] || req.headers["X-Vercel-Cron"];
    const upstashSig = req.headers["upstash-signature"] || req.headers["Upstash-Signature"];
    const legacyQstashHeader = req.headers["x-qstash-signature"];
    const SECRET = (deps.apiSecretKey !== undefined ? deps.apiSecretKey : process.env.API_SECRET_KEY || "").trim();

    const qstashVerify = upstashSig
        ? verifyQStashJwt(upstashSig, [
            deps.qstashCurrentKey ?? process.env.QSTASH_CURRENT_SIGNING_KEY,
            deps.qstashNextKey ?? process.env.QSTASH_NEXT_SIGNING_KEY
        ])
        : { ok: false };

    try {
        const app = deps.app || initFirebaseAdmin();
        const db = deps.db || app.firestore();
        const authService = deps.auth || app.auth?.();
        const transporter = deps.transporter || createMailTransporter();
        const runCampaignsFn = deps.runCampaignsFn || executeCampaignsEngine;

        // Rechazar gatillo de la vieja extensión de Chrome si no viene autenticado con secreto/admin
        let caller = { ok: false, email: "", isAdminOrEditor: false };
        if (bearer && !isValidApiSecret(bearer, SECRET)) {
            caller = await resolveAuthenticatedCaller(db, authService, req, { allowedRoles: ["admin", "editor"] });
        }

        const hasSecretAuth = isValidApiSecret(apiKey, SECRET) || isValidApiSecret(bearer, SECRET);
        const compatModeEnabled = (deps.strictQStashAuth ?? process.env.STRICT_QSTASH_AUTH) !== "true";
        const isCompatQStash = !qstashVerify.ok && compatModeEnabled && (triggerSource === "qstash" || Boolean(legacyQstashHeader));

        const isAuthorized = Boolean(
            cronHeader ||
            qstashVerify.ok ||
            hasSecretAuth ||
            caller.isAdminOrEditor ||
            isCompatQStash
        );

        if (!isAuthorized) {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }

        if (isCompatQStash) {
            console.warn("[Engine-Daily][AUTH_COMPAT] Ejecutando llamada QStash sin header Upstash-Signature verificado (modo transición). Verificar signing key en Upstash Console.");
        }

        const configSnap = await db.collection("config").doc("general").get();
        if (!configSnap.exists) return res.status(404).json({ ok: false, error: "Config not found" });
        const config = configSnap.data();

        let executorDetail = "SISTEMA (Auto)";
        if (triggerSource === "dashboard" || triggerSource === "sidebar_manual") {
            executorDetail = caller.email ? `Panel (${caller.email})` : "SISTEMA (Panel)";
        } else if (qstashVerify.ok || isCompatQStash || triggerSource === "qstash") {
            executorDetail = "SISTEMA (QStash)";
        } else if (cronHeader) {
            executorDetail = "SISTEMA (Cron Vercel)";
        }

        if (simulatedDateStr) {
            executorDetail = `SIMULADOR (${executorDetail.replace("SISTEMA ", "")})`;
        }

        const getEffDateFn = deps.getEffectiveDate || getEffectiveDate;
        const referenceDate = await getEffDateFn(db, simulatedDateStr);
        const y = referenceDate.getFullYear();
        const m = String(referenceDate.getMonth() + 1).padStart(2, "0");
        const d = String(referenceDate.getDate()).padStart(2, "0");
        const todayStr = `${y}-${m}-${d}`;
        const currentHour = referenceDate.getHours();

        // Ventana horaria unificada (09:00 a 22:00 si no estuviera configurada)
        const startConfig = config.messaging?.engineAllowedStartHour ?? "09:00";
        const endConfig = config.messaging?.engineAllowedEndHour ?? "22:00";
        const isInsideWindow = isInsideTimeWindow(startConfig, endConfig, referenceDate);

        let isTriggerEnabled = true;
        if ((triggerSource === "qstash" || qstashVerify.ok) && config.messaging?.enableQStashTrigger === false) {
            isTriggerEnabled = false;
        }
        if (triggerSource === "dashboard" && config.messaging?.enableDashboardTrigger === false) {
            isTriggerEnabled = false;
        }

        // Latido Watchdog: siempre actualiza 1 documento fijo sin ensuciar audit_logs
        try {
            await db.collection("config").doc("engineCheck").set({
                lastRunTimestamp: admin.firestore.FieldValue.serverTimestamp(),
                lastRunDate: todayStr,
                trigger: triggerSource,
                insideWindow: isInsideWindow,
                qstashSignatureVerified: qstashVerify.ok,
                simulated: !!simulatedDateStr
            }, { merge: true });
        } catch (e) {
            console.error("Error writing heartbeat:", e);
        }

        // Regla estricta: fuera de horario configurado NO se procesa ni envía nada (ni cumpleaños, ni vencimientos, ni campañas/Flash).
        const isManual = triggerSource === "sidebar_manual" || Boolean(simulatedDateStr) || req.body?.isManual === true || req.query?.isManual === "true";
        if (!isManual && (!isInsideWindow || !isTriggerEnabled)) {
            const reason = !isInsideWindow
                ? `Fuera de ventana horaria (${currentHour}hs)`
                : `Gatillo ${triggerSource} desactivado`;
            return res.status(200).json({
                ok: true,
                skipped: true,
                reason,
                insideWindow: isInsideWindow
            });
        }

        // Leer estado del día UNA sola vez
        let processedAlerts = {};
        let alreadyExecuted = false;
        try {
            const statusSnap = await db.collection("audit_logs").doc(`daily_alerts_${todayStr}`).get();
            if (statusSnap.exists) {
                processedAlerts = statusSnap.data().actions || {};
                alreadyExecuted = statusSnap.data().status === "success";
            }
        } catch (e) {
            console.error("Error fetching daily status:", e);
        }

        const skipSideEffects = alreadyExecuted && !skipDuplicityCheck;
        const results = {
            birthdays: 0,
            expirations: 0,
            petAlerts: 0,
            details: [],
            errors: []
        };

        // Si lo diario aún no corrió hoy (o se fuerza manualmente), procesar cumpleaños, vencimientos y mascotas.
        // En pulsos posteriores del mismo día saltea este bloque por completo (0 lecturas a users, 0 audit_logs repetidos).
        if (!skipSideEffects) {
            const todayMD = `${String(referenceDate.getMonth() + 1).padStart(2, "0")}-${String(referenceDate.getDate()).padStart(2, "0")}`;
            const currentYear = referenceDate.getFullYear().toString();
            const recordTimestamp = simulatedDateStr ? admin.firestore.Timestamp.fromDate(referenceDate) : admin.firestore.FieldValue.serverTimestamp();
            const PWA_URL = process.env.PWA_URL || (req.headers?.host ? `https://${req.headers.host}` : "");
            const iconUrl = config.logoUrl ? getAbsoluteUrl(config.logoUrl, PWA_URL) : "";

            // 1. PROCESAR CUMPLEAÑOS
            const usersSnap = await db.collection("users").where("birthDate", "!=", "").get();
            const birthdayUsers = usersSnap.docs.filter((docSnap) => {
                const bDate = docSnap.data().birthDate;
                if (!bDate || typeof bDate !== "string") return false;

                let normalized = bDate;
                const separator = bDate.includes("/") ? "/" : (bDate.includes("-") ? "-" : null);
                if (separator) {
                    const parts = bDate.split(separator).map((p) => p.trim());
                    if (parts.length >= 2) {
                        let day;
                        let month;
                        if (parts[0].length === 4) {
                            month = parts[1];
                            day = parts[2];
                        } else {
                            day = parts[0];
                            month = parts[1];
                        }
                        if (day && month) {
                            normalized = `${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
                        }
                    }
                }
                return normalized.endsWith(todayMD);
            });

            for (const userDoc of birthdayUsers) {
                try {
                    const userData = userDoc.data();
                    if (userData.role === "admin") continue;
                    const simCfg = config?.simulationConfig || { birthdays: true, expirations: true, petAlerts: true, campaigns: true };
                    const skipBirthdays = simCfg.birthdays === false;
                    const alreadyGreeted = userData.lastBirthdayGreetingYear === currentYear;
                    const shouldSendGreeting = !skipBirthdays && (!alreadyGreeted || skipDuplicityCheck);

                    if (shouldSendGreeting) {
                        const birthdayPoints = Number(config?.birthdayPoints || 100);
                        const autoBonusEnabled = config?.enableBirthdayBonus === true;
                        const autoMessageEnabled = config?.enableBirthdayMessage !== false;

                        if (autoBonusEnabled && userData.lastBirthdayPointsYear !== currentYear) {
                            const historyRef = userDoc.ref.collection("points_history");
                            const expirationDate = new Date(referenceDate);
                            expirationDate.setDate(expirationDate.getDate() + 365);
                            expirationDate.setHours(12, 0, 0, 0);

                            await historyRef.add({
                                amount: birthdayPoints,
                                concept: "🎂 ¡Feliz Cumpleaños! Regalo del Club",
                                date: recordTimestamp,
                                type: "credit",
                                expiresAt: admin.firestore.Timestamp.fromDate(expirationDate),
                                remainingPoints: birthdayPoints,
                                balanceAfter: (Number(userData.points ?? userData.puntos) || 0) + birthdayPoints
                            });

                            await userDoc.ref.update({
                                points: admin.firestore.FieldValue.increment(birthdayPoints),
                                puntos: admin.firestore.FieldValue.increment(birthdayPoints),
                                lastBirthdayPointsYear: currentYear
                            });
                            updateNextExpirationDate(db, userDoc.id, referenceDate).catch(() => {});
                        }

                        if (autoMessageEnabled) {
                            const templateFull = config?.messaging?.templates?.birthday || "¡Feliz cumpleaños {nombre}! 🎂 Que tengas un gran día. Te regalamos {puntos} puntos.";
                            const templateSimple = config?.messaging?.templates?.birthdaySimple || "¡Feliz cumpleaños {nombre}! 🎂 Que tengas un gran día.";
                            const template = autoBonusEnabled ? templateFull : templateSimple;
                            const msg = template.replace(/{nombre}/g, (userData.nombre || userData.name || "").split(" ")[0]).replace(/{puntos}/g, birthdayPoints.toString());
                            const title = "¡Feliz Cumpleaños! 🎂";

                            const evChannelsBday = config.messaging?.eventConfigs?.birthday?.channels || ["push", "email"];
                            const canPushBday = config.messaging?.pushEnabled !== false && evChannelsBday.includes("push");
                            const canEmailBday = config.messaging?.emailEnabled !== false && evChannelsBday.includes("email");
                            const canInboxBday = config.messaging?.inboxEnabled !== false;

                            if (userData.fcmTokens?.length && canPushBday && app?.messaging) {
                                await app.messaging().sendEachForMulticast({
                                    tokens: userData.fcmTokens,
                                    notification: { title, body: msg },
                                    data: { title, body: msg, url: `${PWA_URL}/perfil`, icon: iconUrl, tag: "birthday" },
                                    android: {
                                        priority: "high",
                                        collapseKey: "birthday",
                                        notification: { sound: "default", channelId: "fidelidad-notif-channel", tag: "birthday" }
                                    },
                                    webpush: {
                                        headers: { Urgent: "high", Topic: "birthday" },
                                        fcmOptions: { link: `${PWA_URL}/perfil` }
                                    }
                                }).catch(() => {});
                            }

                            if (userData.email && process.env.SMTP_USER && canEmailBday) {
                                const innerHtml = `<div style="color: #333;"><h2 style="color: #db2777; margin-top: 0;">${title}</h2><p style="font-size: 16px; line-height: 1.6;">${msg}</p></div>`;
                                await transporter.sendMail({
                                    from: `"${config.siteName || "Club Fidelidad"}" <${process.env.SMTP_USER}>`,
                                    to: userData.email,
                                    subject: title,
                                    html: buildHtmlLayout(innerHtml, config)
                                }).catch(() => {});
                            }

                            if (canInboxBday) {
                                await userDoc.ref.collection("inbox").add({
                                    title,
                                    body: msg,
                                    url: "/perfil",
                                    type: "birthday",
                                    read: false,
                                    date: recordTimestamp
                                });
                            }

                            await userDoc.ref.update({ lastBirthdayGreetingYear: currentYear });
                        }
                        results.birthdays++;
                    }

                    results.details.push({
                        userId: userDoc.id,
                        userName: userData.nombre || userData.name || "Socio",
                        socioNumber: userData.socioNumber || userData.numeroSocio || "",
                        dni: userData.dni || "",
                        action: "birthday_greeting",
                        status: "success",
                        info: alreadyGreeted ? "Ya saludado (Auto)" : "Saludo procesado ahora",
                        phone: userData.phone || userData.telefono || ""
                    });
                } catch (e) {
                    results.errors.push(`Birthday ${userDoc.id}: ${e.message}`);
                }
            }

            // 2. PROCESAR VENCIMIENTOS
            // A. Ejecutar vencimientos reales
            const toExpireSnap = await db.collection("users").where("nextExpirationDate", "<=", todayStr).get();
            for (const docSnap of toExpireSnap.docs) {
                try {
                    const userData = docSnap.data();
                    if (userData.role === "admin") continue;
                    const history = docSnap.ref.collection("points_history");
                    const expiredItems = await history.where("expiresAt", "<", recordTimestamp).get();

                    let total = 0;
                    const batch = db.batch();
                    expiredItems.docs.forEach((hDoc) => {
                        const data = hDoc.data();
                        if (data.status === "expired") return;
                        const rem = data.remainingPoints !== undefined ? Number(data.remainingPoints) : Number(data.amount);
                        if (data.type === "credit" && rem > 0) {
                            total += rem;
                            batch.update(hDoc.ref, { status: "expired", remainingPoints: 0 });
                        }
                    });

                    if (total > 0) {
                        batch.update(docSnap.ref, {
                            points: admin.firestore.FieldValue.increment(-total),
                            puntos: admin.firestore.FieldValue.increment(-total),
                            nextExpirationDate: null,
                            nextExpirationAmount: 0
                        });
                        batch.set(history.doc(), {
                            amount: -total,
                            concept: "Vencimiento automático de puntos acumulados (Auto)",
                            date: recordTimestamp,
                            type: "debit",
                            isExpirationAdjustment: true
                        });
                        await batch.commit();
                        results.expirations++;
                    }

                    if (total > 0 || (userData.points || 0) > 0) {
                        const nextAmt = userData.nextExpirationAmount || userData.points || 0;
                        results.details.push({
                            userId: docSnap.id,
                            userName: userData.nombre || userData.name || "Socio",
                            socioNumber: userData.socioNumber || userData.numeroSocio || "",
                            dni: userData.dni || "",
                            action: "points_expired",
                            status: "success",
                            info: total > 0 ? `-${total} pts han vencido hoy.` : `Tiene ${nextAmt} pts por vencer pronto.`,
                            phone: userData.phone || userData.telefono || "",
                            points: total > 0 ? total : nextAmt
                        });
                    }
                } catch (e) {
                    results.errors.push(`Expiration ${docSnap.id}: ${e.message}`);
                }
            }

            // B. Detectar Vencimientos Próximos
            const warningDays = Number(config?.messaging?.expirationWarningDays || 7);
            const warningLimit = new Date(referenceDate);
            warningLimit.setDate(warningLimit.getDate() + warningDays);
            const warningLimitStr = warningLimit.toISOString().split("T")[0];

            const upcomingExpsSnap = await db.collection("users")
                .where("nextExpirationDate", ">", todayStr)
                .where("nextExpirationDate", "<=", warningLimitStr)
                .get();

            for (const docSnap of upcomingExpsSnap.docs) {
                const userData = docSnap.data();
                if (userData.role === "admin") continue;
                if ((userData.points || 0) <= 0) continue;

                const skipExpirations = config?.simulationConfig?.expirations === false;
                const warningDates = userData.lastExpirationWarningDates || {};
                const nextExpDate = userData.nextExpirationDate;
                let alreadyNotified = warningDates[nextExpDate] === todayStr;

                let lastAnyWarnStr = null;
                Object.values(warningDates).forEach((warnDateStr) => {
                    if (!lastAnyWarnStr || warnDateStr > lastAnyWarnStr) {
                        lastAnyWarnStr = warnDateStr;
                    }
                });

                if (!alreadyNotified && lastAnyWarnStr) {
                    const repeat = config.messaging?.repeatExpirationWarnings === true;
                    if (repeat) {
                        const d1 = new Date(lastAnyWarnStr + "T12:00:00");
                        const d2 = new Date(todayStr + "T12:00:00");
                        const diffDays = Math.round((d2.getTime() - d1.getTime()) / 86400000);
                        const interval = Number(config.messaging?.expirationReminderIntervalDays || 0);
                        if (diffDays < interval) alreadyNotified = true;
                    } else {
                        alreadyNotified = true;
                    }
                }

                const shouldSendExpiration = !skipExpirations && (!alreadyNotified || skipDuplicityCheck);
                if (shouldSendExpiration && config?.enableExpirationMessage !== false) {
                    const title = "⚠️ ¡Tus puntos vencen pronto!";
                    const template = config?.messaging?.templates?.expirationWarning || "¡Hola {nombre}! 📢 Te recordamos que tus {puntos} puntos vencen el {fecha}. ¡No los pierdas!";
                    let nextAmt = userData.nextExpirationAmount !== undefined ? userData.nextExpirationAmount : null;
                    let dateStr = formatDateToDisplay(userData.nextExpirationDate);

                    if (Array.isArray(userData.expirationDetails) && userData.expirationDetails.length > 1) {
                        const expDetails = userData.expirationDetails;
                        let totalExpiring = 0;
                        const dateParts = [];
                        expDetails.forEach((dItem) => {
                            const pts = dItem.points || 0;
                            totalExpiring += pts;
                            const jsDate = dItem.date?.toDate ? dItem.date.toDate() : new Date(dItem.date);
                            const dStr = `${String(jsDate.getDate()).padStart(2, "0")}/${String(jsDate.getMonth() + 1).padStart(2, "0")}/${jsDate.getFullYear()}`;
                            dateParts.push(`${dStr} (${pts} pts)`);
                        });
                        nextAmt = totalExpiring;
                        if (dateParts.length === 2) {
                            dateStr = dateParts.join(" y ");
                        } else {
                            const last = dateParts.pop();
                            dateStr = dateParts.join(", ") + " y " + last;
                        }
                    } else if (nextAmt === null || nextAmt === undefined) {
                        const historySnap = await db.collection("users").doc(docSnap.id).collection("points_history").where("type", "==", "credit").get();
                        let calc = 0;
                        historySnap.docs.forEach((h) => {
                            const hd = h.data();
                            if (hd.status !== "expired" && hd.expiresAt) {
                                const eDate = hd.expiresAt.toDate();
                                const eStr = `${eDate.getFullYear()}-${String(eDate.getMonth() + 1).padStart(2, "0")}-${String(eDate.getDate()).padStart(2, "0")}`;
                                if (eStr === userData.nextExpirationDate) {
                                    calc += hd.remainingPoints !== undefined ? Number(hd.remainingPoints) : Number(hd.amount);
                                }
                            }
                        });
                        nextAmt = calc;
                        updateNextExpirationDate(db, docSnap.id, referenceDate).catch(() => {});
                    }

                    // FIX: usar continue; en lugar de return; para no abortar el lote de los demás socios
                    if (nextAmt === 0 && (userData.points || 0) > 0) {
                        continue;
                    }

                    const msg = template
                        .replace(/{nombre}/g, (userData.nombre || userData.name || "Socio").split(" ")[0])
                        .replace(/{puntos}/g, String(nextAmt))
                        .replace(/{fecha}/g, dateStr);

                    const evChannelsExp = config.messaging?.eventConfigs?.expirationWarning?.channels || ["push", "email"];
                    const canPushExp = config.messaging?.pushEnabled !== false && evChannelsExp.includes("push");
                    const canEmailExp = config.messaging?.emailEnabled !== false && evChannelsExp.includes("email");
                    const canInboxExp = config.messaging?.inboxEnabled !== false;

                    if (userData.fcmTokens?.length && canPushExp && app?.messaging) {
                        await app.messaging().sendEachForMulticast({
                            tokens: userData.fcmTokens,
                            notification: { title, body: msg },
                            data: { title, body: msg, url: `${PWA_URL}/perfil`, icon: iconUrl, tag: "expiration" },
                            android: {
                                priority: "high",
                                collapseKey: "expiration",
                                notification: { sound: "default", channelId: "fidelidad-notif-channel", tag: "expiration" }
                            },
                            webpush: {
                                headers: { Urgent: "high", Topic: "expiration" },
                                fcmOptions: { link: `${PWA_URL}/perfil` }
                            }
                        }).catch((err) => { console.error("Push Exp Error:", err); });
                    }

                    if (canInboxExp) {
                        await docSnap.ref.collection("inbox").add({
                            title,
                            body: msg,
                            url: "/perfil",
                            type: "expiration_warning",
                            read: false,
                            date: recordTimestamp
                        });
                    }

                    if (userData.email && process.env.SMTP_USER && canEmailExp) {
                        const innerHtml = `<div style="color: #333;"><h2 style="color: #f59e0b; margin-top: 0;">${title}</h2><p style="font-size: 16px; line-height: 1.6;">${msg}</p></div>`;
                        await transporter.sendMail({
                            from: `"${config.siteName || "Club Fidelidad"}" <${process.env.SMTP_USER}>`,
                            to: userData.email,
                            subject: title,
                            html: buildHtmlLayout(innerHtml, config)
                        }).catch(() => {});
                    }

                    const updatedWarningDates = { ...warningDates, [nextExpDate]: todayStr };
                    await docSnap.ref.update({ lastExpirationWarningDates: updatedWarningDates });
                    results.expirations++;
                }

                let auditNextAmt = userData.nextExpirationAmount || userData.points || 0;
                const auditDateStr = formatDateToDisplay(userData.nextExpirationDate);
                results.details.push({
                    userId: docSnap.id,
                    userName: userData.nombre || userData.name || "Socio",
                    socioNumber: userData.socioNumber || userData.numeroSocio || "",
                    dni: userData.dni || "",
                    action: "expiration_warning",
                    status: "info",
                    info: `Vencen ${auditNextAmt} pts: ${auditDateStr}`,
                    phone: userData.phone || userData.telefono || "",
                    points: auditNextAmt,
                    nextExpirationAmount: auditNextAmt,
                    nextExpirationDate: userData.nextExpirationDate
                });
            }

            // 3. PROCESAR ALERTAS DE MASCOTAS (Solo si enablePetModule === true)
            if (config.enablePetModule === true) {
                const petUsersSnap = await db.collection("users").where("pets", "!=", null).get();
                for (const userDoc of petUsersSnap.docs) {
                    try {
                        const userData = userDoc.data();
                        if (config?.simulationConfig?.petAlerts === false) continue;

                        const pets = userData.pets || [];
                        let updatedPets = false;
                        const nextPets = [...pets];

                        for (let i = 0; i < nextPets.length; i++) {
                            const pet = nextPets[i];
                            const lastPurchase = pet.lastPurchaseDate?.toDate
                                ? pet.lastPurchaseDate.toDate()
                                : (pet.lastPurchaseDate ? new Date(pet.lastPurchaseDate + "T12:00:00") : null);
                            if (!lastPurchase) continue;

                            const cycleDays = Number(pet.foodCycleDays || pet.frequencyDays || 30);
                            const warningDays = Math.abs(Number(config?.messaging?.petFoodWarningDays ?? config?.petFoodAlertLeadDays ?? 3));

                            const exhaustionDate = new Date(lastPurchase);
                            exhaustionDate.setDate(lastPurchase.getDate() + cycleDays);

                            const alertDate = new Date(exhaustionDate);
                            alertDate.setDate(exhaustionDate.getDate() - warningDays);

                            const upperBoundDate = new Date(exhaustionDate);
                            upperBoundDate.setDate(exhaustionDate.getDate() + 1);
                            const isAlertWindow = pet.enableFoodAlerts !== false && referenceDate >= alertDate && referenceDate <= upperBoundDate;

                            const lastAlertSent = pet.lastFoodAlertDate ? new Date(pet.lastFoodAlertDate + "T12:00:00") : null;
                            const alreadyAlerted = lastAlertSent && lastAlertSent >= lastPurchase;

                            if (isAlertWindow) {
                                if (!alreadyAlerted || skipDuplicityCheck) {
                                    const userName = (userData.nombre || userData.name || "").split(" ")[0];
                                    const template = config.messaging?.templates?.petFoodAlert || "¡Hola {nombre}! 🐾 Notamos que a {mascota} se le debe estar terminando su {marca}.";
                                    const exhaustionStr = exhaustionDate.toISOString().split("T")[0];
                                    const formattedExhaustion = formatDateToDisplay(exhaustionStr);

                                    const msg = template
                                        .replace(/{nombre}/g, userName)
                                        .replace(/{mascota}/g, pet.name)
                                        .replace(/{marca}/g, pet.foodBrand || pet.brand || "alimento")
                                        .replace(/{fecha}/g, formattedExhaustion)
                                        .replace(/{vencimiento}/g, formattedExhaustion);

                                    const cleanTokens = (userData.fcmTokens || []).filter((t) => t && typeof t === "string" && t.length > 10);
                                    const evChannelsFood = config.messaging?.eventConfigs?.petFoodAlert?.channels || ["push", "email", "whatsapp"];
                                    const canPushFood = config.messaging?.pushEnabled !== false && evChannelsFood.includes("push");
                                    const canEmailFood = config.messaging?.emailEnabled !== false && evChannelsFood.includes("email");
                                    const canInboxFood = config.messaging?.inboxEnabled !== false;

                                    if (cleanTokens.length > 0 && canPushFood && app?.messaging) {
                                        const title = "🐾 Aviso de Alimento";
                                        try {
                                            const response = await app.messaging().sendEachForMulticast({
                                                tokens: cleanTokens,
                                                notification: { title, body: msg },
                                                data: { title, body: msg, url: `${PWA_URL}/perfil`, icon: iconUrl, tag: `pet-food-${(pet.name || "").replace(/\s+/g, "")}` },
                                                android: {
                                                    priority: "high",
                                                    collapseKey: `pet-food-${(pet.name || "").replace(/\s+/g, "")}`,
                                                    notification: { sound: "default", channelId: "fidelidad-notif-channel", tag: `pet-food-${(pet.name || "").replace(/\s+/g, "")}` }
                                                },
                                                webpush: {
                                                    headers: { Urgent: "high", Topic: `pet-food-${(pet.name || "").replace(/\s+/g, "")}` },
                                                    fcmOptions: { link: `${PWA_URL}/perfil` }
                                                }
                                            });
                                            results.details.push({ action: "push_sent", userId: userDoc.id, success: response.successCount });
                                        } catch (pushErr) {
                                            results.errors.push(`Pet ${userDoc.id} Push Error: ${pushErr.message}`);
                                        }
                                    }

                                    if (canInboxFood) {
                                        await userDoc.ref.collection("inbox").add({
                                            title: "✅ Aviso de Alimento",
                                            body: msg,
                                            url: "/perfil",
                                            type: "pet_alert",
                                            read: false,
                                            date: recordTimestamp
                                        });
                                    }

                                    if (userData.email && process.env.SMTP_USER && canEmailFood) {
                                        const title = "🐾 Aviso de Alimento";
                                        const innerHtml = `<div style="color: #333;"><h2 style="color: #6366f1; margin-top: 0;">${title}</h2><p style="font-size: 16px; line-height: 1.6;">${msg}</p></div>`;
                                        try {
                                            await transporter.sendMail({
                                                from: `"${config.siteName || "Club Fidelidad"}" <${process.env.SMTP_USER}>`,
                                                to: userData.email,
                                                subject: title,
                                                html: buildHtmlLayout(innerHtml, config)
                                            });
                                            results.details.push({ action: "email_sent", userId: userDoc.id });
                                        } catch (mailErr) {
                                            results.errors.push(`Pet ${userDoc.id} Mail Error: ${mailErr.message}`);
                                        }
                                    }

                                    nextPets[i].lastFoodAlertDate = todayStr;
                                    updatedPets = true;
                                    results.petAlerts++;
                                }
                            }

                            if ((pet.type || "").toLowerCase().trim() === "gato") {
                                const lastLitterPurchase = pet.lastLitterPurchaseDate?.toDate
                                    ? pet.lastLitterPurchaseDate.toDate()
                                    : (pet.lastLitterPurchaseDate ? new Date(pet.lastLitterPurchaseDate + "T12:00:00") : null);
                                if (lastLitterPurchase) {
                                    const litterCycleDays = Number(pet.litterFrequencyDays || 15);
                                    const warningDays = Math.abs(Number(config?.petLitterAlertLeadDays ?? config?.messaging?.petFoodWarningDays ?? config?.petFoodAlertLeadDays ?? 3));

                                    const litterExhaustionDate = new Date(lastLitterPurchase);
                                    litterExhaustionDate.setDate(lastLitterPurchase.getDate() + litterCycleDays);

                                    const litterAlertDate = new Date(litterExhaustionDate);
                                    litterAlertDate.setDate(litterExhaustionDate.getDate() - warningDays);

                                    const litterUpperBoundDate = new Date(litterExhaustionDate);
                                    litterUpperBoundDate.setDate(litterExhaustionDate.getDate() + 1);
                                    const isLitterAlertWindow = pet.enableLitterAlerts !== false && referenceDate >= litterAlertDate && referenceDate <= litterUpperBoundDate;

                                    const lastLitterAlertSent = pet.lastLitterAlertDate ? new Date(pet.lastLitterAlertDate + "T12:00:00") : null;
                                    const alreadyLitterAlerted = lastLitterAlertSent && lastLitterAlertSent >= lastLitterPurchase;

                                    if (isLitterAlertWindow && (!alreadyLitterAlerted || skipDuplicityCheck)) {
                                        const userName = (userData.nombre || userData.name || "").split(" ")[0];
                                        const template = config.messaging?.templates?.whatsappPetLitter || config.messaging?.templates?.petLitterAlert_whatsapp || config.messaging?.templates?.petLitterAlert || "¡Hola {nombre}! 🐾 Notamos que a {mascota} se le deben estar terminando sus piedras sanitarias. ¡Te esperamos para reponerlas! 💨";
                                        const msg = template.replace(/{nombre}/g, userName).replace(/{mascota}/g, pet.name);

                                        const evChannelsLitter = config.messaging?.eventConfigs?.petLitterAlert?.channels || ["push", "email", "whatsapp"];
                                        const canPushLitter = config.messaging?.pushEnabled !== false && evChannelsLitter.includes("push");
                                        const canEmailLitter = config.messaging?.emailEnabled !== false && evChannelsLitter.includes("email");
                                        const canInboxLitter = config.messaging?.inboxEnabled !== false;
                                        const cleanTokens = (userData.fcmTokens || []).filter((t) => t && typeof t === "string" && t.length > 10);

                                        if (cleanTokens.length > 0 && canPushLitter && app?.messaging) {
                                            const title = "🐾 Aviso de Piedras Sanitarias";
                                            try {
                                                const response = await app.messaging().sendEachForMulticast({
                                                    tokens: cleanTokens,
                                                    notification: { title, body: msg },
                                                    data: { title, body: msg, url: `${PWA_URL}/perfil`, icon: iconUrl, tag: `pet-litter-${(pet.name || "").replace(/\s+/g, "")}` },
                                                    android: { priority: "high", collapseKey: `pet-litter-${(pet.name || "").replace(/\s+/g, "")}`, notification: { sound: "default", channelId: "fidelidad-notif-channel", tag: `pet-litter-${(pet.name || "").replace(/\s+/g, "")}` } },
                                                    webpush: { headers: { Urgent: "high", Topic: `pet-litter-${(pet.name || "").replace(/\s+/g, "")}` }, fcmOptions: { link: `${PWA_URL}/perfil` } }
                                                });
                                                results.details.push({ action: "push_sent", userId: userDoc.id, success: response.successCount });
                                            } catch (pushErr) {
                                                results.errors.push(`Pet Litter ${userDoc.id} Push Error: ${pushErr.message}`);
                                            }
                                        }

                                        if (canInboxLitter) {
                                            await userDoc.ref.collection("inbox").add({
                                                title: "🐾 Aviso de Piedras Sanitarias",
                                                body: msg,
                                                url: "/perfil",
                                                type: "pet_litter_alert",
                                                read: false,
                                                date: recordTimestamp
                                            });
                                        }

                                        if (userData.email && process.env.SMTP_USER && canEmailLitter) {
                                            const title = "🐾 Aviso de Piedras Sanitarias";
                                            const innerHtml = `<div style="color: #333;"><h2 style="color: #f97316; margin-top: 0;">${title}</h2><p style="font-size: 16px; line-height: 1.6;">${msg}</p></div>`;
                                            try {
                                                await transporter.sendMail({
                                                    from: `"${config.siteName || "Club Fidelidad"}" <${process.env.SMTP_USER}>`,
                                                    to: userData.email,
                                                    subject: title,
                                                    html: buildHtmlLayout(innerHtml, config)
                                                });
                                                results.details.push({ action: "email_sent", userId: userDoc.id });
                                            } catch (mailErr) {
                                                results.errors.push(`Pet Litter ${userDoc.id} Mail Error: ${mailErr.message}`);
                                            }
                                        }

                                        nextPets[i].lastLitterAlertDate = todayStr;
                                        updatedPets = true;
                                        results.petAlerts++;
                                    }
                                }
                            }
                        }
                        if (updatedPets) await userDoc.ref.update({ pets: nextPets });
                    } catch (e) {
                        results.errors.push(`Pet ${userDoc.id}: ${e.message}`);
                    }
                }
            }

            // 4. Registrar ejecución diaria única (1 solo doc consolidado + daily_alerts_YYYY-MM-DD + poda automática)
            const finalSummary = `Motor Diario (${executorDetail}): ${results.birthdays} cumple, ${results.expirations} vencim, ${results.petAlerts} mascotas.`;
            const finalStatus = results.errors.length > 0 ? "partial" : "success";

            await db.collection("audit_logs").add({
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                type: "daily_engine_execution",
                status: finalStatus,
                summary: finalSummary,
                details: results.details.slice(0, 100),
                executor: executorDetail,
                triggerSource,
                simulated: !!simulatedDateStr
            });

            await db.collection("audit_logs").doc(`daily_alerts_${todayStr}`).set({
                id: `daily_alerts_${todayStr}`,
                type: "engine_daily_unified",
                status: finalStatus,
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                executor: executorDetail,
                summary: finalSummary,
                details: results.details.length > 0 ? results.details.slice(0, 100) : [{ userId: "system", action: "check", status: "skipped", info: "Sin acciones hoy" }],
                actions: processedAlerts,
                lastUpdate: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            await pruneOperationalAuditLogs(db, { maxTotal: 1000, deleteBatchSize: 100 });
        }

        // 5. Ejecutar motor de campañas dentro de la ventana horaria (in-process y esperado)
        let campaignSummary = null;
        if (mode !== "daily_only") {
            campaignSummary = await runCampaignsFn({
                db,
                app,
                config,
                now: referenceDate,
                reqHost: req.headers?.host || "",
                triggerSource,
                isManualSim: skipDuplicityCheck,
                simulatedDateParam: simulatedDateStr,
                transporterOverride: transporter
            });
        }

        return res.status(200).json({
            ok: true,
            results,
            campaigns: campaignSummary?.results || null,
            referenceDate: todayStr,
            skipped: false,
            skipSideEffects
        });
    } catch (e) {
        console.error("Fatal Engine Error:", e);
        return res.status(500).json({ ok: false, error: e.message });
    }
}
