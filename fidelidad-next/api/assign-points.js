
// api/assign-points.js
// Asigna puntos a un cliente de forma segura.
// Soporta modo ADMIN (x-api-key o Bearer Admin/Editor) y modo USUARIO (Token Firebase).

import crypto from "crypto";
import admin from "firebase-admin";
import { updateNextExpirationDate, getValidityDays } from "../utils/_expiration-utils.js";
import { getEffectiveDate, getTrueEffectiveDate, isInsideTimeWindow, computeOffsetDaysFromDate } from "../utils/timeUtils.js";
import { extractPosSkus } from "../utils/skuUtils.js";
import { applyStrictCors, extractApiKeyHeader, extractBearerToken, isValidApiSecret, resolveAuthenticatedCaller } from "../utils/authUtils.js";
import { normalizeSearchText, buildUserSearchFields, parseSearchQueryMode } from "../utils/searchUtils.js";

// ---------- Firebase Admin ----------
function initFirebaseAdmin() {
    if (admin.apps.length) return;
    const raw = process.env.GOOGLE_CREDENTIALS_JSON;
    if (!raw) throw new Error("GOOGLE_CREDENTIALS_JSON missing");
    let sa;
    try { sa = JSON.parse(raw); }
    catch { throw new Error("Invalid GOOGLE_CREDENTIALS_JSON"); }
    admin.initializeApp({ credential: admin.credential.cert(sa) });
}

function getDb() {
    initFirebaseAdmin();
    return admin.firestore();
}

function getAuth() {
    initFirebaseAdmin();
    return admin.auth();
}

export { normalizeSearchText };

function mapClientSearchResult(id, data, includePets = true) {
    return {
        id,
        name: data.name || data.nombre || '',
        dni: data.dni || '',
        socioNumber: data.socioNumber || data.numeroSocio || data.socio_number || '',
        phone: data.phone || data.telefono || '',
        points: data.points ?? data.puntos ?? 0,
        accumulated_balance: data.accumulated_balance ?? 0,
        birthDate: data.birthDate || data.fechaNacimiento || '',
        isTestUser: data.isTestUser === true,
        pets: includePets ? (data.pets || []) : []
    };
}

/**
 * Resolves whether an eligible purchase generates a probabilistic automatic tier Mystery Box,
 * legacy threshold Mystery Box, or capped cashier sample Mystery Box.
 */
export function resolveMysteryBoxOutcome({
    mysteryBoxConfig = null,
    finalAmount = 0,
    generateMysteryBox = false,
    forceManualMysteryBox = false,
    clientData = {},
    isInsideWindow = true,
    randomFn = Math.random,
    nowMs = Date.now()
} = {}) {
    const mb = mysteryBoxConfig;
    if (!mb || !mb.enabled || !isInsideWindow) {
        return { shouldGenerate: false, isManualBox: false, blockedReason: 'disabled_or_window' };
    }

    const amountNum = Number(finalAmount || 0);
    const tiers = Array.isArray(mb.triggerTiers)
        ? mb.triggerTiers
            .filter(t => t && Number(t.minAmount) >= 0)
            .sort((a, b) => Number(b.minAmount) - Number(a.minAmount))
        : [];

    if (tiers.length > 0) {
        const matchedTier = tiers.find(t => amountNum >= Number(t.minAmount || 0));
        if (matchedTier) {
            const prob = Math.min(100, Math.max(0, Number(matchedTier.probabilityPct || 0)));
            const roll = (typeof randomFn === 'function' ? randomFn() : Math.random()) * 100;
            if (roll < prob) {
                return {
                    shouldGenerate: true,
                    isManualBox: false,
                    triggerType: 'auto_tier',
                    tierMinAmount: Number(matchedTier.minAmount || 0),
                    tierProbabilityPct: prob
                };
            }
        }
    } else {
        const minAmount = Number(mb.minAmount || 0);
        const isEligible = amountNum >= minAmount;
        const forcedByAdmin = mb.cashierDecision === false;
        const allowedByCashier = forcedByAdmin ? true : Boolean(generateMysteryBox);
        if (isEligible && allowedByCashier) {
            return {
                shouldGenerate: true,
                isManualBox: false,
                triggerType: 'auto_classic',
                tierMinAmount: minAmount,
                tierProbabilityPct: 100
            };
        }
    }

    if (forceManualMysteryBox && mb.allowCashierManualBox !== false) {
        const cooldownHours = Math.max(0, Number(mb.manualCooldownHours ?? 24));
        const rawLast = clientData?.lastManualMysteryBoxAt;
        const lastMs = rawLast
            ? (typeof rawLast.toMillis === 'function' ? rawLast.toMillis() : new Date(rawLast).getTime())
            : 0;
        if (cooldownHours > 0 && lastMs > 0 && !Number.isNaN(lastMs) && (nowMs - lastMs) < cooldownHours * 3600000) {
            return { shouldGenerate: false, isManualBox: false, blockedReason: 'manual_cooldown' };
        }
        const minPts = Math.max(1, Number(mb.manualMinPoints ?? 2) || 2);
        const maxPts = Math.max(minPts, Number(mb.manualMaxPoints ?? 5) || 5);
        return {
            shouldGenerate: true,
            isManualBox: true,
            triggerType: 'manual_sample',
            manualMinPoints: minPts,
            manualMaxPoints: maxPts
        };
    }

    return { shouldGenerate: false, isManualBox: false, blockedReason: 'not_won' };
}

export function filterAndRankClients(docsList, rawQuery, maxResults = 15) {
    const qNorm = normalizeSearchText(rawQuery);
    if (!qNorm) return [];
    const tokens = qNorm.split(/\s+/).filter(Boolean);
    const scored = [];

    for (const item of docsList) {
        const data = item.data || item;
        if (data.role === 'admin') continue;

        const nameRaw = data.name || data.nombre || '';
        const nameNorm = normalizeSearchText(nameRaw);
        const dniNorm = normalizeSearchText(data.dni || '');
        const socioNorm = normalizeSearchText(data.socioNumber ?? data.numeroSocio ?? data.socio_number ?? '');
        const phoneNorm = normalizeSearchText(data.phone || data.telefono || '');
        const haystack = `${nameNorm} ${dniNorm} ${socioNorm} ${phoneNorm}`.trim();

        const allMatch = tokens.every((tok) => haystack.includes(tok));
        if (!allMatch) continue;

        let score = 20;
        if (socioNorm === qNorm || dniNorm === qNorm) score = 100;
        else if (nameNorm.startsWith(qNorm) || dniNorm.startsWith(qNorm) || socioNorm.startsWith(qNorm)) score = 80;
        else if (nameNorm.split(/\s+/).some((w) => w.startsWith(qNorm))) score = 60;

        scored.push({
            score,
            client: mapClientSearchResult(item.id, data)
        });
    }

    scored.sort((a, b) => b.score - a.score || (a.client.name || '').localeCompare(b.client.name || ''));
    return scored.slice(0, maxResults).map((s) => s.client);
}

export async function buildClubFinancialMetrics(db, queryParams = {}) {
    const [configSnap, prizesSnap, usersSnap, effectiveNow] = await Promise.all([
        db.collection('config').doc('general').get(),
        db.collection('prizes').where('active', '==', true).get(),
        db.collection('users')
            .select('role', 'name', 'nombre', 'dni', 'source', 'points', 'puntos', 'expirationDetails', 'nextExpirationDate', 'nextExpirationAmount')
            .get(),
        getEffectiveDate(db, queryParams?.simulatedDate)
    ]);

    const configData = configSnap.exists ? (configSnap.data() || {}) : {};
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

    const manualPointValue = Number(configData.pointValue) || 10;
    const calcMethod = configData.pointCalculationMethod || (configData.useAutomaticPointValue ? 'average' : 'manual');
    const pointValueBudget = Number(configData.pointValueBudget) || 0;

    let totalRatio = 0;
    let totalCostRatio = 0;
    let prizeCount = 0;
    prizesSnap.forEach((d) => {
        const p = d.data() || {};
        if (Number(p.cashValue) > 0 && Number(p.pointsRequired) >= 1) {
            totalRatio += Number(p.cashValue) / Number(p.pointsRequired);
            const prizeCost = Number(p.internalCost) > 0 ? Number(p.internalCost) : Number(p.cashValue);
            totalCostRatio += prizeCost / Number(p.pointsRequired);
            prizeCount++;
        }
    });

    const pointValueReal = prizeCount > 0 ? round2(totalRatio / prizeCount) : manualPointValue;
    const pointCostValueReal = prizeCount > 0 ? round2(totalCostRatio / prizeCount) : round2(pointValueReal * 0.35);

    // Fecha actual efectiva en Argentina (YYYY-MM-DD)
    const arNowStr = effectiveNow.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const startOfTodayMs = new Date(`${arNowStr}T00:00:00-03:00`).getTime();
    const next30DateObj = new Date(startOfTodayMs + 30 * 86400000);
    const next30Str = next30DateObj.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });

    const toArDateStr = (rawVal) => {
        if (!rawVal) return '';
        if (typeof rawVal === 'string') return rawVal.slice(0, 10);
        const d = typeof rawVal.toDate === 'function' ? rawVal.toDate() : new Date(rawVal);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    };

    let totalClients = 0;
    let pwaClients = 0;
    let localClients = 0;
    let clientsWithBalance = 0;
    let rawSystemPoints = 0;
    let virtualExpiredPoints = 0;
    let expiring30DaysPoints = 0;
    let expiring30DaysUsers = 0;

    usersSnap.forEach((docSnap) => {
        const u = docSnap.data() || {};
        if (u.role === 'admin') return;
        const hasIdentity = Boolean(u.name || u.nombre || u.dni || u.points !== undefined || u.puntos !== undefined);
        if (!hasIdentity) return;

        totalClients++;
        if (u.source === 'pwa') pwaClients++;
        else localClients++;

        const userPts = Math.max(0, Number(u.points ?? u.puntos ?? 0));
        rawSystemPoints += userPts;

        let expiredForUser = 0;
        let userExp30 = 0;

        if (Array.isArray(u.expirationDetails) && u.expirationDetails.length > 0) {
            u.expirationDetails.forEach((item) => {
                if (!item || !(Number(item.points) > 0)) return;
                const dStr = toArDateStr(item.date);
                if (!dStr) return;
                if (dStr < arNowStr) {
                    expiredForUser += Number(item.points);
                } else if (dStr <= next30Str) {
                    userExp30 += Number(item.points);
                }
            });
            expiredForUser = Math.min(userPts, expiredForUser);
            virtualExpiredPoints += expiredForUser;
            const activePts = Math.max(0, userPts - expiredForUser);
            userExp30 = Math.min(activePts, userExp30);
            if (activePts > 0) clientsWithBalance++;
        } else {
            const activePts = userPts;
            if (activePts > 0) clientsWithBalance++;
            if (u.nextExpirationDate && Number(u.nextExpirationAmount || 0) > 0) {
                const nextStr = String(u.nextExpirationDate).slice(0, 10);
                if (nextStr >= arNowStr && nextStr <= next30Str) {
                    userExp30 = Math.min(activePts, Number(u.nextExpirationAmount || 0));
                }
            }
        }

        if (userExp30 > 0) {
            expiring30DaysPoints += userExp30;
            expiring30DaysUsers++;
        }
    });

    const circulatingPoints = Math.max(0, Math.round(rawSystemPoints - virtualExpiredPoints));

    let rawPV = manualPointValue;
    if (calcMethod === 'average') rawPV = pointValueReal;
    else if (calcMethod === 'budget' && rawSystemPoints > 0) rawPV = pointValueBudget / rawSystemPoints;

    const effectivePV = round2(rawPV);
    const effectiveCostPV = round2(calcMethod === 'manual' ? round2(effectivePV * 0.35) : pointCostValueReal);

    const circulatingValueList = Math.round(circulatingPoints * effectivePV);
    const circulatingValueCost = Math.round(circulatingPoints * effectiveCostPV);
    const expiring30DaysValueList = Math.round(expiring30DaysPoints * effectivePV);
    const expiring30DaysValueCost = Math.round(expiring30DaysPoints * effectiveCostPV);

    const validIsoDate = (val) => (/^\d{4}-\d{2}-\d{2}$/.test(String(val || '').trim()) ? String(val).trim() : '');
    const defaultStartStr = new Date(startOfTodayMs - 30 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const desdeStr = validIsoDate(queryParams?.desde) || defaultStartStr;
    const hastaStr = validIsoDate(queryParams?.hasta) || arNowStr;

    let emittedPoints = 0;
    let emittedOps = 0;
    let redeemedPoints = 0;
    let redeemedOps = 0;
    let expiredPoints = 0;
    let reversedPoints = 0;
    let redeemedMoney = 0;
    let redeemedCost = 0;
    let memberSpend = 0;
    let referralCount = 0;
    let historyQueryOk = true;

    try {
        const rangeStart = new Date(`${desdeStr}T00:00:00-03:00`);
        const rangeEnd = new Date(`${hastaStr}T23:59:59.999-03:00`);
        const histSnap = await db.collectionGroup('points_history')
            .where('date', '>=', admin.firestore.Timestamp.fromDate(rangeStart))
            .where('date', '<=', admin.firestore.Timestamp.fromDate(rangeEnd))
            .get();

        histSnap.forEach((docSnap) => {
            const d = docSnap.data() || {};
            const absPts = Math.abs(Number(d.amount || 0));
            const concept = String(d.concept || '').toLowerCase();

            if (d.type === 'credit') {
                if (d.status === 'reversed') return;
                emittedPoints += absPts;
                emittedOps++;
                if (d.reason === 'referral_bonus') referralCount++;
                memberSpend += Math.max(0, Number(d.moneySpent || 0));
                return;
            }

            if (d.type === 'debit') {
                const isExp = d.isExpirationAdjustment === true || concept.includes('vencimiento') || concept.includes('vencidos') || concept.includes('vencieron');
                if (isExp) {
                    expiredPoints += absPts;
                    return;
                }
                const isRev = d.reason === 'void_reversal' || concept.startsWith('anulación') || concept.startsWith('anulacion');
                if (isRev) {
                    reversedPoints += absPts;
                    return;
                }
                redeemedPoints += absPts;
                redeemedOps++;
                const val = Number(d.redeemedValue || 0) > 0 ? Number(d.redeemedValue) : (absPts * effectivePV);
                const costRatio = effectivePV > 0 ? (effectiveCostPV / effectivePV) : 0.35;
                const costVal = Number(d.internalCost || 0) > 0 ? Number(d.internalCost) : Math.round(val * costRatio);
                redeemedMoney += val;
                redeemedCost += costVal;
            }
        });
    } catch (histErr) {
        historyQueryOk = false;
        console.warn('[buildClubFinancialMetrics] Error consultando points_history:', histErr.message);
    }

    const redemptionRatePct = emittedPoints > 0 ? round1((redeemedPoints / emittedPoints) * 100) : 0;
    const breakageRatePct = emittedPoints > 0 ? round1((expiredPoints / emittedPoints) * 100) : 0;
    const breakageSavingsCost = Math.round(expiredPoints * effectiveCostPV);

    return {
        generatedAt: new Date().toISOString(),
        todayStr: arNowStr,
        pwaUrl: String(configData?.contact?.pwaUrl || '').trim(),
        pointsMoneyBase: Number(configData.pointsMoneyBase) || 100,
        pointsPerPeso: Number(configData.pointsPerPeso) || 1,
        calcMethod,
        pointValue: effectivePV,
        pointCostValue: effectiveCostPV,
        pointValueReal,
        pointCostValueReal,
        clients: {
            total: totalClients,
            pwa: pwaClients,
            local: localClients,
            withBalance: clientsWithBalance
        },
        liability: {
            circulatingPoints,
            circulatingValueList,
            circulatingValueCost,
            expiring30DaysPoints,
            expiring30DaysUsers,
            expiring30DaysValueList,
            expiring30DaysValueCost
        },
        period: {
            desde: desdeStr,
            hasta: hastaStr,
            historyQueryOk,
            emittedPoints: Math.round(emittedPoints),
            emittedOps,
            redeemedPoints: Math.round(redeemedPoints),
            redeemedOps,
            expiredPoints: Math.round(expiredPoints),
            reversedPoints: Math.round(reversedPoints),
            redeemedMoney: Math.round(redeemedMoney),
            redeemedCost: Math.round(redeemedCost),
            memberSpend: Math.round(memberSpend),
            referralCount,
            redemptionRatePct,
            breakageRatePct,
            breakageSavingsCost
        }
    };
}

// ---------- Handler ----------
export default async function handler(req, res) {
    applyStrictCors(req, res, "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();

    // MODO BÚSQUEDA (Para POS y Dashboard)
    if (req.method === "GET") {
        try {
            const db = getDb();
            const { q } = req.query;
            const apiKey = extractApiKeyHeader(req);
            const bearer = extractBearerToken(req);
            const expectedSecret = (process.env.API_SECRET_KEY || "").trim();

            let authorized = isValidApiSecret(apiKey, expectedSecret) || isValidApiSecret(bearer, expectedSecret);
            if (!authorized && bearer) {
                const caller = await resolveAuthenticatedCaller(db, getAuth(), req, { allowedRoles: ["admin", "editor"] });
                authorized = caller.isAdminOrEditor;
            }
            if (!authorized) {
                return res.status(401).json({ ok: false, error: "Unauthorized" });
            }

            const qTrim = String(q || '').trim();
            if (qTrim === '__metrics__') {
                const metrics = await buildClubFinancialMetrics(db, req.query || {});
                return res.status(200).json({ ok: true, metrics });
            }
            const isPrefetchConfig = qTrim === '__cfg__';
            const searchOnly = req.query?.searchOnly === '1' || req.query?.searchOnly === 'true';
            const includePetsParam = req.query?.includePets === '1';

            const results = new Map();
            const activePrizes = [];

            if (!isPrefetchConfig) {
                const parsed = parseSearchQueryMode(qTrim);
                if (!parsed.valid) {
                    if (searchOnly) {
                        return res.status(200).json({ ok: true, clients: [], queryTooShort: true, reason: parsed.reason || null });
                    }
                    // Si es llamada inicial con query corta sin searchOnly, devolvemos solo config sin escanear users
                } else {
                    const addSnapResults = (snaps) => {
                        snaps.forEach(snap => {
                            snap.docs.forEach(d => {
                                const data = d.data();
                                if (data.role === 'admin') return;
                                if (!results.has(d.id)) {
                                    results.set(d.id, mapClientSearchResult(d.id, data, !searchOnly || includePetsParam));
                                }
                            });
                        });
                    };

                    if (parsed.mode === 'socio') {
                        // Búsqueda exacta de socio por `*numero` (o `#numero`) sin escanear DNI/nombre
                        const primarySnaps = await Promise.all([
                            db.collection('users').where('socioNumber', '==', parsed.numVal).limit(5).get(),
                            db.collection('users').where('socioNumber', '==', parsed.numStr).limit(5).get()
                        ]);
                        addSnapResults(primarySnaps);

                        if (results.size === 0) {
                            const legacySnaps = await Promise.all([
                                db.collection('users').where('numeroSocio', '==', parsed.numVal).limit(5).get(),
                                db.collection('users').where('numeroSocio', '==', parsed.numStr).limit(5).get(),
                                db.collection('users').where('socio_number', '==', parsed.numVal).limit(5).get(),
                                db.collection('users').where('socio_number', '==', parsed.numStr).limit(5).get()
                            ]);
                            addSnapResults(legacySnaps);
                        }
                    } else if (parsed.mode === 'dni') {
                        // Búsqueda exclusivamente por DNI (mínimo 4 dígitos, cero fallback de 1500)
                        if (parsed.digits.length >= 7) {
                            const exactSnaps = await Promise.all([
                                db.collection('users').where('dni', '==', parsed.digits).limit(5).get(),
                                db.collection('users').where('dniSearch', '==', parsed.digits).limit(5).get(),
                                db.collection('users').where('dni', '==', parsed.numVal).limit(5).get()
                            ]);
                            addSnapResults(exactSnaps);
                        }
                        if (results.size === 0) {
                            const prefixSnap = await db.collection('users')
                                .where('dni', '>=', parsed.digits)
                                .where('dni', '<=', parsed.digits + '\uf8ff')
                                .limit(10)
                                .get();
                            addSnapResults([prefixSnap]);
                        }
                    } else if (parsed.mode === 'name') {
                        // Búsqueda exclusivamente por nombre/apellido normalizado (>= 3 letras)
                        const firstTok = (parsed.tokens[0] || parsed.norm).slice(0, 20);
                        const capWord = qTrim.charAt(0).toUpperCase() + qTrim.slice(1).toLowerCase();
                        const titleWord = qTrim.replace(/\b\w/g, (c) => c.toUpperCase());

                        const nameSnaps = await Promise.all([
                            db.collection('users').where('searchTokens', 'array-contains', firstTok).limit(20).get(),
                            db.collection('users').where('searchNameLower', '>=', parsed.norm).where('searchNameLower', '<=', parsed.norm + '\uf8ff').limit(10).get(),
                            db.collection('users').where('name', '>=', capWord).where('name', '<=', capWord + '\uf8ff').limit(10).get(),
                            ...(titleWord !== capWord
                                ? [db.collection('users').where('name', '>=', titleWord).where('name', '<=', titleWord + '\uf8ff').limit(10).get()]
                                : [])
                        ]);

                        const candidates = new Map();
                        nameSnaps.forEach(snap => {
                            snap.docs.forEach(d => {
                                if (!candidates.has(d.id)) candidates.set(d.id, { id: d.id, data: d.data() });
                            });
                        });

                        const ranked = filterAndRankClients(Array.from(candidates.values()), qTrim, 15);
                        ranked.forEach((c) => {
                            if (!results.has(c.id)) results.set(c.id, { ...c, pets: (!searchOnly || includePetsParam) ? c.pets : [] });
                        });

                        // Solo si ningún documento moderno matcheó (results.size === 0), fallback acotado legacy
                        if (results.size === 0) {
                            const legacySnap = await db.collection('users')
                                .select('name', 'nombre', 'dni', 'socioNumber', 'numeroSocio', 'socio_number', 'phone', 'telefono', 'points', 'puntos', 'accumulated_balance', 'birthDate', 'fechaNacimiento', 'role', 'isTestUser')
                                .limit(200)
                                .get();
                            const legacyRanked = filterAndRankClients(
                                legacySnap.docs.map(d => ({ id: d.id, data: d.data() })),
                                qTrim,
                                15
                            );
                            legacyRanked.forEach((c) => {
                                if (!results.has(c.id)) results.set(c.id, { ...c, pets: [] });
                            });
                        }
                    }
                }
            }

            if (searchOnly && !isPrefetchConfig) {
                return res.status(200).json({
                    ok: true,
                    searchOnly: true,
                    clients: Array.from(results.values())
                });
            }

            // 4. Obtener ratio de conversión oficial (config/general)
            const configSnap = await db.collection('config').doc('general').get();
            const configData = configSnap.exists ? configSnap.data() : {};
            const allowPets = configData.enablePetModule === true;
            if (!allowPets) {
                results.forEach((c, id) => { results.set(id, { ...c, pets: [] }); });
            }

            const pointsMoneyBase = Number(configData.pointsMoneyBase) || 100;
            const pointsPerPeso = Number(configData.pointsPerPeso) || 1;

            // 5. Obtener Campañas Activas (Promociones)
            // --- RELOJ SIMULADO ---
            const now = await getEffectiveDate(db, req.query.simulatedDate);
            
            // AJUSTE TIMEZONE: Argentina es UTC-3. 
            // Usamos UTC methods sobre un objeto desplazado para obtener la fecha local de AR de forma consistente en el servidor.
            const nowArg = now;

            const todayDay = nowArg.getDay();
            const year = nowArg.getFullYear();
            const month = String(nowArg.getMonth() + 1).padStart(2, '0');
            const day = String(nowArg.getDate()).padStart(2, '0');
            const todayStr = `${year}-${month}-${day}`;

            // Marketing Dinámico: Obtener hora actual en HH:mm (Local AR)
            const currentHour = String(now.getHours()).padStart(2, '0');
            const currentMin = String(now.getMinutes()).padStart(2, '0');
            const currentTimeStr = `${currentHour}:${currentMin}`;

            const campSnap = await db.collection('campanas').where('active', '==', true).get();
            const activePromotions = [];

            campSnap.docs.forEach(doc => {
                const b = doc.data();

                // 1. Filtro de fechas (comparación de strings YYYY-MM-DD)
                if (b.startDate && typeof b.startDate === 'string' && b.startDate > todayStr) return;
                if (b.endDate && typeof b.endDate === 'string' && b.endDate < todayStr) return;

                // 3. Filtro de hora (Marketing Dinámico / Ofertas Flash)
                // Usamos un buffer de tolerancia para el GET para que el front pueda mostrar "TOLERANCIA"
                const flashGrace = b.isFlash ? ((b.flashGraceMins !== undefined && b.flashGraceMins !== null && !isNaN(Number(b.flashGraceMins))) ? Number(b.flashGraceMins) : 15) : 0;

                if (b.startTime && typeof b.startTime === 'string' && b.startTime > currentTimeStr) return;

                if (b.endTime && typeof b.endTime === 'string') {
                    // Si ya pasó la hora final, verificar si está dentro del buffer de tolerancia
                    const [endH, endM] = b.endTime.split(':').map(Number);
                    const endTimestamp = new Date(now);
                    endTimestamp.setHours(endH, endM + flashGrace, 0, 0);

                    if (now > endTimestamp) return; // Excedió la tolerancia (o la hora final si grace es 0)
                }

                // 2. Filtro por día de la semana (priorizar flashDays si es isFlash)
                const targetDays = b.isFlash ? b.flashDays : b.daysOfWeek;
                if (targetDays && Array.isArray(targetDays) && targetDays.length > 0) {
                    if (!targetDays.includes(todayDay)) return;
                }

                // Determinar Recompensa (Priorizar Flash si estamos dentro del filtro y es flash)
                const isApplyingFlash = b.isFlash;
                const rType = isApplyingFlash ? (b.flashRewardType || b.rewardType) : b.rewardType;
                const rValue = isApplyingFlash ? (Number(b.flashRewardValue) ?? b.rewardValue) : b.rewardValue;
                const rText = isApplyingFlash ? (b.flashRewardText || b.rewardText) : b.rewardText;

                // Tipos permitidos (SOLO FIXED, MULTIPLIER, TEXT en este contexto si es flash, o los estándar)
                if (rType === 'FIXED' || rType === 'MULTIPLIER' || rType === 'TEXT' || rType === 'INFO') {
                    activePromotions.push({
                        id: doc.id,
                        name: b.name || 'Sin nombre',
                        title: isApplyingFlash ? (b.flashTitle || b.title || b.name || 'Flash') : (b.title || b.name || 'Promoción'),
                        description: isApplyingFlash ? (b.flashDescription || b.description || '') : (b.description || ''),
                        rewardType: rType,
                        rewardValue: Number(rValue) || 0,
                        rewardText: rText,
                        isFlash: b.isFlash,
                        startTime: b.startTime || '',
                        endTime: b.endTime || '',
                        flashGraceMins: b.flashGraceMins || 0
                    });
                }
            });

            // 6. Obtener Premios Activos
            const prizeSnap = await db.collection('prizes').where('active', '==', true).get();
            prizeSnap.forEach(doc => {
                const p = doc.data();
                const posSkus = extractPosSkus(p);
                activePrizes.push({
                    id: doc.id,
                    name: p.name,
                    pointsRequired: p.pointsRequired,
                    image: p.image || '',
                    description: p.description || '',
                    stock: p.stock ?? 99,
                    cashValue: Number(p.cashValue) || 0,
                    internalCost: Number(p.internalCost) || 0,
                    isInternal: p.isInternal || false,
                    requiresMinimumPurchase: p.requiresMinimumPurchase || false,
                    minimumPurchaseAmount: p.minimumPurchaseAmount || 0,
                    posType: p.posType || '',
                    posSku: posSkus[0] || '',
                    posSkus
                });
            });

            return res.status(200).json({
                ok: true,
                clients: Array.from(results.values()),
                pwaUrl: String(configData?.contact?.pwaUrl || '').trim(),
                pointValue: Number(configData.pointValue) || 10,
                pointsMoneyBase,
                pointsPerPeso,
                discountRecoveryRatio: Number(configData.discountRecoveryRatio) || 0,
                enableExternalIntegration: configData.enableExternalIntegration !== false,

                enablePetModule: configData.enablePetModule === true,  // Flag para la extensión
                allowEmployeePrizeOverride: configData.allowEmployeePrizeOverride === true, // Para el catálogo
                strictMinimumPurchaseBlock: configData.strictMinimumPurchaseBlock === true, // Bloqueo estricto
                mysteryBox: configData.mysteryBox || null,
                activePromotions,
                activePrizes,
                todayStr // Para debugging
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    }

    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method Not Allowed" });

    if (req.query?.action === 'reverse' || req.body?.action === 'reverse') {
        return reversePointsHandler(req, res);
    }
    if (req.query?.action === 'sync_simulator' || req.body?.action === 'sync_simulator') {
        return syncSimulatorHandler(req, res);
    }

    try {
        const db = getDb();
        const { uid, reason, amountOverride, amount, concept, metadata, bonusIds, applyWhatsApp, skipNotifications, isPetFood, petIds, isPetLitter, petLitterIds, date, generateMysteryBox, forceManualMysteryBox } = req.body || {};

        // 1. Autenticación (DUAL MODE)
        let isAdmin = false;
        let requestUid = null;
        let executorRole = 'client';
        let verifiedExecutor = 'admin';

        const apiKey = extractApiKeyHeader(req);
        const bearer = extractBearerToken(req);
        const expectedSecret = (process.env.API_SECRET_KEY || "").trim();

        if (isValidApiSecret(apiKey, expectedSecret) || isValidApiSecret(bearer, expectedSecret)) {
            isAdmin = true;
            executorRole = 'api';
            verifiedExecutor = 'api';
        } else if (bearer) {
            const caller = await resolveAuthenticatedCaller(db, getAuth(), req, { allowedRoles: ["admin", "editor"] });
            if (!caller.ok) {
                return res.status(401).json({ ok: false, error: "Invalid Token" });
            }
            requestUid = caller.uid;
            verifiedExecutor = caller.email || caller.uid || 'client';
            if (caller.isAdminOrEditor) {
                isAdmin = true;
                executorRole = caller.role || 'admin';
            }
        } else {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }

        // 2. Validación de Target
        const targetUid = isAdmin ? uid : requestUid; // Admin elige a quien, Usuario solo a sí mismo
        if (!targetUid) return res.status(400).json({ ok: false, error: "Missing Target UID" });

        // Si es Usuario intentando asignarse a otro
        if (!isAdmin && uid && uid !== requestUid) {
            return res.status(403).json({ ok: false, error: "Forbidden: Can only assign to self" });
        }

        // 3. Chequeo de Integración Externa
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.exists ? configSnap.data() : {};

        if (reason === 'external_integration') {
            if (config.enableExternalIntegration === false) {
                return res.status(403).json({ ok: false, error: "External integration is disabled in settings" });
            }
        }

        // 4. Determinar Monto de Puntos y Saldo Acumulado
        let points = 0;
        const clientSnap = await db.collection('users').doc(targetUid).get();
        const currentAccumulated = clientSnap.exists ? Number(clientSnap.data().accumulated_balance ?? 0) : 0;
        let newAccumulatedBalance = currentAccumulated; // Por defecto mantenemos el saldo anterior
        const finalAmount = amountOverride || amount;

        // --- RELOJ SIMULADO (solo admin/API puede simular fecha) ---
        const allowedSimDate = isAdmin ? req.body?.simulatedDate : null;
        const now = await getEffectiveDate(db, allowedSimDate);
        const trueNow = await getTrueEffectiveDate(db, allowedSimDate);
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

        if (isAdmin && finalAmount) {
            let basePoints = 0;
            if (reason === 'external_integration') {
                // --- CÁLCULO DE PUNTOS ---
                const base = Number(config.pointsMoneyBase) || 100;
                const ratio = Number(config.pointsPerPeso) || 1;
                const costPerPoint = base / ratio;

                const totalVal = Number(finalAmount) + currentAccumulated;
                
                // Puntos exclusivos de esta compra
                const purchasePoints = Math.floor(Number(finalAmount) / costPerPoint);
                // Puntos que se completan gracias al saldo acumulado previo
                const pointsFromBalance = Math.floor(totalVal / costPerPoint) - purchasePoints;
                
                basePoints = purchasePoints + pointsFromBalance;
                newAccumulatedBalance = totalVal % costPerPoint;
            } else {
                // Modo Manual (ya viene en puntos)
                basePoints = Number(finalAmount);
                newAccumulatedBalance = currentAccumulated;
            }

            let promoDetails = "";
            // Aplicar Bonos/Promociones seleccionadas (ahora disponible para ambos modos desde el Admin)
            if (bonusIds && Array.isArray(bonusIds) && bonusIds.length > 0) {
                let totalBonus = 0;
                let totalMultiplier = 1;

                const bonusSnaps = await Promise.all(bonusIds.map(bid => db.collection('campanas').doc(bid).get()));
                bonusSnaps.forEach(bsnap => {
                    if (bsnap.exists) {
                        const b = bsnap.data();

                        // Lógica de Recompensa Flash (Autónoma y sensible al tiempo)
                        let useFlashReward = b.isFlash;
                        if (b.isFlash && (b.startTime || b.endTime)) {
                            // Usamos el 'now' simulado
                            const curHHmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

                            const isAfterStart = !b.startTime || b.startTime <= curHHmm;

                            // Check end time with grace
                            let isBeforeEnd = true;
                            if (b.endTime) {
                                const [endH, endM] = b.endTime.split(':').map(Number);
                                const flashGrace = (b.flashGraceMins !== undefined && b.flashGraceMins !== null && !isNaN(Number(b.flashGraceMins))) ? Number(b.flashGraceMins) : 15;
                                const endTimestamp = new Date(now);
                                endTimestamp.setHours(endH, endM + flashGrace, 0, 0);

                                if (now > endTimestamp) {
                                    isBeforeEnd = false;
                                }
                            }

                            if (!isAfterStart || !isBeforeEnd) {
                                // Si es flash pero fuera de horario (incluyendo gracia), NO aplicamos.
                                useFlashReward = false;
                            }
                        }

                        if (b.isInternal && !clientSnap.data().isTestUser) {
                            console.log(`[API] Skipping internal bonus ${b.name} for non-test user ${targetUid}`);
                            return;
                        }

                        const rType = useFlashReward ? (b.flashRewardType || b.rewardType) : b.rewardType;
                        const rValue = useFlashReward ? (Number(b.flashRewardValue) ?? b.rewardValue) : b.rewardValue;
                        const rText = useFlashReward ? (b.flashRewardText || b.rewardText) : b.rewardText;

                        if (rType === 'FIXED') totalBonus += (Number(rValue) || 0);
                        if (rType === 'MULTIPLIER') totalMultiplier *= (Number(rValue) || 1);
                        if (rType === 'TEXT' && rText) {
                            const promoName = useFlashReward ? (b.flashTitle || b.title || b.name || "Flash") : (b.title || b.name || "Promo");
                            promoDetails += (promoDetails ? ", " : " + Bono: ") + promoName + ` (${rText})`;
                        }

                        if (rType !== 'TEXT') {
                            const promoName = useFlashReward ? (b.flashTitle || b.title || b.name || "Flash") : (b.title || b.name || "Promo");
                            const bonusAction = rType === 'MULTIPLIER' ? `x${rValue}` : `+${rValue}`;
                            promoDetails += (promoDetails ? ", " : " + Bono: ") + promoName + ` (${bonusAction})`;
                        }
                    }
                });

                points = Math.floor(basePoints * totalMultiplier) + totalBonus;
            } else {
                points = basePoints;
            }

            // Expose it to the transaction logic
            req.body.calculatedPromoDetails = promoDetails;
        } else {
            // Modo Reglas de Negocio (Bienvenida, Dirección, etc)
            const cSnapData = clientSnap.exists ? (clientSnap.data() || {}) : {};
            const awardedFlags = cSnapData.rewards_awarded || {};
            const hasCompleteAddress = cSnapData.domicilio?.status === 'complete' ||
                Boolean((cSnapData.calle || cSnapData.domicilio?.components?.calle) &&
                    (cSnapData.localidad || cSnapData.domicilio?.components?.localidad) &&
                    (cSnapData.provincia || cSnapData.domicilio?.components?.provincia));

            if (reason === 'profile_address') {
                // VERIFICACIÓN DE SEGURIDAD: ¿Ya recibió este bono o completó dirección?
                const historySnap = await db.collection('users').doc(targetUid).collection('points_history')
                    .where('reason', '==', 'profile_address')
                    .limit(1)
                    .get();

                if (awardedFlags.profile_address || !historySnap.empty) {
                    return res.status(400).json({ ok: false, error: "Bono de domicilio ya otorgado anteriormente" });
                }
                if (!isAdmin && !hasCompleteAddress) {
                    return res.status(400).json({ ok: false, error: "El domicilio debe estar completo para otorgar este bono" });
                }

                points = config.enableAddressBonus === false ? 0 : (Number(config.pointsForAddress) || 50);
            } else if (reason === 'welcome_signup') {
                const welcomeSnap = await db.collection('users').doc(targetUid).collection('points_history')
                    .where('reason', '==', 'welcome_signup')
                    .limit(1)
                    .get();
                if (awardedFlags.welcome_signup || !welcomeSnap.empty) {
                    return res.status(200).json({
                        ok: true,
                        alreadyAwarded: true,
                        pointsAdded: 0,
                        newBalance: Number(cSnapData.points ?? cSnapData.puntos ?? 0),
                        message: "Bono de bienvenida ya otorgado anteriormente"
                    });
                }

                const welcomePts = config.enableWelcomeBonus === false ? 0 : (Number(config.welcomePoints) || 0);
                let addressPts = 0;
                if (metadata?.includeAddressBonus && !awardedFlags.profile_address && (isAdmin || hasCompleteAddress)) {
                    addressPts = config.enableAddressBonus === false ? 0 : (Number(config.pointsForAddress) || 0);
                    req._includeAddressBonusAwarded = addressPts > 0;
                }
                points = welcomePts + addressPts;

                if (addressPts > 0) {
                    req.body.calculatedPromoDetails = " (Registro + Domicilio)";
                }
            } else {
                return res.status(400).json({ ok: false, error: "Unknown reason or missing amount" });
            }
        }

        if (points < 0) return res.status(400).json({ ok: false, error: "Negative points not allowed" });

        // 5. Idempotencia & Transacción
        const clientRef = db.collection("users").doc(targetUid);
        const rawIdemp = req.body?.idempotencyKey || (metadata?.ventaId ? `${metadata?.source || 'ext'}_${metadata.ventaId}` : '');
        const safeIdempId = rawIdemp ? ('ext_' + String(rawIdemp).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)) : '';
        const idempRef = safeIdempId ? clientRef.collection('points_history').doc(safeIdempId) : null;
        let result = { ok: false, debug: {}, auditDetails: [] };

        // (now y todayStr ya definidos arriba)

        let recordDate = trueNow;
        let recordDateStr = todayStr;
        if (isAdmin && req.body?.date) {
            if (req.body.date === todayStr) {
                recordDate = trueNow;
                recordDateStr = todayStr;
            } else {
                recordDate = new Date(req.body.date + 'T12:00:00Z');
                recordDateStr = req.body.date;
            }
        }

        // 5. Determinar Días de Validez (Escalas)
        const expirationRules = config.expirationRules || [];
        const validityDays = getValidityDays(points, expirationRules);
        const expirationDate = new Date(recordDate);
        expirationDate.setDate(expirationDate.getDate() + validityDays);
        expirationDate.setHours(12, 0, 0, 0); // Normalize to midday to prevent timezone drift
        let expirationDateStr = "";
        if (points > 0) {
            const y = expirationDate.getFullYear();
            const m = String(expirationDate.getMonth() + 1).padStart(2, '0');
            const d = String(expirationDate.getDate()).padStart(2, '0');
            expirationDateStr = `${d}/${m}/${y}`;
        }


        await db.runTransaction(async (tx) => {
            const clientSnap = await tx.get(clientRef);
            if (!clientSnap.exists) throw new Error("Client not found");
            const cData = clientSnap.data();

            if (idempRef) {
                const existingIdemp = await tx.get(idempRef);
                if (existingIdemp.exists) {
                    const prev = existingIdemp.data() || {};
                    result = {
                        ok: true,
                        alreadyAwarded: true,
                        pointsAdded: Number(prev.amount || 0),
                        newBalance: Number(cData.points ?? cData.puntos ?? 0),
                        newAccumulatedBalance: Number(cData.accumulated_balance ?? 0),
                        historyId: idempRef.id,
                        mysteryBoxId: prev.mysteryBoxId || null,
                        mysteryBoxGenerated: Boolean(prev.mysteryBoxId),
                        mysteryBoxIsManual: Boolean(prev.mysteryBoxIsManual),
                        showMysteryBoxAlert: Boolean(prev.mysteryBoxId),
                        guestData: {
                            name: cData.name || cData.nombre || 'Socio',
                            phone: cData.phone || cData.telefono || '',
                            email: cData.email || cData.correo,
                            dni: cData.dni || '',
                            socioNumber: cData.socioNumber || cData.numeroSocio || cData.socio_number || '',
                            expirationDateStr
                        },
                        auditDetails: []
                    };
                    return;
                }
            }

            // Lógica de Referidos (Pre-lectura)
            let referrerSnap = null;
            const isExternal = reason === 'external_integration';
            const hasReferrer = !!cData.referredBy;
            const isReferralEnabled = config.referrals && (config.referrals.enabled === true || config.referrals.enabled === 'true');
            const alreadyProcessed = cData.referralStats?.processed === true;

            result.debug = { isExternal, hasReferrer, isReferralEnabled, alreadyProcessed, referredBy: cData.referredBy };

            if (isExternal && isReferralEnabled && hasReferrer && !alreadyProcessed) {
                const referrerRef = db.collection('users').doc(cData.referredBy);
                referrerSnap = await tx.get(referrerRef);
            }

            // Validación de Ventana Horaria y Caja Sorpresa (antes de escribir historyRef para guardar mysteryBoxId)
            if (reason === 'welcome_signup' && cData.rewards_awarded?.welcome_signup) {
                result = {
                    ok: true,
                    alreadyAwarded: true,
                    pointsAdded: 0,
                    newBalance: Number(cData.points ?? cData.puntos ?? 0),
                    newAccumulatedBalance: Number(cData.accumulated_balance ?? 0)
                };
                return;
            }
            if (reason === 'profile_address' && cData.rewards_awarded?.profile_address) {
                throw new Error("Bono de domicilio ya otorgado anteriormente");
            }

            const startConfig = config.messaging?.engineAllowedStartHour ?? 6;
            const endConfig = config.messaging?.engineAllowedEndHour ?? 6;
            const isInsideWindow = isInsideTimeWindow(startConfig, endConfig, now);
            const isExplicitSimulatedDate = Boolean(allowedSimDate);
            const mbOutcome = resolveMysteryBoxOutcome({
                mysteryBoxConfig: config.mysteryBox,
                finalAmount,
                generateMysteryBox,
                forceManualMysteryBox: Boolean(forceManualMysteryBox),
                clientData: cData,
                isInsideWindow,
                nowMs: trueNow.getTime()
            });
            let generatedMbId = null;
            if (mbOutcome.shouldGenerate) {
                generatedMbId = 'MBX-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();
            }
            if (mbOutcome.blockedReason === 'manual_cooldown') {
                result.mysteryBoxManualBlockedReason = 'cooldown';
            }

            const manualMbTs = isExplicitSimulatedDate
                ? admin.firestore.Timestamp.fromDate(trueNow)
                : admin.firestore.FieldValue.serverTimestamp();

            const historyRef = idempRef || clientRef.collection('points_history').doc();
            const moneySpent = req.body?.moneySpent || (reason === 'external_integration' && finalAmount ? Number(finalAmount) : 0);
            const lazySearchBackfill = (!Array.isArray(cData.searchTokens) || !cData.searchNameLower)
                ? buildUserSearchFields(cData)
                : {};

            // --- ACTUALIZACIÓN DEL CLIENTE (INVITADO) ---
            if (points > 0) {
                const currentPoints = Number(cData.points ?? cData.puntos ?? 0);
                const newPoints = (isNaN(currentPoints) ? 0 : currentPoints) + points;
                const finalConcept = (concept || (reason === 'welcome_signup' ? 'Puntos de Bienvenida' : (reason === 'profile_address' ? 'Premio por completar dirección' : 'Compra en local'))) + (req.body?.calculatedPromoDetails || "");

                const clientUpdate = {
                    ...lazySearchBackfill,
                    points: admin.firestore.FieldValue.increment(points),
                    puntos: admin.firestore.FieldValue.increment(points),
                    accumulated_balance: newAccumulatedBalance,
                    accumulated_balance_updated_at: admin.firestore.FieldValue.serverTimestamp(),
                    [`rewards_awarded.${reason}`]: true,
                    ...(req._includeAddressBonusAwarded ? { 'rewards_awarded.profile_address': true } : {}),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastPurchaseDate: admin.firestore.Timestamp.fromDate(recordDate),
                    ...(generatedMbId && mbOutcome.isManualBox ? { lastManualMysteryBoxAt: manualMbTs } : {}),
                    // Limitamos el historial rápido a los últimos 100 movimientos para fluidez en la App
                    historialPuntos: [...(cData.historialPuntos || []), {
                        fechaObtencion: admin.firestore.Timestamp.fromDate(recordDate),
                        puntosObtenidos: points,
                        puntosDisponibles: points,
                        diasCaducidad: validityDays,
                        origen: finalConcept,
                        estado: 'Activo'
                    }].slice(-100)
                };

                // Mascota Food Logic (V.1.4.31) - Sincronizar ciclo desde compra
                if (isPetFood && petIds.length > 0 && Array.isArray(cData.pets)) {
                    clientUpdate.pets = cData.pets.map(p => {
                        if (petIds.includes(p.id)) {
                            return { ...p, lastPurchaseDate: recordDateStr, lastFoodAlertDate: null };
                        }
                        return p;
                    });
                }
                
                if (isPetLitter && petLitterIds && petLitterIds.length > 0 && Array.isArray(cData.pets)) {
                      clientUpdate.pets = (clientUpdate.pets || cData.pets).map(p => {
                          if (petLitterIds.includes(p.id)) {
                              return { ...p, lastLitterPurchaseDate: recordDateStr, lastLitterWhatsAppDate: null, lastLitterAlertDate: null };
                          }
                          return p;
                      });
                }

                tx.update(clientRef, clientUpdate);

                // Logs e Inbox
                tx.set(historyRef, {
                    amount: points,
                    moneySpent,
                    type: 'credit',
                    reason: reason || 'manual',
                    concept: finalConcept,
                    date: admin.firestore.Timestamp.fromDate(recordDate),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresAt: admin.firestore.Timestamp.fromDate(expirationDate),
                    remainingPoints: points,
                    balanceAfter: newPoints,
                    accumulatedBefore: currentAccumulated,
                    accumulatedAfter: newAccumulatedBalance,
                    accumulatedDelta: newAccumulatedBalance - currentAccumulated,
                    ventaId: metadata?.ventaId || null,
                    source: metadata?.source || null,
                    mysteryBoxId: generatedMbId,
                    mysteryBoxIsManual: Boolean(generatedMbId && mbOutcome.isManualBox)
                });

                if (!skipNotifications) {
                    let inboxMsg = `¡Has sumado ${points} puntos! (${finalConcept})`;
                    if (generatedMbId) {
                        inboxMsg += "\n\n🎁 ¡Has ganado una Caja Sorpresa! Ingresá a la app para jugar.";
                    }
                    tx.set(clientRef.collection('inbox').doc(), {
                        title: generatedMbId ? '¡Puntos y Caja Sorpresa! 🎁' : '¡Puntos Sumados! 💰',
                        body: inboxMsg,
                        url: generatedMbId ? `/play/${generatedMbId}` : '/',
                        type: 'pointsAdded', read: false, date: admin.firestore.FieldValue.serverTimestamp()
                    });
                }

                tx.set(db.collection('transactions').doc(), {
                    uid: targetUid, clientName: cData.name || cData.nombre || 'Socio', points, amount: moneySpent, type: 'credit',
                    reason: reason || 'manual', concept: finalConcept, ventaId: metadata?.ventaId || null, date: admin.firestore.Timestamp.fromDate(recordDate)
                });

                result.ok = true;
                result.pointsAdded = points;
                result.newBalance = newPoints;
                result.newAccumulatedBalance = newAccumulatedBalance;
                result.historyId = historyRef.id;
            } else {
                const currentPoints = Number(cData.points ?? cData.puntos ?? 0);
                const zeroUpdate = {};
                if (reason === 'external_integration' && Number(finalAmount || 0) > 0) {
                    zeroUpdate.accumulated_balance = newAccumulatedBalance;
                    zeroUpdate.accumulated_balance_updated_at = admin.firestore.FieldValue.serverTimestamp();
                    zeroUpdate.lastPurchaseDate = admin.firestore.Timestamp.fromDate(recordDate);
                    zeroUpdate.updatedAt = admin.firestore.FieldValue.serverTimestamp();
                }
                if (generatedMbId && mbOutcome.isManualBox) {
                    zeroUpdate.lastManualMysteryBoxAt = manualMbTs;
                }
                if (referrerSnap && referrerSnap.exists) {
                    zeroUpdate['referralStats.processed'] = true;
                    zeroUpdate['referralStats.processedAt'] = admin.firestore.FieldValue.serverTimestamp();
                }
                if (Object.keys(zeroUpdate).length > 0) {
                    tx.update(clientRef, zeroUpdate);
                }
                if (idempRef && reason === 'external_integration' && Number(finalAmount || 0) > 0) {
                    tx.set(idempRef, {
                        amount: 0,
                        moneySpent,
                        type: 'credit',
                        reason: reason || 'external_integration',
                        concept: concept || 'Compra en local (acumuló saldo)',
                        date: admin.firestore.Timestamp.fromDate(recordDate),
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        expiresAt: null,
                        remainingPoints: 0,
                        balanceAfter: currentPoints,
                        accumulatedBefore: currentAccumulated,
                        accumulatedAfter: newAccumulatedBalance,
                        accumulatedDelta: newAccumulatedBalance - currentAccumulated,
                        ventaId: metadata?.ventaId || null,
                        source: metadata?.source || null,
                        mysteryBoxId: generatedMbId,
                        mysteryBoxIsManual: Boolean(generatedMbId && mbOutcome.isManualBox)
                    });
                }
                if (generatedMbId && !skipNotifications) {
                    tx.set(clientRef.collection('inbox').doc(), {
                        title: '¡Ganaste una Caja Sorpresa! 🎁',
                        body: '🎁 ¡Has ganado una Caja Sorpresa en tu compra! Ingresá a la app para jugar.',
                        url: `/play/${generatedMbId}`,
                        type: 'pointsAdded',
                        read: false,
                        date: admin.firestore.FieldValue.serverTimestamp()
                    });
                }
                result.ok = true;
                result.pointsAdded = 0;
                result.newBalance = currentPoints;
                result.newAccumulatedBalance = newAccumulatedBalance;
                result.historyId = idempRef ? idempRef.id : null;
                result.message = referrerSnap && referrerSnap.exists
                    ? "Referral processed without points for guest"
                    : "No points added, accumulated balance updated";
            }

            // --- RECOMPENSA AL REFERENTE ---
            if (referrerSnap && referrerSnap.exists) {
                const rData = referrerSnap.data();
                const rRef = referrerSnap.ref;
                let referralBonusAmount = Number(config.referrals?.pointsForReferrer) || 200;
                let challengeBonus = 0;
                let tierReached = null;

                // Lógica de Desafío (Progresivo + Deadline)
                const challenge = config.referrals?.challenge;
                if (challenge && challenge.enabled) {
                    const todayStr = now.toISOString().split('T')[0];
                    if (todayStr >= challenge.startDate && todayStr <= challenge.endDate) {
                        // Contar cuántos referidos trajo en ESTE período de desafío
                        // Buscamos en el historial de puntos del referente
                        const historySnap = await tx.get(rRef.collection('points_history')
                            .where('reason', '==', 'referral_bonus')
                            .where('date', '>=', admin.firestore.Timestamp.fromDate(new Date(challenge.startDate + 'T00:00:00')))
                            .where('date', '<=', admin.firestore.Timestamp.fromDate(new Date(challenge.endDate + 'T23:59:59')))
                        );

                        const countInChallenge = historySnap.size + 1; // +1 por el actual que estamos procesando

                        // Buscar el tier más alto alcanzado
                        const tiers = challenge.tiers || [];
                        const sortedTiers = [...tiers].sort((a, b) => b.count - a.count); // De mayor a menor
                        const reached = sortedTiers.find(t => countInChallenge >= t.count);

                        if (reached) {
                            challengeBonus = Number(reached.bonus) || 0;
                            tierReached = reached.count;
                        }
                    }
                }

                const totalAwarded = referralBonusAmount + challengeBonus;
                const newRPoints = (Number(rData.points) || 0) + totalAwarded;

                const rValidityDays = getValidityDays(totalAwarded, expirationRules);
                const rExpirationDate = new Date(trueNow);
                rExpirationDate.setDate(rExpirationDate.getDate() + rValidityDays);
                rExpirationDate.setHours(12, 0, 0, 0); // Normalize to midday to prevent timezone drift
                const rY = rExpirationDate.getFullYear();
                const rM = String(rExpirationDate.getMonth() + 1).padStart(2, '0');
                const rD = String(rExpirationDate.getDate()).padStart(2, '0');
                const rExpirationDateStr = `${rD}/${rM}/${rY}`;

                const conceptBase = `Bono Invitado: ${cData.name || 'Amigo'}`;
                const conceptFinal = challengeBonus > 0
                    ? `${conceptBase} (+${challengeBonus} pts Desafío Nivel ${tierReached})`
                    : conceptBase;

                tx.update(rRef, {
                    points: newRPoints,
                    puntos: newRPoints,
                    'referralStats.count': admin.firestore.FieldValue.increment(1),
                    'referralStats.pointsEarned': admin.firestore.FieldValue.increment(totalAwarded),
                    historialPuntos: [...(rData.historialPuntos || []), {
                        fechaObtencion: admin.firestore.Timestamp.fromDate(trueNow),
                        puntosObtenidos: totalAwarded,
                        puntosDisponibles: totalAwarded,
                        diasCaducidad: rValidityDays,
                        origen: conceptFinal,
                        estado: 'Activo'
                    }].slice(-100)
                });

                tx.set(rRef.collection('points_history').doc(), {
                    amount: totalAwarded,
                    type: 'credit',
                    reason: 'referral_bonus',
                    concept: conceptFinal,
                    date: admin.firestore.Timestamp.fromDate(trueNow),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresAt: admin.firestore.Timestamp.fromDate(rExpirationDate),
                    remainingPoints: totalAwarded,
                    balanceAfter: newRPoints
                });

                tx.set(rRef.collection('inbox').doc(), {
                    title: '¡Puntos por Referido! 🎁',
                    body: challengeBonus > 0
                        ? `¡Golazo! Tu amigo ${cData.name || 'alguien'} se sumó y como estás en el Desafío ganaste ${totalAwarded} puntos (Nivel ${tierReached}).`
                        : `Tu amigo ${cData.name || 'alguien'} realizó su primer consumo. ¡Ganaste ${referralBonusAmount} puntos!`,
                    url: '/referrals',
                    type: 'referralBonus',
                    read: false,
                    date: admin.firestore.FieldValue.serverTimestamp()
                });

                tx.set(rRef.collection('transactions').doc(), {
                    uid: rRef.id,
                    clientName: rData.name || 'Referente',
                    points: totalAwarded,
                    type: 'credit',
                    reason: 'referral_bonus',
                    concept: conceptFinal,
                    date: admin.firestore.FieldValue.serverTimestamp()
                });

                result.referrerToNotify = {
                    uid: rRef.id,
                    email: rData.email || rData.correo,
                    name: rData.name || 'Socio',
                    friendName: cData.name || 'Tu amigo',
                    bonusAmount: totalAwarded,
                    expirationDateStr: rExpirationDateStr
                };
                result.referralProcessed = true;
            }

            // Hacer disponibles los datos básicos para las notificaciones fuera de la tx
            result.guestData = {
                name: cData.name || cData.nombre || 'Socio',
                phone: cData.phone || cData.telefono || '',
                email: cData.email || cData.correo,
                dni: cData.dni || '',
                socioNumber: cData.socioNumber || cData.numeroSocio || cData.socio_number || '',
                expirationDateStr: expirationDateStr
            };

            // AUDITORIA: Agregar detalle de los puntos sumados
            if (!result.auditDetails) result.auditDetails = [];
            result.auditDetails.push({
                userId: targetUid,
                userName: result.guestData.name,
                dni: result.guestData.dni,
                phone: result.guestData.phone,
                socioNumber: result.guestData.socioNumber,
                points,
                balanceAfter: result.newBalance,
                action: 'points_credited',
                status: 'success',
                info: `+${points} pts (${(concept || 'Carga manual')})`,
                timestamp: trueNow.toISOString()
            });

            // AUDITORIA: Registro de Inbox
            result.auditDetails.push({
                userId: targetUid,
                userName: result.guestData.name,
                action: 'inbox_message_saved',
                status: 'success',
                info: `Mensaje guardado: +${points} pts`,
                timestamp: trueNow.toISOString()
            });

            // 5.5 GENERACIÓN DE CAJA SORPRESA
            if (generatedMbId) {
                const realNowTime = Date.now();
                const mbExpiresAt = new Date(realNowTime + ((config.mysteryBox.chanceDeadlineMinutes || 60) * 60 * 1000));
                const mbResendExpiresAt = new Date(realNowTime + ((config.mysteryBox.resendDeadlineMinutes || 60) * 60 * 1000));
                
                tx.set(db.collection('mystery_box_chances').doc(generatedMbId), {
                    id: generatedMbId,
                    clientId: targetUid,
                    clientName: result.guestData.name,
                    clientDni: (result.guestData.dni || '').replace(/\D/g, ''),
                    clientPhone: result.guestData.phone,
                    branchId: metadata?.source || 'extension',
                    cashierId: metadata?.source || 'extension',
                    amount: Number(finalAmount),
                    status: 'pending',
                    pointsWon: 0,
                    isManualBox: Boolean(mbOutcome.isManualBox),
                    triggerType: mbOutcome.triggerType || 'auto',
                    ...(mbOutcome.isManualBox ? {
                        manualMinPoints: mbOutcome.manualMinPoints,
                        manualMaxPoints: mbOutcome.manualMaxPoints
                    } : {
                        tierMinAmount: mbOutcome.tierMinAmount ?? 0,
                        tierProbabilityPct: mbOutcome.tierProbabilityPct ?? 100
                    }),
                    expiresAt: admin.firestore.Timestamp.fromDate(mbExpiresAt),
                    resendExpiresAt: admin.firestore.Timestamp.fromDate(mbResendExpiresAt),
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    qrScanned: false
                });
                result.mysteryBoxGenerated = true;
                result.mysteryBoxId = generatedMbId;
                result.mysteryBoxIsManual = Boolean(mbOutcome.isManualBox);
                result.mysteryBoxTriggerType = mbOutcome.triggerType || 'auto';
                result.mysteryBoxManualRange = mbOutcome.isManualBox
                    ? { min: mbOutcome.manualMinPoints, max: mbOutcome.manualMaxPoints }
                    : null;
                result.showMysteryBoxAlert = true;
            }
        });

        if (result.alreadyAwarded) {
            return res.status(200).json(result);
        }

        // 5.5 ACTUALIZAR METADATA DE VENCIMIENTOS (Cache)
        if (result.ok && points > 0) {
            // No bloqueamos la respuesta, pero lo ejecutamos
            updateNextExpirationDate(db, targetUid).catch(err => console.error("Error updating expiration date:", err));
        }

        // 5.6 ACTUALIZAR lastPurchaseDate DE MASCOTAS (Pet Food Alert)
        // Cuando el operador marca "Reposicion de Alimento" - funciona tanto desde el panel como desde la extensión Chrome
        if (isPetFood && Array.isArray(petIds) && petIds.length > 0) {
            try {
                const userSnap = await db.collection('users').doc(targetUid).get();
                if (userSnap.exists) {
                    const userData = userSnap.data();
                    const purchaseTimestamp = date
                        ? admin.firestore.Timestamp.fromDate(new Date(date + 'T12:00:00'))
                        : admin.firestore.FieldValue.serverTimestamp();

                    const updatedPets = (userData.pets || []).map(pet => {
                        if (petIds.includes(pet.id)) {
                            // Calcular próxima fecha de aviso (nextFoodAlertDate)
                            let nextDateStr = null;
                            const freq = Number(pet.frequencyDays || 30);
                            
                            if (pet.enableFoodAlerts !== false) {
                                const lead = Number(config.petFoodAlertLeadDays || 0);
                                
                                const baseDate = date ? new Date(date + 'T12:00:00Z') : trueNow;
                                const exhaustionDate = new Date(baseDate);
                                exhaustionDate.setDate(baseDate.getDate() + freq);
                                
                                const alertDate = new Date(exhaustionDate);
                                alertDate.setDate(exhaustionDate.getDate() - lead);
                                
                                nextDateStr = alertDate.toISOString().split('T')[0];
                            }

                            return { 
                                ...pet, 
                                lastPurchaseDate: purchaseTimestamp,
                                lastFoodAlertDate: null, // Resetear para que el motor avise en el nuevo ciclo
                                nextFoodAlertDate: nextDateStr // Sincronizamos para la barra lateral
                            };
                        }
                        return pet;
                    });

                    if (updatedPets.length > 0) {
                        await db.collection('users').doc(targetUid).update({ pets: updatedPets });
                        console.log(`[assign-points] Pet lastPurchaseDate actualizado para ${petIds.length} mascota(s) del cliente ${targetUid}`);
                    }
                }
            } catch (petErr) {
                // No bloqueamos la respuesta principal
                console.error('[assign-points] Error actualizando pet lastPurchaseDate:', petErr.message);
            }
        }

        // 5.7 ACTUALIZAR lastLitterPurchaseDate DE MASCOTAS (Piedras Gato)
        if (isPetLitter && Array.isArray(petLitterIds) && petLitterIds.length > 0) {
            try {
                const userSnap = await db.collection('users').doc(targetUid).get();
                if (userSnap.exists) {
                    const userData = userSnap.data();
                    const purchaseTimestamp = date 
                        ? admin.firestore.Timestamp.fromDate(new Date(date + 'T12:00:00Z')) 
                        : admin.firestore.FieldValue.serverTimestamp();
                    
                    
                    if (Array.isArray(userData.pets)) {
                        const updatedPets = userData.pets.map(pet => {
                            if (petLitterIds.includes(pet.id)) {
                                let nextDateStr = null;
                                const cycle = Number(pet.litterFrequencyDays || 15);
                                
                                if (pet.enableLitterAlerts !== false) {
                                    const nextDate = new Date(trueNow);
                                    nextDate.setDate(nextDate.getDate() + cycle);
                                    nextDateStr = nextDate.toISOString().split('T')[0];
                                }

                                return { 
                                    ...pet, 
                                    lastLitterPurchaseDate: purchaseTimestamp,
                                    lastLitterWhatsAppDate: null, 
                                    lastLitterAlertDate: null,
                                    nextLitterAlertDate: nextDateStr
                                };
                            }
                            return pet;
                        });

                        if (updatedPets.length > 0) {
                            await db.collection('users').doc(targetUid).update({ pets: updatedPets });
                            console.log(`[assign-points] Pet lastLitterPurchaseDate actualizado para ${petLitterIds.length} mascota(s) del cliente ${targetUid}`);
                        }
                    }
                }
            } catch (petErr) {
                console.error('[assign-points] Error actualizando pet lastLitterPurchaseDate:', petErr.message);
            }
        }

        // 6. NOTIFICACIONES Y MENSAJERÍA (Fuera de la transacción para evitar re-intentos innecesarios)
        try {
            const messagingCfg = config.messaging || {};
            const SECRET = (process.env.API_SECRET_KEY || process.env.MI_API_SECRET || "").trim();
            const internalAuth = { 'x-api-key': SECRET, 'x-api-secret': SECRET };

            const currentHost = req.headers.host;
            const baseUrl = currentHost ? `https://${currentHost}` : (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000');

            // Executor verificado desde token/API Key
            const executor = verifiedExecutor || 'admin';

            // WhatsApp Logic (Generation for Panel/Extension)
            const event = 'pointsAdded';
            const templates = messagingCfg.templates || {};

            // Permitimos el envío manual si applyWhatsApp es true, incluso si el canal está desactivado globalmente
            if (applyWhatsApp && (points > 0 || result.mysteryBoxGenerated)) {
                // Si está configurado usamos el template, si no, un mensaje por defecto
                const fullName = result.guestData.name || result.guestData.nombre || 'Cliente';
                const firstName = fullName.split(' ')[0];
                let waMsg = points > 0
                    ? (templates[event] || "¡Sumaste {puntos} puntos! Tu saldo actual es {saldo}.")
                    : `¡Hola ${firstName}! Tu compra quedó registrada en ${config.siteName || 'Club Fidelidad'}.`;

                waMsg = waMsg.replace(/{nombre}/g, firstName)
                    .replace(/{nombre_completo}/g, fullName)
                    .replace(/{puntos}/g, points.toString())
                    .replace(/{saldo}/g, (result.newBalance || 0).toString())
                    .replace(/{siteName}/g, config.siteName || 'Club Fidelidad');

                if (result.mysteryBoxGenerated) {
                    waMsg += "\n\n🎁 ¡Has ganado una Caja Sorpresa! Ingresá a la app para jugar.";
                }

                const phone = (result.guestData.phone || '').replace(/\D/g, '');

                if (phone.length >= 8) {
                    result.whatsappLink = `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(waMsg.trim())}`;

                    // Audit Log (Manual) - ACUMULAR
                    result.auditDetails.push({
                        userId: targetUid,
                        userName: result.guestData.name,
                        dni: result.guestData.dni || '',
                        socioNumber: result.guestData.socioNumber || '',
                        points,
                        action: 'whatsapp_link_generated',
                        status: 'link_ready',
                        timestamp: now.toISOString()
                    });
                }
            } else if (points > 0) {
                // Log Skip: Not checked in UI
                result.auditDetails.push({
                    userId: targetUid,
                    userName: result.guestData.name,
                    dni: result.guestData.dni || '',
                    socioNumber: result.guestData.socioNumber || '',
                    action: 'whatsapp_skipped',
                    status: 'skipped',
                    info: 'Checkbox sin marcar'
                });
            }

            const notifications = [];

            // --- 6.1 NOTIFICACIÓN AL CLIENTE (INVITADO) ---
            if ((points > 0 || result.mysteryBoxGenerated) && !skipNotifications) {
                const fullName = result.guestData.name || result.guestData.nombre || 'Cliente';
                const firstName = fullName.split(' ')[0];
                let unifiedMsg = points > 0
                    ? (templates[event] || "¡Sumaste {puntos} puntos! Tu saldo actual es {saldo}.")
                    : `¡Hola ${firstName}! Tenés una sorpresa esperando en ${config.siteName || 'Club Fidelidad'}.`;

                unifiedMsg = unifiedMsg.replace(/{nombre}/g, firstName)
                    .replace(/{nombre_completo}/g, fullName)
                    .replace(/{puntos}/g, points.toString())
                    .replace(/{saldo}/g, (result.newBalance || 0).toString())
                    .replace(/{fecha_limite}/g, result.guestData.expirationDateStr || '')
                    .replace(/{vencimiento}/g, result.guestData.expirationDateStr || '')
                    .replace(/{siteName}/g, config.siteName || 'Club Fidelidad');

                if (result.mysteryBoxGenerated) {
                    unifiedMsg += "\n\n🎁 ¡Has ganado una Caja Sorpresa! Ingresá a la app para jugar.";
                }

                const eventConfig = messagingCfg.eventConfigs?.[event];
                const channels = eventConfig?.channels || ['push', 'email'];

                const isPushConfigured = messagingCfg.pushEnabled !== false && channels.includes('push');
                const isEmailConfigured = messagingCfg.emailEnabled !== false && channels.includes('email');
                const mbPlayUrl = result.mysteryBoxGenerated && result.mysteryBoxId ? `/play/${result.mysteryBoxId}` : '/';

                if (isPushConfigured) {
                    notifications.push(
                        fetch(`${baseUrl}/api/notifications?action=send`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...internalAuth },
                            body: JSON.stringify({
                                clienteId: targetUid, 
                                title: result.mysteryBoxGenerated
                                    ? (points > 0 ? '¡Puntos y Caja Sorpresa! 🎁✨' : '¡Te salió una Caja Sorpresa! 🎁✨')
                                    : '¡Puntos Sumados! 🌟', 
                                body: unifiedMsg,
                                icon: config.logoUrl || '/pwa-192x192.png',
                                click_action: mbPlayUrl,
                                points, executor,
                                extraData: {
                                    skipInbox: true,
                                    source: 'extension_or_panel',
                                    url: mbPlayUrl,
                                    ...(result.mysteryBoxId ? { mysteryBoxId: result.mysteryBoxId } : {})
                                }
                            })
                        }).then(() => {
                            result.auditDetails.push({ userId: targetUid, userName: result.guestData.name, action: 'push_sent', status: 'success' });
                        }).catch(err => {
                            console.error("Push error (guest):", err);
                            result.auditDetails.push({ userId: targetUid, userName: result.guestData.name, action: 'push_error', status: 'failed', info: err.message });
                        })
                    );
                } else {
                    // Log Push Skip - ACUMULAR
                    result.auditDetails.push({
                        userId: targetUid,
                        userName: result.guestData.name,
                        dni: result.guestData.dni || '',
                        socioNumber: result.guestData.socioNumber || '',
                        action: 'push_skipped',
                        status: 'skipped',
                        info: 'Configuración desactivada'
                    });
                }

                if (isEmailConfigured && result.guestData.email) {
                    notifications.push(
                        fetch(`${baseUrl}/api/notifications?action=email`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...internalAuth },
                            body: JSON.stringify({
                                to: result.guestData.email,
                                templateId: 'manual_override',
                                points, executor,
                                templateData: {
                                    subject: result.mysteryBoxGenerated ? '¡Sumaste puntos y ganaste una Caja Sorpresa! 🎁' : '¡Has sumado puntos! 💰',
                                    htmlContent: unifiedMsg
                                }
                            })
                        }).then(async (emailRes) => {
                            if (!emailRes.ok) {
                                const errText = await emailRes.text();
                                throw new Error(`Status ${emailRes.status}: ${errText}`);
                            }
                            result.auditDetails.push({
                                userId: targetUid,
                                userName: result.guestData.name,
                                action: 'email_sent',
                                status: 'success',
                                info: `Enviado a: ${result.guestData.email}`
                            });
                        }).catch(err => {
                            console.error("Email error (guest):", err);
                            result.auditDetails.push({
                                userId: targetUid,
                                userName: result.guestData.name,
                                action: 'email_error',
                                status: 'failed',
                                info: `${result.guestData.email} - ${err.message}`
                            });
                        })
                    );
                } else if (result.guestData.email) {
                    // Log Email Skip - ACUMULAR
                    result.auditDetails.push({
                        userId: targetUid,
                        userName: result.guestData.name,
                        dni: result.guestData.dni || '',
                        socioNumber: result.guestData.socioNumber || '',
                        action: 'email_skipped',
                        status: 'skipped',
                        info: 'Configuración desactivada'
                    });
                }
            }

            // --- 6.2 NOTIFICACIÓN AL REFERENTE (SI APLICA) ---
            if (result.referrerToNotify) {
                const rInfo = result.referrerToNotify;
                const event = 'referralReward';
                const templates = messagingCfg.templates || {};
                const eventConfig = messagingCfg.eventConfigs?.[event];
                const channels = eventConfig?.channels || ['push', 'email']; // Default if not set

                let rMsg = templates[event] || "¡Hola {nombre}! 🎉 Ganaste {puntos} puntos porque tu amigo {amigo} comenzó a usar el club.";
                const rFirstName = (rInfo.name || 'Socio').split(' ')[0];

                rMsg = rMsg.replace(/{nombre}/g, rFirstName)
                    .replace(/{amigo}/g, rInfo.friendName)
                    .replace(/{puntos}/g, rInfo.bonusAmount.toString())
                    .replace(/{fecha_limite}/g, rInfo.expirationDateStr || '')
                    .replace(/{vencimiento}/g, rInfo.expirationDateStr || '')
                    .replace(/{siteName}/g, config.siteName || 'Club Fidelidad');

                const isPushEnabled = messagingCfg.pushEnabled !== false && channels.includes('push');
                const isEmailEnabled = messagingCfg.emailEnabled !== false && channels.includes('email');

                if (isPushEnabled) {
                    notifications.push(
                        fetch(`${baseUrl}/api/notifications?action=send`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...internalAuth },
                            body: JSON.stringify({
                                clienteId: rInfo.uid, title: '¡Bono de Referido! 🎁', body: rMsg,
                                icon: config.logoUrl || '/pwa-192x192.png',
                                points: rInfo.bonusAmount, executor,
                                extraData: { skipInbox: true }
                            })
                        }).then(() => {
                            result.auditDetails.push({ userId: rInfo.uid, userName: rInfo.name, action: 'push_sent_referrer', status: 'success' });
                        }).catch(err => {
                            result.auditDetails.push({ userId: rInfo.uid, userName: rInfo.name, action: 'push_error_referrer', status: 'failed', info: err.message });
                        })
                    );
                }

                if (isEmailEnabled && rInfo.email) {
                    notifications.push(
                        fetch(`${baseUrl}/api/notifications?action=email`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...internalAuth },
                            body: JSON.stringify({
                                to: rInfo.email,
                                points: rInfo.bonusAmount, executor,
                                templateId: 'manual_override',
                                templateData: { subject: '¡Ganaste un premio de referido! 🎁', htmlContent: rMsg }
                            })
                        }).then(() => {
                            result.auditDetails.push({
                                userId: rInfo.uid,
                                userName: rInfo.name,
                                action: 'email_sent_referrer',
                                status: 'success',
                                info: `Enviado a: ${rInfo.email}`
                            });
                        }).catch(err => {
                            result.auditDetails.push({
                                userId: rInfo.uid,
                                userName: rInfo.name,
                                action: 'email_error_referrer',
                                status: 'failed',
                                info: `${rInfo.email} - ${err.message}`
                            });
                        })
                    );
                }
            }

            if (notifications.length > 0) {
                try {
                    console.log(`[assign-points] Triggering ${notifications.length} notifications.`);
                    await Promise.allSettled(notifications);
                } catch (notifyPError) {
                    console.error("Error in parallel notifications:", notifyPError);
                }
            }

            // --- FINAL AUDIT LOG (UNIFIED) ---
            if (result.auditDetails && result.auditDetails.length > 0) {
                try {
                    const auditDoc = await db.collection('audit_logs').add({
                        timestamp: admin.firestore.FieldValue.serverTimestamp(),
                        type: 'points_assignment',
                        status: 'success',
                        summary: `Asignación de puntos: ${result.guestData.name} (Socio #${result.guestData.socioNumber || 'N/A'}, DNI ${result.guestData.dni || 'N/A'}) - ${result.pointsAdded || 0} pts`,
                        details: result.auditDetails,
                        executor,
                        role: executorRole
                    });

                    // --- SINCRO AUTO: Si se generó el WhatsApp, marcar como 'sent' en el log diario ---
                    if (applyWhatsApp && result.whatsappLink) {
                        const todaySyncRef = db.collection('audit_logs').doc(`daily_alerts_${todayStr}`);
                        const alertId = `points-${result.guestData.socioNumber || result.guestData.phone || targetUid}-${auditDoc.id}`;
                        
                        await db.runTransaction(async (t) => {
                            const syncDoc = await t.get(todaySyncRef);
                            let actions = {};
                            if (syncDoc.exists) actions = syncDoc.data().actions || {};
                            actions[alertId] = 'sent';
                            t.set(todaySyncRef, { actions, lastUpdate: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
                        });
                    }

                } catch (auditErr) {
                    console.error("Final audit log error:", auditErr);
                }
            }
        } catch (notifyOuterErr) {
            console.error("Error in post-transaction processing:", notifyOuterErr);
        }

        return res.status(200).json(result);

    } catch (error) {
        if (error.message === "ALREADY_AWARDED") {
            return res.status(200).json({ ok: true, message: "Already awarded", pointsAdded: 0 });
        }
        console.error("assign-points error:", error);
        return res.status(500).json({ ok: false, error: error.message });
    }
}

/**
 * Revierte puntos acreditados por anulación de comprobante (POS wise-nobel).
 * Reglas:
 *  - Autenticado estrictamente con x-api-key.
 *  - Idempotente por ventaId / historyId / idempotencyKey.
 *  - Piso estricto en 0 (nunca saldo negativo).
 *  - Sincroniza remainingPoints en points_history (FIFO/vencimientos),
 *    accumulated_balance, historialPuntos, transactions, inbox y Caja Sorpresa pending.
 */
export async function reversePointsHandler(req, res, deps = {}) {
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method Not Allowed" });

    try {
        const apiKey = extractApiKeyHeader(req);
        const expectedKey = deps.apiSecretKey !== undefined ? deps.apiSecretKey : process.env.API_SECRET_KEY;
        if (!isValidApiSecret(apiKey, expectedKey)) {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }

        const {
            uid,
            ventaId,
            historyId,
            idempotencyKey,
            points,
            amount,
            concept,
            mysteryBoxId,
            simulatedDate
        } = req.body || {};

        if (!uid) return res.status(400).json({ ok: false, error: "Missing Target UID" });
        const rawOpKey = String(idempotencyKey || ventaId || historyId || '').trim();
        if (!rawOpKey) return res.status(400).json({ ok: false, error: "Missing ventaId or historyId" });

        const db = deps.db || getDb();
        const getEffDateFn = deps.getEffectiveDate || getEffectiveDate;
        const updateExpFn = deps.updateNextExpirationDate || updateNextExpirationDate;

        const now = await getEffDateFn(db, simulatedDate);
        const safeOpKey = rawOpKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
        const safeVentaKey = ventaId ? String(ventaId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) : '';
        const clientRef = db.collection("users").doc(uid);
        const revRef = clientRef.collection("points_history").doc(`rev_${safeOpKey}`);

        let txResult = null;
        let clientInfo = null;

        await db.runTransaction(async (tx) => {
            const clientSnap = await tx.get(clientRef);
            if (!clientSnap.exists) {
                const err = new Error("Client not found");
                err.statusCode = 404;
                throw err;
            }
            const cData = clientSnap.data() || {};
            clientInfo = {
                name: cData.name || cData.nombre || 'Socio',
                dni: cData.dni || '',
                socioNumber: cData.socioNumber || cData.numeroSocio || cData.socio_number || ''
            };

            const revSnap = await tx.get(revRef);
            if (revSnap.exists) {
                const rData = revSnap.data() || {};
                txResult = {
                    ok: true,
                    alreadyReversed: true,
                    pointsReversed: Number(rData.pointsReversed || 0),
                    targetPoints: Number(rData.targetPoints || 0),
                    newBalance: Math.max(0, Number(cData.points ?? cData.puntos ?? 0) || 0),
                    newAccumulatedBalance: Math.max(0, Number(cData.accumulated_balance ?? 0) || 0),
                    mysteryBoxCancelled: Boolean(rData.mysteryBoxCancelled),
                    reversalId: revRef.id
                };
                return;
            }

            const creditsSnap = await tx.get(
                clientRef.collection("points_history").where("type", "==", "credit")
            );
            const creditDocs = creditsSnap.docs || [];

            let origDoc = null;
            if (historyId) {
                origDoc = creditDocs.find((d) => d.id === historyId) || null;
            }
            if (!origDoc) {
                const candidateIds = new Set([
                    `ext_${safeOpKey}`,
                    ...(safeVentaKey ? [`ext_wise-nobel_${safeVentaKey}`, `ext_${safeVentaKey}`] : [])
                ]);
                origDoc = creditDocs.find((d) => candidateIds.has(d.id)) || null;
            }
            if (!origDoc && ventaId) {
                origDoc = creditDocs.find((d) => d.data()?.ventaId === ventaId) || null;
            }

            const origData = origDoc ? (origDoc.data() || {}) : null;
            const mbIdCandidate = origData?.mysteryBoxId || mysteryBoxId || null;
            let mbSnap = null;
            if (mbIdCandidate) {
                mbSnap = await tx.get(db.collection("mystery_box_chances").doc(String(mbIdCandidate)));
            }

            const currentPoints = Math.max(0, Number(cData.points ?? cData.puntos ?? 0) || 0);
            const targetPoints = origData
                ? Math.max(0, Number(origData.amount) || 0)
                : Math.max(0, Math.round(Number(points) || 0));
            const actualDeducted = Math.min(currentPoints, targetPoints);
            const newBalance = Math.max(0, currentPoints - actualDeducted);

            // Sincronizar lotes en points_history para FIFO y vencimientos
            let remainingToDeductFromLots = actualDeducted;
            if (origDoc) {
                const oRem = Math.max(
                    0,
                    Number(origData.remainingPoints !== undefined ? origData.remainingPoints : (origData.amount || 0)) || 0
                );
                const deductOrig = Math.min(oRem, remainingToDeductFromLots);
                const nextOrigRem = Math.max(0, oRem - deductOrig);
                tx.update(origDoc.ref, {
                    remainingPoints: nextOrigRem,
                    status: nextOrigRem === 0 ? 'reversed' : (origData.status || 'partial_reversed'),
                    reversedAt: admin.firestore.FieldValue.serverTimestamp(),
                    reversedAmount: actualDeducted
                });
                remainingToDeductFromLots -= deductOrig;
            }

            if (remainingToDeductFromLots > 0) {
                const activeOthers = creditDocs
                    .filter((d) => {
                        if (origDoc && d.id === origDoc.id) return false;
                        const dData = d.data() || {};
                        if (dData.status === 'expired' || dData.status === 'reversed') return false;
                        const rem = Number(dData.remainingPoints !== undefined ? dData.remainingPoints : (dData.amount || 0)) || 0;
                        return rem > 0;
                    })
                    .sort((a, b) => {
                        const da = a.data()?.date?.toDate ? a.data().date.toDate().getTime() : new Date(a.data()?.date || 0).getTime();
                        const dbTime = b.data()?.date?.toDate ? b.data().date.toDate().getTime() : new Date(b.data()?.date || 0).getTime();
                        return dbTime - da;
                    });

                for (const lotDoc of activeOthers) {
                    if (remainingToDeductFromLots <= 0) break;
                    const lData = lotDoc.data() || {};
                    const lRem = Math.max(0, Number(lData.remainingPoints !== undefined ? lData.remainingPoints : (lData.amount || 0)) || 0);
                    const deduct = Math.min(lRem, remainingToDeductFromLots);
                    const nextRem = Math.max(0, lRem - deduct);
                    tx.update(lotDoc.ref, {
                        remainingPoints: nextRem,
                        lastReversalDate: admin.firestore.FieldValue.serverTimestamp()
                    });
                    remainingToDeductFromLots -= deduct;
                }
            }

            // Ajustar accumulated_balance con piso en 0
            const currentAcc = Math.max(0, Number(cData.accumulated_balance ?? 0) || 0);
            let accReversal = 0;
            if (origData && typeof origData.accumulatedDelta === 'number' && origData.accumulatedDelta > 0) {
                accReversal = origData.accumulatedDelta;
            } else if (origData && Number(origData.amount || 0) === 0 && Number(origData.moneySpent || 0) > 0) {
                accReversal = Number(origData.moneySpent);
            }
            const newAcc = Math.max(0, currentAcc - accReversal);

            const finalConcept = concept || (ventaId ? `Anulación comprobante #${ventaId}` : 'Anulación de comprobante');
            const reversedMoneySpent = origData
                ? Math.max(0, Number(origData.moneySpent || 0) || 0)
                : Math.max(0, Number(amount || 0) || 0);

            const legacyHist = Array.isArray(cData.historialPuntos) ? cData.historialPuntos : [];
            const nextLegacyHist = [...legacyHist, {
                fechaObtencion: admin.firestore.Timestamp.fromDate(now),
                puntosObtenidos: -actualDeducted,
                puntosDisponibles: 0,
                diasCaducidad: 0,
                origen: finalConcept,
                estado: 'Anulado'
            }].slice(-100);

            tx.update(clientRef, {
                points: newBalance,
                puntos: newBalance,
                accumulated_balance: newAcc,
                accumulated_balance_updated_at: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                historialPuntos: nextLegacyHist
            });

            let mbCancelled = false;
            if (mbSnap && mbSnap.exists && mbSnap.data()?.status === 'pending') {
                tx.update(mbSnap.ref, {
                    status: 'cancelled',
                    cancelledReason: 'void_reversal',
                    cancelledAt: admin.firestore.FieldValue.serverTimestamp()
                });
                mbCancelled = true;
            }

            tx.set(revRef, {
                amount: -actualDeducted,
                targetPoints,
                pointsReversed: actualDeducted,
                moneySpent: -reversedMoneySpent,
                type: 'debit',
                reason: 'void_reversal',
                concept: finalConcept,
                ventaId: ventaId || null,
                originalHistoryId: origDoc?.id || historyId || null,
                mysteryBoxCancelled: mbCancelled,
                balanceAfter: newBalance,
                date: admin.firestore.Timestamp.fromDate(now),
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            });

            tx.set(db.collection('transactions').doc(), {
                uid,
                clientName: clientInfo.name,
                socioNumber: clientInfo.socioNumber || 'N/A',
                points: -actualDeducted,
                amount: -reversedMoneySpent,
                type: 'adjustment',
                reason: 'void_reversal',
                concept: finalConcept,
                ventaId: ventaId || null,
                date: admin.firestore.Timestamp.fromDate(now),
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            });

            if (actualDeducted > 0 || mbCancelled) {
                let inboxBody = `Se ajustaron -${actualDeducted} puntos por ${finalConcept}. Saldo actual: ${newBalance} pts.`;
                if (mbCancelled) {
                    inboxBody += "\n\nLa Caja Sorpresa asociada a ese comprobante fue cancelada.";
                }
                tx.set(clientRef.collection('inbox').doc(), {
                    title: 'Ajuste por Anulación ↩️',
                    body: inboxBody,
                    url: '/',
                    type: 'pointsReversed',
                    read: false,
                    date: admin.firestore.FieldValue.serverTimestamp()
                });
            }

            txResult = {
                ok: true,
                alreadyReversed: false,
                pointsReversed: actualDeducted,
                targetPoints,
                newBalance,
                newAccumulatedBalance: newAcc,
                mysteryBoxCancelled: mbCancelled,
                reversalId: revRef.id
            };
        });

        if (txResult && !txResult.alreadyReversed) {
            await updateExpFn(db, uid).catch((e) => console.error("Error updating expiration cache after reversal:", e));
            try {
                await db.collection('audit_logs').add({
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    type: 'points_reversal',
                    status: 'success',
                    summary: `Reversa por anulación: ${clientInfo?.name || uid} (Socio #${clientInfo?.socioNumber || 'N/A'}) - ${txResult.pointsReversed} pts descontados (Saldo: ${txResult.newBalance})`,
                    details: [{
                        userId: uid,
                        userName: clientInfo?.name || 'Socio',
                        ventaId: ventaId || null,
                        pointsReversed: txResult.pointsReversed,
                        targetPoints: txResult.targetPoints,
                        balanceAfter: txResult.newBalance,
                        mysteryBoxCancelled: txResult.mysteryBoxCancelled
                    }],
                    executor: 'api-pos'
                });
            } catch (auditErr) {
                console.error("Audit log error (reverse):", auditErr);
            }
        }

        return res.status(200).json(txResult);
    } catch (error) {
        const status = error.statusCode || 500;
        console.error("reverse-points error:", error);
        return res.status(status).json({ ok: false, error: error.message });
    }
}

/**
 * Sincroniza el simulador global de Fidelidad (`config/general`) desde el POS en Desarrollo.
 * Calcula `simulatedOffsetDays` en función de la fecha operativa del POS (en huso de Argentina).
 */
export async function syncSimulatorHandler(req, res, deps = {}) {
    if (req.method !== "POST") {
        return res.status(405).json({ ok: false, error: "Method Not Allowed" });
    }
    try {
        const apiKey = extractApiKeyHeader(req);
        const expectedKey = deps.apiSecretKey !== undefined ? deps.apiSecretKey : process.env.API_SECRET_KEY;
        if (!isValidApiSecret(apiKey, expectedKey)) {
            return res.status(401).json({ ok: false, error: "Unauthorized" });
        }

        const { simulatedDate = null, reset = false } = req.body || {};
        const db = deps.db || getDb();
        const nowRef = deps.baseDate instanceof Date ? deps.baseDate : new Date();
        const computeFn = deps.computeOffsetDaysFromDate || computeOffsetDaysFromDate;

        let offsetDays = 0;
        let cleanSimDate = null;

        if (!reset && simulatedDate) {
            const parsedOffset = computeFn(simulatedDate, nowRef);
            if (parsedOffset === null) {
                return res.status(400).json({ ok: false, error: "Formato de fecha simulada inválido (esperado YYYY-MM-DD)" });
            }
            offsetDays = parsedOffset;
            cleanSimDate = offsetDays !== 0 ? String(simulatedDate).trim().slice(0, 10) : null;
        }

        const enabled = offsetDays !== 0;
        const tsVal = deps.serverTimestampVal !== undefined
            ? deps.serverTimestampVal
            : admin.firestore.FieldValue.serverTimestamp();

        const updatePayload = {
            enableDateSimulator: enabled,
            simulatedOffsetDays: offsetDays,
            simulatedDatePos: cleanSimDate,
            simulatedSyncedAt: tsVal
        };

        await db.collection("config").doc("general").set(updatePayload, { merge: true });

        return res.status(200).json({
            ok: true,
            enabled,
            simulatedDate: cleanSimDate,
            offsetDays
        });
    } catch (error) {
        console.error("sync-simulator error:", error);
        return res.status(500).json({ ok: false, error: error.message });
    }
}
