// Utilidad compartida para normalizar la lista de SKUs POS asociados a un premio

/**
 * Extrae y normaliza una lista única de SKUs/códigos POS desde `posSkus` (array)
 * y/o `posSku` (string simple o separado por comas/punto y coma).
 * @param {{ posSkus?: unknown, posSku?: unknown } | null | undefined} data
 * @returns {string[]}
 */
export function extractPosSkus(data) {
    const out = [];
    const seen = new Set();
    const pushToken = (raw) => {
        String(raw || '')
            .split(/[,;\n\r]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((sku) => {
                const key = sku.toUpperCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push(sku);
                }
            });
    };

    if (data && Array.isArray(data.posSkus)) {
        data.posSkus.forEach(pushToken);
    }
    if (data && data.posSku !== undefined && data.posSku !== null) {
        pushToken(data.posSku);
    }
    return out;
}
