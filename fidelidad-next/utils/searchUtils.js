/**
 * Shared normalization and tokenization helpers for fast, low-read Firestore client search.
 * Rules enforced:
 * - Socio number: prefixed with `*` (or legacy `#`) + >= 1 digit (e.g., `*1113`).
 * - DNI: pure digits, minimum 4 digits (e.g., `2404`).
 * - Name/surname: text with letters, minimum 3 characters (e.g., `per`, `pab`).
 */

export function normalizeSearchText(str) {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

export function cleanDigits(str) {
    return String(str || "").replace(/\D/g, "");
}

/**
 * Generates normalized lowercase search fields persisted on user documents (`searchNameLower`, `searchTokens`).
 * Token prefixes (length >= 3 for each word) enable single-query surname/name lookup via `array-contains`
 * without scanning the `users` collection.
 */
export function buildUserSearchFields(input = {}) {
    const rawName = input.name || input.nombre || "";
    const searchNameLower = normalizeSearchText(rawName);
    const words = searchNameLower.split(/\s+/).filter(Boolean);

    const tokenSet = new Set();
    if (searchNameLower.length >= 2) {
        tokenSet.add(searchNameLower.slice(0, 40));
    }

    for (const word of words) {
        const cleanWord = word.replace(/[^a-z0-9]/g, "");
        if (!cleanWord) continue;
        if (cleanWord.length === 2) {
            tokenSet.add(cleanWord);
            continue;
        }
        const maxLen = Math.min(cleanWord.length, 20);
        for (let len = 3; len <= maxLen; len++) {
            tokenSet.add(cleanWord.slice(0, len));
            if (tokenSet.size >= 60) break;
        }
        if (tokenSet.size >= 60) break;
    }

    const dniRaw = cleanDigits(input.dni || "");
    const rawSocio = input.socioNumber ?? input.numeroSocio ?? input.socio_number ?? null;
    const socioNum = rawSocio !== null && rawSocio !== undefined && String(rawSocio).trim() !== ""
        ? Number(String(rawSocio).replace(/\D/g, ""))
        : null;

    return {
        searchNameLower,
        searchTokens: Array.from(tokenSet),
        ...(dniRaw ? { dniSearch: dniRaw } : {}),
        ...(socioNum !== null && Number.isFinite(socioNum) && socioNum > 0 ? { socioNumberSearch: socioNum } : {})
    };
}

/**
 * Parses a raw search string into a single unambiguous mode.
 */
export function parseSearchQueryMode(rawQuery) {
    const qTrim = String(rawQuery || "").trim();
    if (!qTrim) {
        return { mode: "empty", valid: false, reason: "empty" };
    }

    // Mode 1: Socio number with '*' (primary keypad symbol) or '#' (UI badge symbol)
    const socioMatch = qTrim.match(/^[*#]\s*(\d+)$/);
    if (socioMatch) {
        const numStr = socioMatch[1];
        const numVal = Number(numStr);
        return {
            mode: "socio",
            valid: Number.isFinite(numVal) && numStr.length >= 1,
            numStr,
            numVal
        };
    }

    if (qTrim.startsWith("*") || qTrim.startsWith("#")) {
        return { mode: "socio_invalid", valid: false, reason: "Ingresa el numero de socio despues de *" };
    }

    // Mode 2: Pure digits -> DNI only (minimum 4 digits)
    if (/^\d+$/.test(qTrim)) {
        return {
            mode: "dni",
            valid: qTrim.length >= 4,
            digits: qTrim,
            numVal: Number(qTrim),
            reason: qTrim.length < 4 ? "Para DNI ingresa al menos 4 digitos (o *numero para Socio)" : null
        };
    }

    // Check formatted DNI like "24.042.608" (no letters, has digits & separators only)
    if (!/[a-zA-Z\u00C0-\u024F]/.test(qTrim) && /\d/.test(qTrim)) {
        const digits = cleanDigits(qTrim);
        if (digits.length > 0) {
            return {
                mode: "dni",
                valid: digits.length >= 4,
                digits,
                numVal: Number(digits),
                reason: digits.length < 4 ? "Para DNI ingresa al menos 4 digitos (o *numero para Socio)" : null
            };
        }
    }

    // Mode 3: Text -> Name/surname only (minimum 3 characters)
    const norm = normalizeSearchText(qTrim);
    return {
        mode: "name",
        valid: norm.length >= 3,
        text: qTrim,
        norm,
        tokens: norm.split(/\s+/).filter(Boolean),
        reason: norm.length < 3 ? "Para nombre ingresa al menos 3 letras" : null
    };
}
