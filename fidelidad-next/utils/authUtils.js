import crypto from "crypto";

const DEFAULT_MASTER_EMAILS = new Set(["pablo_attala@yahoo.com.ar"]);

/**
 * Constant-time string comparison. Rejects empty strings safely.
 */
export function timingSafeEqualStr(a, b) {
    const strA = typeof a === "string" ? a.trim() : "";
    const strB = typeof b === "string" ? b.trim() : "";
    if (!strA || !strB) return false;
    const bufA = Buffer.from(strA, "utf8");
    const bufB = Buffer.from(strB, "utf8");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates exact match between a provided API key/bearer secret and the expected server secret.
 */
export function isValidApiSecret(received, expected) {
    const cleanExp = typeof expected === "string" ? expected.trim() : "";
    if (!cleanExp) return false;
    let cleanRec = typeof received === "string" ? received.trim() : "";
    if (cleanRec.toLowerCase().startsWith("bearer ")) {
        cleanRec = cleanRec.slice(7).trim();
    }
    return timingSafeEqualStr(cleanRec, cleanExp);
}

/**
 * Extracts API secret sent via headers (or Bearer secret). Does not trust body.apiKey on admin routes.
 */
export function extractApiKeyHeader(req) {
    const headers = req?.headers || {};
    return String(
        headers["x-api-key"] ||
        headers["X-API-Key"] ||
        headers["x-api-secret"] ||
        ""
    ).trim();
}

export function extractBearerToken(req) {
    const authHeader = req?.headers?.authorization || req?.headers?.Authorization || "";
    const str = String(authHeader).trim();
    if (str.toLowerCase().startsWith("bearer ")) {
        return str.slice(7).trim();
    }
    return "";
}

/**
 * Verifies an Upstash QStash JWT signature (`Upstash-Signature`) using HMAC-SHA256.
 * Accepts an array of candidate signing keys (`QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`).
 */
export function verifyQStashJwt(token, signingKeys = [], nowSeconds = Math.floor(Date.now() / 1000)) {
    const raw = typeof token === "string" ? token.trim() : "";
    const keys = (Array.isArray(signingKeys) ? signingKeys : [signingKeys])
        .map((k) => (typeof k === "string" ? k.trim() : ""))
        .filter(Boolean);

    if (!raw || keys.length === 0) {
        return { ok: false, reason: "missing_token_or_keys" };
    }

    const parts = raw.split(".");
    if (parts.length !== 3) {
        return { ok: false, reason: "malformed_jwt" };
    }

    const [headerB64, payloadB64, sigB64] = parts;
    let header;
    let payload;
    try {
        header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
        payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
        return { ok: false, reason: "invalid_jwt_json" };
    }

    if (!header || header.alg !== "HS256") {
        return { ok: false, reason: "unsupported_alg" };
    }

    const normalizedSig = sigB64.replace(/=+$/, "");
    const signingInput = `${headerB64}.${payloadB64}`;

    const signatureValid = keys.some((key) => {
        const expected = crypto
            .createHmac("sha256", key)
            .update(signingInput)
            .digest("base64url")
            .replace(/=+$/, "");
        return timingSafeEqualStr(normalizedSig, expected);
    });

    if (!signatureValid) {
        return { ok: false, reason: "invalid_signature" };
    }

    if (payload?.iss && payload.iss !== "Upstash") {
        return { ok: false, reason: "invalid_issuer" };
    }
    if (typeof payload?.exp === "number" && nowSeconds > payload.exp + 30) {
        return { ok: false, reason: "token_expired" };
    }
    if (typeof payload?.nbf === "number" && nowSeconds < payload.nbf - 30) {
        return { ok: false, reason: "token_not_active" };
    }

    return { ok: true, payload };
}

/**
 * Verifies a Firebase ID Token and checks whether the caller holds Admin or Editor privileges
 * in `admins/{uid}` (or master admin email / admin user record).
 */
export async function resolveAuthenticatedCaller(db, adminAuth, req, options = {}) {
    const { allowedRoles = ["admin", "editor"] } = options;
    const bearer = extractBearerToken(req);
    if (!bearer || !adminAuth) {
        return { ok: false, uid: null, email: "", role: null, isAdminOrEditor: false };
    }

    try {
        const decoded = await adminAuth.verifyIdToken(bearer);
        const uid = decoded?.uid || "";
        const email = String(decoded?.email || "").toLowerCase().trim();
        let role = null;

        if (email && DEFAULT_MASTER_EMAILS.has(email)) {
            role = "admin";
        } else if (db && uid) {
            const adminSnap = await db.collection("admins").doc(uid).get();
            if (adminSnap.exists) {
                role = String(adminSnap.data()?.role || "admin").toLowerCase().trim();
            } else {
                const userSnap = await db.collection("users").doc(uid).get();
                if (userSnap.exists && String(userSnap.data()?.role || "").toLowerCase() === "admin") {
                    role = "admin";
                }
            }
        }

        const isPrivileged = Boolean(role && allowedRoles.includes(role));
        return {
            ok: true,
            uid,
            email,
            role,
            isAdminOrEditor: isPrivileged,
            isAdmin: role === "admin"
        };
    } catch {
        return { ok: false, uid: null, email: "", role: null, isAdminOrEditor: false, isAdmin: false };
    }
}

/**
 * Applies restrictive CORS headers using `CORS_ALLOWED_ORIGINS` plus exact same-origin host match.
 */
export function applyStrictCors(req, res, methods = "GET, POST, OPTIONS") {
    const raw = (process.env.CORS_ALLOWED_ORIGINS || "").trim();
    const allowed = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const origin = String(req?.headers?.origin || "").trim();
    const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").trim();

    const isSameHost = origin && host && (origin === `https://${host}` || origin === `http://${host}`);
    if (origin && (allowed.includes(origin) || isSameHost)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-api-key, x-api-secret, Authorization, x-executor-role, x-executor-email");
    res.setHeader("Access-Control-Allow-Methods", methods);
}
