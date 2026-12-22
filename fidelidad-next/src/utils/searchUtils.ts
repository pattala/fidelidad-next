export function normalizeSearchTextClient(str: string): string {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function buildUserSearchFieldsClient(input: {
    name?: string;
    nombre?: string;
    dni?: string;
    socioNumber?: string | number;
    numeroSocio?: string | number;
}) {
    const rawName = input.name || input.nombre || '';
    const searchNameLower = normalizeSearchTextClient(rawName);
    const words = searchNameLower.split(/\s+/).filter(Boolean);

    const tokenSet = new Set<string>();
    if (searchNameLower.length >= 2) {
        tokenSet.add(searchNameLower.slice(0, 40));
    }
    for (const word of words) {
        const cleanWord = word.replace(/[^a-z0-9]/g, '');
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

    const dniRaw = String(input.dni || '').replace(/\D/g, '');
    const rawSocio = input.socioNumber ?? input.numeroSocio ?? null;
    const socioNum = rawSocio !== null && rawSocio !== undefined && String(rawSocio).trim() !== ''
        ? Number(String(rawSocio).replace(/\D/g, ''))
        : null;

    return {
        searchNameLower,
        searchTokens: Array.from(tokenSet),
        ...(dniRaw ? { dniSearch: dniRaw } : {}),
        ...(socioNum !== null && Number.isFinite(socioNum) && socioNum > 0 ? { socioNumberSearch: socioNum } : {})
    };
}
