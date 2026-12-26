// /api/users.js
// Consolidated users API: Create, Delete, Assign Socio, Invite Admin, Registration Check & Legacy Activation.

import admin from "firebase-admin";
import { getValidityDays } from "../utils/_expiration-utils.js";
import { getEffectiveDate } from "../utils/timeUtils.js";
import { applyStrictCors, extractApiKeyHeader, extractBearerToken, isValidApiSecret, resolveAuthenticatedCaller, timingSafeEqualStr } from "../utils/authUtils.js";
import { buildUserSearchFields } from "../utils/searchUtils.js";
import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
});

const usersRateStore = new Map();
function getClientIp(req) {
    const fwd = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
    return fwd || String(req?.headers?.["x-real-ip"] || req?.socket?.remoteAddress || "unknown");
}
function checkUsersRateLimit(bucketKey, maxRequests = 20, windowMs = 60_000) {
    const now = Date.now();
    if (usersRateStore.size > 2000) {
        for (const [k, v] of usersRateStore.entries()) {
            if (now > v.resetAt) usersRateStore.delete(k);
        }
    }
    const existing = usersRateStore.get(bucketKey);
    if (!existing || now > existing.resetAt) {
        usersRateStore.set(bucketKey, { count: 1, resetAt: now + windowMs });
        return true;
    }
    if (existing.count >= maxRequests) return false;
    existing.count += 1;
    return true;
}

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function safeColor(raw, fallback = '#2563eb') {
    const val = String(raw || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(val) ? val : fallback;
}

function safeUrl(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    return (/^https?:\/\//i.test(val) || (val.startsWith('/') && !val.startsWith('//'))) ? val : '';
}

// ---------- Firebase Admin Init ----------
function initFirebaseAdmin() {
    if (!admin.apps.length) {
        const credsRaw = process.env.GOOGLE_CREDENTIALS_JSON || "";
        if (!credsRaw) throw new Error("Falta GOOGLE_CREDENTIALS_JSON.");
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

// --- UTILS ---
async function readJsonBody(req) {
    if (req.body && typeof req.body === 'object') return req.body;
    try {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString("utf8");
        return raw ? JSON.parse(raw) : {};
    } catch { throw new Error("BAD_JSON"); }
}

function applyCors(req, res) {
    const raw = (process.env.CORS_ALLOWED_ORIGINS || "").trim();
    const allowed = raw.split(",").map(s => s.trim()).filter(Boolean);
    const origin = req.headers.origin || "";
    if (allowed.includes(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-api-key, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
}

// --- SUB-HANDLER: CREATE USER ---
async function handleCreate(req, res, db) {
    let payload = req.body;
    try {
        let { 
            email, dni, nombre, telefono, numeroSocio, fechaNacimiento, 
            birthDate, fechaInscripcion, domicilio, docId, termsAccepted, 
            termsAcceptedAt, source, isTestUser, photoUrl, metadata 
        } = payload || {};
        
        if (!email || !dni) return res.status(400).json({ ok: false, error: "Faltan email y dni" });

        const finalBirthDate = birthDate || fechaNacimiento || "";

        email = String(email).toLowerCase().trim();
        dni = String(dni).trim();
        if (dni.length < 6) dni = dni.padStart(6, '0');

        // Check uniqueness of DNI
        const snapDni = await db.collection('users').where('dni', '==', dni).limit(1).get();
        if (!snapDni.empty && snapDni.docs[0].data().email !== email) {
            return res.status(400).json({ ok: false, error: `El DNI ${dni} ya está registrado con otro email.` });
        }

        let authUser, createdAuth = false;
        try {
            authUser = await admin.auth().getUserByEmail(email);
        } catch (e) {
            if (e.code === 'auth/user-not-found') {
                authUser = await admin.auth().createUser({ email, password: dni, displayName: nombre || "" });
                createdAuth = true;
            } else throw e;
        }

        const authUID = authUser.uid;
        const col = db.collection("users");
        const fsDocSnap = await col.where("email", "==", email).limit(1).get();
        let fsDocRef, createdFs = false;

        const searchFields = buildUserSearchFields({ name: nombre || "", numeroSocio, dni });
        const fsPayload = {
            email, dni, nombre: nombre || "", name: nombre || "", telefono: telefono || "", phone: telefono || "",
            numeroSocio: numeroSocio ? Number(numeroSocio) : null,
            socioNumber: numeroSocio ? Number(numeroSocio) : null,
            birthDate: finalBirthDate, // Canonical name
            fechaNacimiento: finalBirthDate, // Alias for legacy or specific modules
            ...searchFields,
            authUID, role: "client", estado: "activo",
            source: source || 'local',
            isTestUser: isTestUser || false,
            photoUrl: photoUrl || "",
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        if (metadata) fsPayload.metadata = { ...metadata };
        if (termsAccepted !== undefined) fsPayload.termsAccepted = termsAccepted;
        if (termsAcceptedAt) fsPayload.termsAcceptedAt = termsAcceptedAt;
        const now = await getEffectiveDate(db, req.query?.simulatedDate || req.body?.simulatedDate);
        if (fechaInscripcion) fsPayload.fechaInscripcion = fechaInscripcion;
        if (domicilio) fsPayload.domicilio = { ...domicilio, updatedAt: now };
        if (req.body.pets) fsPayload.pets = req.body.pets;

        if (!fsDocSnap.empty) {
            fsDocRef = fsDocSnap.docs[0].ref;
            await fsDocRef.set(fsPayload, { merge: true });
        } else {
            fsDocRef = col.doc(docId || authUID);
            await fsDocRef.set({ ...fsPayload, createdAt: admin.firestore.FieldValue.serverTimestamp(), fcmTokens: [] });
            createdFs = true;
        }

        // AUDITORIA: Registro de creación
        await db.collection('audit_logs').add({
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'user_created',
            status: 'success',
            summary: `Usuario creado: ${fsPayload.nombre} (Socio #${fsPayload.socioNumber || 'N/A'}, DNI ${fsPayload.dni})`,
            details: { email: fsPayload.email, source: fsPayload.source },
            executor: req._callerEmail || "admin"
        });

        return res.status(200).json({ ok: true, auth: { uid: authUID, created: createdAuth }, firestore: { docId: fsDocRef.id, created: createdFs } });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}

// --- SUB-HANDLER: DELETE USER ---
async function handleDelete(req, res, db) {
    const { docId, uid: provUid, authUID: provAuthUID, email: provEmail, targetCollection = 'users' } = req.body || {};
    const resolvedDocId = docId || provUid;
    if (targetCollection !== 'users' && targetCollection !== 'admins') {
        return res.status(400).json({ ok: false, error: "Colección no permitida" });
    }
    if (targetCollection === 'admins' && !req._callerIsAdmin) {
        return res.status(403).json({ ok: false, error: "Solo administradores pueden eliminar cuentas admin" });
    }
    if (!resolvedDocId && !provAuthUID && !provEmail) return res.status(400).json({ ok: false, error: "Falta identificador" });
    try {
        let userId = resolvedDocId, authUID = provAuthUID, email = provEmail;
        if (userId) {
            const snap = await db.collection(targetCollection).doc(userId).get();
            if (snap.exists) {
                const userData = snap.data();
                authUID = userData.authUID || userData.uid;
                email = userData.email;

                // PROTECCIÓN DE CUENTAS MAESTRAS
                const masterEmails = ['pablo_attala@yahoo.com.ar', 'admin@admin.com'];
                if (masterEmails.includes(email?.toLowerCase())) {
                    return res.status(403).json({ ok: false, error: "Esta cuenta está protegida por el sistema y no puede ser eliminada." });
                }
            }
        } else if (provEmail) {
            // PROTECCIÓN DE CUENTAS MAESTRAS (Check by provEmail too)
            const masterEmails = ['pablo_attala@yahoo.com.ar', 'admin@admin.com'];
            if (masterEmails.includes(provEmail?.toLowerCase())) {
                return res.status(403).json({ ok: false, error: "Esta cuenta está protegida por el sistema y no puede ser eliminada." });
            }

            const snap = await db.collection(targetCollection).where("email", "==", provEmail.toLowerCase()).limit(1).get();
            if (!snap.empty) { userId = snap.docs[0].id; authUID = snap.docs[0].data().authUID || snap.docs[0].data().uid; }
        }

        if (userId) {
            const userRef = db.collection(targetCollection).doc(userId);
            const auditDocSnap = await userRef.get();
            let auditSummary = `Usuario eliminado: ${email || userId}`;
            let socioNumber = '';
            
            if (auditDocSnap.exists) {
                const d = auditDocSnap.data();
                socioNumber = d.socioNumber || d.numeroSocio || '';
                auditSummary = `Usuario eliminado: ${d.name || d.nombre || 'N/A'} (Socio #${socioNumber || 'N/A'}, DNI ${d.dni || 'N/A'})`;
            }
            req.body.cachedAuditSummary = auditSummary;

            // 1. Borrar transacciones globales asociadas
            const tSnap1 = await db.collection('transactions').where('userId', '==', userId).get();
            const tSnap2 = await db.collection('transactions').where('uid', '==', userId).get();
            
            const tBatch = db.batch();
            tSnap1.forEach(d => tBatch.delete(d.ref));
            tSnap2.forEach(d => tBatch.delete(d.ref));
            if (tSnap1.size > 0 || tSnap2.size > 0) await tBatch.commit();
            
            // 2. Borrar subcolecciones dinámicamente en una sola pasada
            const subcollections = await userRef.listCollections();
            for (const sub of subcollections) {
                const subSnap = await sub.get();
                if (!subSnap.empty) {
                    const batch = db.batch();
                    subSnap.docs.forEach(d => batch.delete(d.ref));
                    await batch.commit();
                }
            }

            // --- NUEVO: Limpiar rastro en audit_logs para GlobalAlerts (Burbujas) ---
            const nowSim = await getEffectiveDate(db, req.query?.simulatedDate || req.body?.simulatedDate);
            const startOfToday = new Date(nowSim);
            startOfToday.setHours(0, 0, 0, 0);

            const auditCleanupSnap = await db.collection('audit_logs')
                .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(startOfToday))
                .get();

            const auditBatch = db.batch();
            let countAudit = 0;
            auditCleanupSnap.docs.forEach(doc => {
                const data = doc.data();
                const isRelevantType = ['prize_redemption', 'points_assignment', 'whatsapp_notification', 'whatsapp_manual'].includes(data.type);
                
                // Búsqueda profunda en detalles (puede ser objeto o array)
                let isTargetUser = false;
                if (Array.isArray(data.details)) {
                    isTargetUser = data.details.some(d => d.userId === userId || (socioNumber && (d.socioNumber === socioNumber || d.socio === socioNumber)));
                } else if (data.details) {
                    isTargetUser = data.details.userId === userId || (socioNumber && (data.details.socioNumber === socioNumber || data.details.socio === socioNumber));
                }

                if (isRelevantType && isTargetUser) {
                    auditBatch.delete(doc.ref);
                    countAudit++;
                }
            });
            if (countAudit > 0) await auditBatch.commit();
            
            // 3. Finalmente borrar el perfil
            await userRef.delete();
        }
        if (authUID) await admin.auth().deleteUser(authUID).catch(() => { });
        else if (email) {
            const user = await admin.auth().getUserByEmail(email).catch(() => null);
            if (user) await admin.auth().deleteUser(user.uid);
        }
        // AUDITORIA: Registro de borrado
        if (userId) {
            await db.collection('audit_logs').add({
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                type: 'user_deleted',
                status: 'success',
                summary: req.body.cachedAuditSummary || `Usuario eliminado: ${email || userId}`,
                details: { userId, authUID, email },
                executor: "admin"
            });
        }

        return res.status(200).json({ ok: true });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}

// --- SUB-HANDLER: ASSIGN SOCIO ---
async function handleAssignSocio(req, res, db) {
    const { docId, sendWelcome } = req.body;
    if (!docId) return res.status(400).json({ ok: false, error: "Falta docId" });
    try {
        // 1. Leer config para días de vencimiento
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.exists ? configSnap.data() : {};
        const siteName = config.siteName || 'Club Fidelidad';

        const contadorRef = db.collection('config').doc('counters');
        const clienteRef = db.collection("users").doc(docId);
        let assignedNumber = null;

        await db.runTransaction(async (tx) => {
            const [cSnap, uSnap] = await Promise.all([tx.get(contadorRef), tx.get(clienteRef)]);
            if (!uSnap.exists) throw new Error("Cliente no encontrado");
            if (uSnap.data().numeroSocio) { assignedNumber = uSnap.data().numeroSocio; return; }
            let nextNum = (cSnap.exists ? Number(cSnap.data().lastSocioId || 999) : 999) + 1;
            tx.set(contadorRef, { lastSocioId: nextNum }, { merge: true });
            tx.update(clienteRef, { socioNumber: nextNum, numeroSocio: nextNum });
            assignedNumber = nextNum;
        });

        // 2. Leer datos del cliente (despues de la transacción)
        const clientSnap = await clienteRef.get();
        const clientData = clientSnap.data() || {};
        const userName = clientData.name || clientData.nombre || 'Socio';
        const userEmail = clientData.email || '';

        // 3. Registrar puntos de bienvenida en points_history (con expiresAt)
        const alreadyAwardedWelcome = Boolean(clientData.rewards_awarded?.assign_socio_welcome || clientData.rewards_awarded?.welcome_signup);
        let waWelcomeMsg = "";

        if (sendWelcome && !alreadyAwardedWelcome) {
            // Calcular bonos autoritativos desde config del servidor (sin confiar en metadata del cliente)
            const welcomePoints = config.enableWelcomeBonus === false ? 0 : (Number(config.welcomePoints) || 0);
            const addressPoints = config.enableAddressBonus === false ? 0 : (Number(config.pointsForAddress) || 0);
            const isAddressComplete = clientData.domicilio?.status === 'complete' ||
                !!(clientData.provincia && clientData.localidad && clientData.calle && clientData.numero);

            const wPoints = welcomePoints;
            const aPoints = (!clientData.rewards_awarded?.profile_address && isAddressComplete) ? addressPoints : 0;
            const totalBonus = wPoints + aPoints;

            const expirationRules = config.expirationRules || [];
            const validityDays = getValidityDays(totalBonus, expirationRules);

            const simParam = req._isAdminOrApi ? (req.query?.simulatedDate || req.body?.simulatedDate) : null;
            const now = await getEffectiveDate(db, simParam);
            const expirationDate = new Date(now);
            expirationDate.setDate(expirationDate.getDate() + validityDays);
            expirationDate.setHours(12, 0, 0, 0); // Normalize to midday to prevent timezone drift
            const expY = expirationDate.getFullYear();
            const expM = String(expirationDate.getMonth() + 1).padStart(2, '0');
            const expD = String(expirationDate.getDate()).padStart(2, '0');
            const expirationDateStr = `${expD}/${expM}/${expY}`;

            const batch = db.batch();

            if (wPoints > 0) {
                const wRef = clienteRef.collection('points_history').doc();
                batch.set(wRef, {
                    amount: wPoints, moneySpent: 0, type: 'credit',
                    reason: 'welcome_signup', concept: 'Puntos de Bienvenida por registro',
                    date: admin.firestore.Timestamp.fromDate(now),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresAt: admin.firestore.Timestamp.fromDate(expirationDate),
                    remainingPoints: wPoints, balanceAfter: Number(clientData.points ?? clientData.puntos ?? 0) + totalBonus
                });
            }

            if (aPoints > 0) {
                const aRef = clienteRef.collection('points_history').doc();
                batch.set(aRef, {
                    amount: aPoints, moneySpent: 0, type: 'credit',
                    reason: 'profile_address', concept: 'Premio por completar dirección',
                    date: admin.firestore.Timestamp.fromDate(now),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresAt: admin.firestore.Timestamp.fromDate(expirationDate),
                    remainingPoints: aPoints, balanceAfter: Number(clientData.points ?? clientData.puntos ?? 0) + totalBonus
                });
            }

            const clientFlagsUpdate = {
                'rewards_awarded.assign_socio_welcome': true,
                ...(wPoints > 0 ? { 'rewards_awarded.welcome_signup': true } : {}),
                ...(aPoints > 0 ? { 'rewards_awarded.profile_address': true } : {})
            };

            if (totalBonus > 0) {
                batch.update(clienteRef, {
                    ...clientFlagsUpdate,
                    points: admin.firestore.FieldValue.increment(totalBonus),
                    puntos: admin.firestore.FieldValue.increment(totalBonus),
                    nextExpirationDate: `${expY}-${expM}-${expD}`,
                    nextExpirationAmount: totalBonus
                });
            } else {
                batch.update(clienteRef, clientFlagsUpdate);
            }

            // Inbox: mensaje de bienvenida (siempre, con o sin puntos)
            const messagingCfg = config.messaging || {};
            const evChannelsWelcome = messagingCfg.eventConfigs?.welcome?.channels || ['email', 'push'];
            const canEmailWelcome = messagingCfg.emailEnabled !== false && evChannelsWelcome.includes('email');
            const canInboxWelcome = messagingCfg.inboxEnabled !== false;
            const canWhatsAppWelcome = messagingCfg.whatsappEnabled !== false && evChannelsWelcome.includes('whatsapp');

            if (canWhatsAppWelcome) {
                let wTmpl = messagingCfg.templates?.welcome_whatsapp || messagingCfg.templates?.welcome || "¡Bienvenido a {siteName}! Tu nro de socio es #{numero_socio}.";
                waWelcomeMsg = wTmpl
                    .replace(/{nombre}/g, userName)
                    .replace(/{siteName}/g, siteName)
                    .replace(/{numero_socio}/g, assignedNumber)
                    .replace(/{puntos}/g, totalBonus);
            }

            if (canInboxWelcome) {
                const inboxRef = clienteRef.collection('inbox').doc(`welcome_${docId}`);
                batch.set(inboxRef, {
                    title: `🎉 ¡Bienvenido/a a ${siteName}! 🎉`,
                    body: totalBonus > 0
                        ? `Tu cuenta fue creada con éxito. Número de socio: #${assignedNumber}. ¡Recibiste ${totalBonus} puntos de bienvenida que vencen el ${expirationDateStr}!`
                        : `Tu cuenta fue creada con éxito. Número de socio: #${assignedNumber}. ¡Ya podés empezar a acumular puntos!`,
                    url: '/', type: 'welcome', read: false,
                    date: admin.firestore.FieldValue.serverTimestamp(),
                    expireAt: admin.firestore.Timestamp.fromDate(new Date(now.getTime() + 7776000000))
                });
            }

            await batch.commit();

            // AUDITORIA: Registro de finalización de alta (PWA)
            await db.collection('audit_logs').add({
                timestamp: admin.firestore.FieldValue.serverTimestamp(),
                type: 'user_created',
                status: 'success',
                summary: `Nuevo socio registrado (PWA): ${userName} (Socio #${assignedNumber}, DNI ${clientData.dni || 'N/A'})`,
                details: { userId: docId, email: userEmail, source: 'pwa' },
                executor: 'system'
            });

            // 4. Enviar email de bienvenida condicionado a la configuración maestra
            if (userEmail && canEmailWelcome) {
                const baseUrl = process.env.PUBLIC_BASE_URL || process.env.PWA_URL || (req.headers.host ? `https://${req.headers.host}` : '');
                if (baseUrl) {
                    await fetch(`${baseUrl}/api/notifications?action=email`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.API_SECRET_KEY || "" },
                        body: JSON.stringify({
                            to: userEmail,
                            templateId: 'bienvenida',
                            // CRITICAL: Welcome email variables mapping.
                            // Do not modify these aliases (puntos, socio) as they are used in Admin Panel templates.
                            templateData: {
                                nombre: userName,
                                nombre_completo: userName, // Alias
                                numero_socio: assignedNumber,
                                socio: assignedNumber, // Alias
                                puntos_ganados: totalBonus,
                                puntos: totalBonus, // Alias
                                fecha_vencimiento: expirationDateStr,
                                siteName
                            }
                        })
                    }).catch(console.error);
                }
            }
        }

        return res.status(200).json({ ok: true, numeroSocio: assignedNumber, whatsappMsg: waWelcomeMsg || undefined });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}


// --- SUB-HANDLER: INVITE ADMIN ---
async function handleInviteAdmin(req, res, db) {
    const { email, role, invitedBy } = req.body || {};
    const cleanEmail = String(email || '').toLowerCase().trim();
    const cleanRole = String(role || '').toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes('@')) return res.status(400).json({ ok: false, error: "Invalid email" });
    if (cleanRole !== 'admin' && cleanRole !== 'editor') return res.status(400).json({ ok: false, error: "Invalid role" });

    try {
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.exists ? configSnap.data() : { siteName: 'Club de Fidelidad', primaryColor: '#2563eb' };

        let user;
        try {
            user = await admin.auth().getUserByEmail(cleanEmail);
        } catch (e) {
            if (e.code === 'auth/user-not-found') {
                user = await admin.auth().createUser({ email: cleanEmail, emailVerified: true });
            } else throw e;
        }

        const baseUrl = (process.env.PWA_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : (req.headers.host ? `https://${req.headers.host}` : ''))).replace(/\/+$/, '');
        const actionCodeSettings = { url: `${baseUrl}/admin/login` };
        const actionLink = await admin.auth().generatePasswordResetLink(cleanEmail, actionCodeSettings);
        const inviter = req._callerEmail || invitedBy || 'admin';

        await db.collection('admins').doc(user.uid).set({
            email: cleanEmail, role: cleanRole, invitedBy: inviter, status: 'active', active: true,
            createdAt: new Date(), uid: user.uid
        }, { merge: true });

        const primaryColor = safeColor(config.primaryColor, '#2563eb');
        const safeLogo = safeUrl(config.logoUrl);
        const safeSiteName = escapeHtml(config.siteName || 'Club de Fidelidad');
        const safeInviter = escapeHtml(inviter);
        const safeRoleUpper = escapeHtml(cleanRole.toUpperCase());
        const safeActionLink = escapeHtml(actionLink);

        const html = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; border-radius: 12px; overflow: hidden;">
        <div style="background-color: ${primaryColor}; padding: 30px; text-align: center; color: white;">
          ${safeLogo ? `<img src="${escapeHtml(safeLogo)}" style="height: 60px; margin-bottom: 10px;" />` : ''}
          <h1 style="margin: 0; font-size: 24px;">¡Bienvenido al Equipo!</h1>
        </div>
        <div style="padding: 30px; line-height: 1.6; color: #333;">
          <p>Hola,</p>
          <p>Has sido invitado por <b>${safeInviter}</b> para administrar el panel de <b>${safeSiteName}</b> con el rol de <b>${safeRoleUpper}</b>.</p>
          <p>Para comenzar a trabajar, por favor haz clic en el siguiente botón para crear tu contraseña de acceso:</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${safeActionLink}" style="background-color: ${primaryColor}; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Activar mi Cuenta</a>
          </div>
          <p style="font-size: 12px; color: #666;">Si el botón no funciona, copia y pega este link en tu navegador:<br/>${safeActionLink}</p>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 12px; color: #999; text-align: center;">Este es un mensaje automático de ${safeSiteName}.</p>
        </div>
      </div>
    `;

        await transporter.sendMail({
            from: `"${config.siteName || 'Club de Fidelidad'}" <${process.env.SMTP_USER}>`,
            to: cleanEmail,
            subject: `Invitación de Administración - ${config.siteName || 'Club de Fidelidad'}`,
            html: html
        });

        await db.collection('audit_logs').add({
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'admin_mgmt',
            status: 'success',
            summary: `Nueva invitación: ${cleanEmail} (${cleanRole})`,
            details: [{ action: 'admin_invited', status: 'success', info: `Invitado por: ${inviter}, Rol: ${cleanRole}` }],
            executor: inviter
        });

        return res.status(200).json({ ok: true, message: 'Invitación enviada' });
    } catch (error) {
        console.error('Error in invite-admin:', error);
        return res.status(500).json({ ok: false, error: error.message });
    }
}

// --- SUB-HANDLER: CHECK REGISTRATION UNIQUENESS & REFERRAL CODE (PRE-AUTH SAFE) ---
async function handleCheckRegistration(req, res, db) {
    if (!checkUsersRateLimit(`check_reg_${getClientIp(req)}`, 25, 60_000)) {
        return res.status(429).json({ ok: false, error: "Demasiadas consultas. Esperá un minuto." });
    }

    const { phone, dni, refCode } = req.body || {};
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    const cleanDni = String(dni || '').replace(/\D/g, '') || String(dni || '').trim();
    const cleanRef = String(refCode || '').trim().toUpperCase();

    try {
        let phoneExists = false;
        if (cleanPhone.length >= 6) {
            const [s1, s2, s3] = await Promise.all([
                db.collection('users').where('phone_raw', '==', cleanPhone).limit(1).get(),
                db.collection('users').where('phone', '==', `+549${cleanPhone}`).limit(1).get(),
                db.collection('users').where('phone', '==', cleanPhone).limit(1).get()
            ]);
            phoneExists = !s1.empty || !s2.empty || !s3.empty;
        }

        let dniExists = false;
        if (cleanDni.length >= 6) {
            const dSnap = await db.collection('users').where('dni', '==', cleanDni).limit(1).get();
            dniExists = !dSnap.empty;
        }

        let inviterUid = null;
        if (cleanRef) {
            const rSnap = await db.collection('users').where('referralCode', '==', cleanRef).limit(1).get();
            if (!rSnap.empty) {
                inviterUid = rSnap.docs[0].id;
            }
        }

        return res.status(200).json({ ok: true, phoneExists, dniExists, inviterUid });
    } catch (error) {
        console.error('Error in check-registration:', error);
        return res.status(500).json({ ok: false, error: "Error validando datos de registro" });
    }
}

// --- SUB-HANDLER: ACTIVATE LEGACY ACCOUNT (PRE-AUTH SAFE, WITHOUT CLIENT ENUMERATION) ---
async function handleActivateLegacy(req, res, app, db) {
    if (!checkUsersRateLimit(`legacy_${getClientIp(req)}`, 10, 60_000)) {
        return res.status(429).json({ ok: false, error: "Demasiados intentos. Esperá un minuto." });
    }

    const { email, dni } = req.body || {};
    const cleanEmail = String(email || '').toLowerCase().trim();
    const rawPass = String(dni || '').trim();
    const passDigits = rawPass.replace(/\D/g, '');

    if (!cleanEmail || !cleanEmail.includes('@') || rawPass.length < 4) {
        return res.status(401).json({ ok: false, error: "Credenciales inválidas" });
    }

    try {
        // Si ya existe cuenta Firebase Auth, no activar ni sobreescribir contraseña
        let alreadyInAuth = false;
        try {
            await app.auth().getUserByEmail(cleanEmail);
            alreadyInAuth = true;
        } catch (err) {
            if (err.code !== 'auth/user-not-found') throw err;
        }
        if (alreadyInAuth) {
            return res.status(401).json({ ok: false, error: "Credenciales inválidas" });
        }

        const userQuery = await db.collection('users').where('email', '==', cleanEmail).limit(1).get();
        if (userQuery.empty) {
            return res.status(401).json({ ok: false, error: "Credenciales inválidas" });
        }

        const legacyDoc = userQuery.docs[0];
        const userData = legacyDoc.data() || {};
        const role = String(userData.role || 'client').toLowerCase().trim();
        if (role === 'admin' || role === 'editor') {
            return res.status(401).json({ ok: false, error: "Credenciales inválidas" });
        }

        const storedDni = String(userData.dni || '').trim();
        const storedDniDigits = storedDni.replace(/\D/g, '');
        const dniMatches = Boolean(
            (storedDni && timingSafeEqualStr(rawPass, storedDni)) ||
            (storedDniDigits.length >= 4 && passDigits.length >= 4 && timingSafeEqualStr(passDigits, storedDniDigits))
        );

        if (!dniMatches) {
            return res.status(401).json({ ok: false, error: "Credenciales inválidas" });
        }

        const authUser = await app.auth().createUser({
            email: cleanEmail,
            password: rawPass,
            displayName: userData.name || userData.nombre || ''
        });

        if (legacyDoc.id !== authUser.uid) {
            const targetRef = db.collection('users').doc(authUser.uid);
            await targetRef.set({
                ...userData,
                authUID: authUser.uid,
                uid: authUser.uid,
                migratedFrom: legacyDoc.id,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });

            const subs = await legacyDoc.ref.listCollections();
            for (const sub of subs) {
                const subSnap = await sub.get();
                if (!subSnap.empty) {
                    let batch = db.batch();
                    let count = 0;
                    for (const sDoc of subSnap.docs) {
                        batch.set(targetRef.collection(sub.id).doc(sDoc.id), sDoc.data());
                        batch.delete(sDoc.ref);
                        count += 2;
                        if (count >= 400) {
                            await batch.commit();
                            batch = db.batch();
                            count = 0;
                        }
                    }
                    if (count > 0) await batch.commit();
                }
            }
            await legacyDoc.ref.delete();
        } else {
            await legacyDoc.ref.update({
                authUID: authUser.uid,
                uid: authUser.uid,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
        }

        await db.collection('audit_logs').add({
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'legacy_activation',
            status: 'success',
            summary: `Cuenta legacy activada: ${cleanEmail}`,
            details: [{ userId: authUser.uid, migratedFrom: legacyDoc.id }],
            executor: cleanEmail
        });

        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error('Error in activate-legacy:', error);
        return res.status(500).json({ ok: false, error: "Error activando cuenta" });
    }
}

export default async function handler(req, res, deps = {}) {
    applyStrictCors(req, res, "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method Not Allowed" });

    const action = req.query?.action || req.body?.action || 'create';
    const app = deps.app || initFirebaseAdmin();
    const db = deps.db || app.firestore();
    const authService = deps.auth || app.auth();

    if (action === 'check-registration') return handleCheckRegistration(req, res, db);
    if (action === 'activate-legacy') return handleActivateLegacy(req, res, app, db);

    // Auth check: validar rol Admin/Editor real o API_SECRET_KEY (permitiendo solo auto-acciones seguras del dueño)
    const SECRET = (deps.apiSecretKey !== undefined ? deps.apiSecretKey : process.env.API_SECRET_KEY || "").trim();
    const receivedKey = extractApiKeyHeader(req);
    const bearer = extractBearerToken(req);

    let authorized = isValidApiSecret(receivedKey, SECRET) || isValidApiSecret(bearer, SECRET);
    req._isAdminOrApi = authorized;
    req._callerIsAdmin = authorized;
    req._callerEmail = authorized ? 'api' : '';

    if (!authorized && bearer) {
        const caller = await resolveAuthenticatedCaller(db, authService, req, { allowedRoles: ["admin", "editor"] });
        if (caller.isAdminOrEditor) {
            req._isAdminOrApi = true;
            req._callerIsAdmin = Boolean(caller.isAdmin);
            req._callerEmail = caller.email || caller.uid || 'admin';
            if (action === 'invite-admin') {
                authorized = caller.isAdmin;
            } else {
                authorized = true;
            }
        } else if (caller.ok && caller.uid) {
            req._callerEmail = caller.email || caller.uid;
            if (action === 'assign-socio' && String(req.body?.docId || '') === caller.uid) {
                authorized = true;
            } else if (action === 'delete' && req.body?.docId) {
                const selfSnap = await db.collection('users').doc(caller.uid).get();
                if (selfSnap.exists && selfSnap.data()?.migratedFrom === req.body.docId) {
                    authorized = true;
                }
            }
        }
    }
    if (!authorized) return res.status(401).json({ ok: false, error: "Unauthorized" });

    switch (action) {
        case 'create': return handleCreate(req, res, db);
        case 'delete': return handleDelete(req, res, db);
        case 'assign-socio': return handleAssignSocio(req, res, db);
        case 'invite-admin': return handleInviteAdmin(req, res, db);
        default: return res.status(400).json({ ok: false, error: "Invalid action" });
    }
}
