/**
 * Retorna partes de fecha/hora en huso horario oficial de Argentina (America/Argentina/Buenos_Aires).
 */
export function getArgentinaTimeParts(baseDate = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Buenos_Aires',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    });
    const parts = {};
    for (const p of formatter.formatToParts(baseDate)) {
        if (p.type !== 'literal') parts[p.type] = p.value;
    }
    const hh = parts.hour === '24' ? '00' : parts.hour;
    const min = parts.minute;
    const ss = parts.second;
    return {
        dateStr: `${parts.year}-${parts.month}-${parts.day}`,
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hours: Number(hh),
        minutes: Number(min),
        seconds: Number(ss),
        hh,
        min,
        ss
    };
}

/**
 * Calcula la diferencia en días enteros entre una fecha simulada (YYYY-MM-DD)
 * y la fecha real actual en Argentina. Devuelve null si el formato es inválido.
 */
export function computeOffsetDaysFromDate(simulatedDateStr, baseDate = new Date()) {
    const raw = String(simulatedDateStr || '').trim();
    const dateOnly = raw.includes('T') ? raw.split('T')[0] : raw;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return null;
    const todayAR = getArgentinaTimeParts(baseDate).dateStr;
    const simUtcMs = Date.parse(`${dateOnly}T00:00:00Z`);
    const todayUtcMs = Date.parse(`${todayAR}T00:00:00Z`);
    if (!Number.isFinite(simUtcMs) || !Number.isFinite(todayUtcMs)) return null;
    return Math.round((simUtcMs - todayUtcMs) / 86400000);
}

/**
 * Centraliza el cálculo de la fecha "actual" para el backend (API Routes),
 * respetando el Simulador de Fecha configurado en Firestore.
 */
export async function getEffectiveDate(db, simulatedDateParam = null) {
    const arNow = getArgentinaTimeParts();
    const today = new Date(`${arNow.dateStr}T${arNow.hh}:${arNow.min}:${arNow.ss}`);

    // 1. Primera prioridad: Parámetro explícito de fecha simulada (query string, body, etc.)
    if (simulatedDateParam) {
        const raw = String(simulatedDateParam).trim();
        if (raw.includes('T') && raw.endsWith('Z')) {
            const parsed = new Date(raw);
            if (!isNaN(parsed.getTime())) return parsed;
        }
        const dateStr = raw.includes('T') ? raw.split('T')[0] : raw;
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return new Date(`${dateStr}T${arNow.hh}:${arNow.min}:${arNow.ss}`);
        }
        return new Date(dateStr + 'T12:00:00');
    }

    // 2. Segunda prioridad: Configuración global del Simulador
    try {
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.data() || {};

        if (config.enableDateSimulator && config.simulatedOffsetDays) {
            const effective = new Date(today);
            effective.setDate(effective.getDate() + (Number(config.simulatedOffsetDays) || 0));
            return effective;
        }
    } catch (e) {
        console.error("[TimeUtils] Error leyendo config:", e.message);
    }

    // 3. Por defecto: Fecha actual en Argentina (hora/minuto incluidos para promos Flash).
    return today;
}

/**
 * Retorna la fecha EFECTIVA pero con el Timestamp CORRECTO (sin hack de timezone)
 * Ideal para guardar en la base de datos sin alterar el valor absoluto de tiempo (epoch).
 */
export async function getTrueEffectiveDate(db, simulatedDateParam = null) {
    const today = new Date();
    const arNow = getArgentinaTimeParts(today);
    if (simulatedDateParam) {
        const raw = String(simulatedDateParam).trim();
        if (raw.includes('T') && raw.endsWith('Z')) {
            const parsed = new Date(raw);
            if (!isNaN(parsed.getTime())) return parsed;
        }
        const dateStr = raw.includes('T') ? raw.split('T')[0] : raw;
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return new Date(`${dateStr}T${arNow.hh}:${arNow.min}:${arNow.ss}-03:00`);
        }
        return new Date(dateStr + 'T12:00:00Z');
    }
    try {
        const configSnap = await db.collection('config').doc('general').get();
        const config = configSnap.data() || {};
        if (config.enableDateSimulator && config.simulatedOffsetDays) {
            const effective = new Date(today);
            effective.setDate(effective.getDate() + (Number(config.simulatedOffsetDays) || 0));
            return effective;
        }
    } catch (e) {
        console.error("[TimeUtils] Error leyendo config:", e.message);
    }
    return today;
}

/**
 * Retorna la fecha efectiva en formato YYYY-MM-DD
 */
export async function getEffectiveDateStr(db, simulatedDateParam = null) {
    const date = await getEffectiveDate(db, simulatedDateParam);
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Valida si la hora de una fecha cae dentro de la ventana operativa,
 * soportando configuraciones en formato numérico (ej. 9) o string (ej. "09:30").
 * Default unificado cuando falta configuración: 09:00 a 22:00.
 */
export function isInsideTimeWindow(startConfig, endConfig, currentDate) {
    const rawStart = startConfig ?? "09:00";
    const rawEnd = endConfig ?? "22:00";

    let startH = 9, startM = 0;
    if (typeof rawStart === 'string' && rawStart.includes(':')) {
        const parts = rawStart.split(':');
        startH = Number(parts[0]);
        startM = Number(parts[1]);
    } else if (rawStart !== undefined) {
        startH = Number(rawStart);
    }

    let endH = 22, endM = 0;
    if (typeof rawEnd === 'string' && rawEnd.includes(':')) {
        const parts = rawEnd.split(':');
        endH = Number(parts[0]);
        endM = Number(parts[1]);
    } else if (rawEnd !== undefined) {
        endH = Number(rawEnd);
    }

    // Usar Intl.DateTimeFormat para forzar el huso horario de Argentina y evitar problemas en Vercel (UTC)
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: "America/Argentina/Buenos_Aires",
        hour: 'numeric',
        minute: 'numeric',
        hourCycle: 'h23'
    });
    
    // El formato devuelto será tipo "21:30"
    const formatted = formatter.format(currentDate);
    const [hStr, mStr] = formatted.split(':');
    
    const currH = Number(hStr);
    const currM = Number(mStr);
    
    const currentTotalM = currH * 60 + currM;
    const startTotalM = startH * 60 + startM;
    const endTotalM = endH * 60 + endM;

    if (startTotalM === endTotalM) {
        return true; // Si es igual, asumimos 24hs abierto o que no hay restricción.
    } else if (startTotalM < endTotalM) {
        // Horario normal (ej. 09:00 a 20:00)
        return currentTotalM >= startTotalM && currentTotalM < endTotalM;
    } else {
        // Horario nocturno cruzando medianoche (ej. 20:00 a 04:00)
        return currentTotalM >= startTotalM || currentTotalM < endTotalM;
    }
}
