// /api/users.js
// Consolidated users API: Create, Delete, and Assign Socio Number.
// Actions: 'create' (default), 'delete', 'assign-socio'

import admin from "firebase-admin";
import { getValidityDays } from "../utils/_expiration-utils.js";
import { getEffectiveDate } from "../utils/timeUtils.js";
import { applyStrictCors, extractApiKeyHeader, extractBearerToken, isValidApiSecret, resolveAuthenticatedCaller } from "../utils/authUtils.js";
import { buildUserSearchFields } from "../utils/searchUtils.js";
import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    tls: { rejectUnauthorized: false }
});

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
            executor: req.headers["x-executor-email"] || "admin" // V.1.4.33
        });

        return res.status(200).json({ ok: true, auth: { uid: authUID, created: createdAuth }, firestore: { docId: fsDocRef.id, created: createdFs } });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}

// --- SUB-HANDLER: DELETE USER ---
async function handleDelete(req, res, db) {
    const { docId, authUID: provAuthUID, email: provEmail, targetCollection = 'users' } = req.body;
    if (!docId && !provAuthUID && !provEmail) return res.status(400).json({ ok: false, error: "Falta identificador" });
    try {
        let userId = docId, authUID = provAuthUID, email = provEmail;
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
        if (sendWelcome) {
            // Recalculate bonus points robustly
            const welcomePoints = Number(config.welcomePoints) || 0;
            const addressPoints = Number(config.pointsForAddress) || 0;
            const isAddressComplete = !!(clientData.provincia && clientData.localidad && clientData.calle && clientData.numero);
            
            const metadataBonus = clientData.metadata?.bonusDetails || {};
            const wPoints = metadataBonus.welcome !== undefined ? Number(metadataBonus.welcome) : welcomePoints;
            const aPoints = metadataBonus.address !== undefined ? Number(metadataBonus.address) : (isAddressComplete ? addressPoints : 0);
            
            const totalBonus = wPoints + aPoints;

            const expirationRules = config.expirationRules || [];
            const validityDays = getValidityDays(totalBonus, expirationRules);

            // Calcular fecha de vencimiento usando reglas de escala
            const now = await getEffectiveDate(db, req.query?.simulatedDate || req.body?.simulatedDate);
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

            if (totalBonus > 0) {
                // Actualizar puntos y vencimiento en el user doc
                batch.update(clienteRef, {
                    points: admin.firestore.FieldValue.increment(totalBonus),
                    puntos: admin.firestore.FieldValue.increment(totalBonus),
                    nextExpirationDate: `${expY}-${expM}-${expD}`,
                    nextExpirationAmount: totalBonus
                });
            }

            // Inbox: mensaje de bienvenida (siempre, con o sin puntos)
            // Inbox: mensaje de bienvenida (siempre, con o sin puntos)
            const messagingCfg = config.messaging || {};
            const evChannelsWelcome = messagingCfg.eventConfigs?.welcome?.channels || ['email', 'push'];
            const canEmailWelcome = messagingCfg.emailEnabled !== false && evChannelsWelcome.includes('email');
            const canInboxWelcome = messagingCfg.inboxEnabled !== false;
            const canWhatsAppWelcome = messagingCfg.whatsappEnabled !== false && evChannelsWelcome.includes('whatsapp');

            let waWelcomeMsg = "";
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
                const baseUrl = process.env.PUBLIC_BASE_URL || `https://${req.headers.host}`;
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

        return res.status(200).json({ ok: true, numeroSocio: assignedNumber, whatsappMsg: waWelcomeMsg || undefined });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
}


// --- SUB-HANDLER: INVITE ADMIN ---
async function handleInviteAdmin(req, res, db) {
    const { email, role, invitedBy } = req.body;
    if (!email || !role) return res.status(400).json({ ok: false, error: "Missing email or role" });

    try {
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.exists ? configSnap.data() : { siteName: 'Club de Fidelidad', primaryColor: '#2563eb' };

        let user;
        try {
            user = await admin.auth().getUserByEmail(email);
        } catch (e) {
            if (e.code === 'auth/user-not-found') {
                user = await admin.auth().createUser({ email, emailVerified: true });
            } else throw e;
        }

        const baseUrl = req.headers.origin || process.env.PWA_URL || `https://${req.headers.host}`;
        const actionCodeSettings = { url: baseUrl + '/admin/login' };
        const actionLink = await admin.auth().generatePasswordResetLink(email, actionCodeSettings);

        await db.collection('admins').doc(user.uid).set({
            email, role, invitedBy: invitedBy || 'system', status: 'active',
            createdAt: new Date(), uid: user.uid
        }, { merge: true });

        const html = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; border-radius: 12px; overflow: hidden;">
        <div style="background-color: ${config.primaryColor || '#2563eb'}; padding: 30px; text-align: center; color: white;">
          ${config.logoUrl ? `<img src="${config.logoUrl}" style="height: 60px; margin-bottom: 10px;" />` : ''}
          <h1 style="margin: 0; font-size: 24px;">¡Bienvenido al Equipo!</h1>
        </div>
        <div style="padding: 30px; line-height: 1.6; color: #333;">
          <p>Hola,</p>
          <p>Has sido invitado por <b>${invitedBy || 'un administrador'}</b> para administrar el panel de <b>${config.siteName}</b> con el rol de <b>${role.toUpperCase()}</b>.</p>
          <p>Para comenzar a trabajar, por favor haz clic en el siguiente botón para crear tu contraseña de acceso:</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${actionLink}" style="background-color: ${config.primaryColor || '#2563eb'}; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Activar mi Cuenta</a>
          </div>
          <p style="font-size: 12px; color: #666;">Si el botón no funciona, copia y pega este link en tu navegador:<br/>${actionLink}</p>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;" />
          <p style="font-size: 12px; color: #999; text-align: center;">Este es un mensaje automático de ${config.siteName}.</p>
        </div>
      </div>
    `;

        await transporter.sendMail({
            from: `"${config.siteName}" <${process.env.SMTP_USER}>`,
            to: email,
            subject: `Invitación de Administración - ${config.siteName}`,
            html: html
        });

        await db.collection('audit_logs').add({
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'admin_mgmt',
            status: 'success',
            summary: `Nueva invitación: ${email} (${role})`,
            details: [{ action: 'admin_invited', status: 'success', info: `Invitado por: ${invitedBy}, Rol: ${role}` }],
            executor: invitedBy || 'admin'
        });

        return res.status(200).json({ ok: true, message: 'Invitación enviada' });
    } catch (error) {
        console.error('Error in invite-admin:', error);
        return res.status(500).json({ ok: false, error: error.message });
    }
}

export default async function handler(req, res) {
    applyStrictCors(req, res, "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
    const action = req.query?.action || req.body?.action || 'create';
    const app = initFirebaseAdmin();
    const db = app.firestore();

    // Auth check: validar rol Admin/Editor real o API_SECRET_KEY (permitiendo solo auto-acciones seguras del dueño)
    const SECRET = (process.env.API_SECRET_KEY || "").trim();
    const receivedKey = extractApiKeyHeader(req);
    const bearer = extractBearerToken(req);

    let authorized = isValidApiSecret(receivedKey, SECRET) || isValidApiSecret(bearer, SECRET);
    if (!authorized && bearer) {
        const caller = await resolveAuthenticatedCaller(db, app.auth(), req, { allowedRoles: ["admin", "editor"] });
        if (caller.isAdminOrEditor) {
            if (action === 'invite-admin') {
                authorized = caller.isAdmin;
            } else {
                authorized = true;
            }
        } else if (caller.ok && caller.uid) {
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
