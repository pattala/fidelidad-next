import { collection, doc, setDoc, query, where, getDocs, Timestamp } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { ConfigService } from './configService';

export interface MysteryBoxChance {
    id: string; // The generated unique code
    clientId: string;
    clientDni?: string;
    clientName?: string;
    branchId: string;
    cashierId: string;
    amount: number;
    status: 'pending' | 'played' | 'rejected' | 'expired';
    pointsWon: number;
    expiresAt: Timestamp; // Deadline for the client to play
    resendExpiresAt: Timestamp; // Deadline for the cashier to resend
    createdAt: Timestamp;
    playedAt?: Timestamp;
    rejectedAt?: Timestamp;
    qrScanned: boolean; // Security check to see if the QR was scanned
}

function mapPublicSummaryToChance(summary: any): MysteryBoxChance {
    const expTs = summary?.expiresAtMs ? Timestamp.fromMillis(Number(summary.expiresAtMs)) : Timestamp.now();
    return {
        id: String(summary?.id || ''),
        clientId: '',
        branchId: '',
        cashierId: '',
        amount: 0,
        status: summary?.status || 'pending',
        pointsWon: 0,
        expiresAt: expTs,
        resendExpiresAt: expTs,
        createdAt: Timestamp.now(),
        qrScanned: Boolean(summary?.qrScanned)
    };
}

export const MysteryBoxService = {
    // 1. Generate a new chance when a purchase qualifies
    async generateChance(data: {
        clientId: string;
        clientDni?: string;
        clientName?: string;
        amount: number;
        branchId: string;
        cashierId: string;
    }): Promise<string | null> {
        const config = await ConfigService.get();
        if (!config.mysteryBox?.enabled || data.amount < config.mysteryBox.minAmount) {
            return null;
        }

        const id = 'MBX-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 6).toUpperCase();
        const now = new Date();
        const expiresAt = new Date(now.getTime() + ((config.mysteryBox.chanceDeadlineMinutes || 60) * 60 * 1000));
        const resendExpiresAt = new Date(now.getTime() + ((config.mysteryBox.resendDeadlineMinutes || 60) * 60 * 1000));

        const chance: MysteryBoxChance = {
            id,
            ...data,
            status: 'pending',
            pointsWon: 0,
            expiresAt: Timestamp.fromDate(expiresAt),
            resendExpiresAt: Timestamp.fromDate(resendExpiresAt),
            createdAt: Timestamp.fromDate(now),
            qrScanned: false
        };

        const ref = doc(db, 'mystery_box_chances', id);
        await setDoc(ref, chance);
        return id;
    },

    // 2. Estado público sanitizado vía API (sin leer PII directa en Firestore)
    async getChance(id: string): Promise<MysteryBoxChance | null> {
        try {
            const response = await fetch(`/api/play-mystery-box?action=status&id=${encodeURIComponent(id)}`);
            if (!response.ok) return null;
            const data = await response.json();
            if (!data?.ok || !data?.chance) return null;
            return mapPublicSummaryToChance(data.chance);
        } catch {
            return null;
        }
    },

    // 2.5 Buscar sorteos pendientes por DNI (QR genérico mostrador, vía API sanitizada)
    async getPendingByDni(dni: string): Promise<MysteryBoxChance[]> {
        const cleanDni = dni.trim().replace(/[^0-9]/g, '');
        if (!cleanDni) return [];

        const response = await fetch(`/api/play-mystery-box?action=lookup&dni=${encodeURIComponent(cleanDni)}`);
        const data = await response.json();
        if (!response.ok || !data?.ok || !Array.isArray(data.chances)) {
            throw new Error(data?.error || 'Error buscando sorteos');
        }
        return data.chances.map(mapPublicSummaryToChance);
    },

    // 2.5 Buscar sorteos pendientes por UID autenticado
    async getPendingByUid(uid: string): Promise<MysteryBoxChance[]> {
        if (!uid) return [];
        const token = await auth.currentUser?.getIdToken().catch(() => '');
        if (!token) return [];
        const response = await fetch(`/api/play-mystery-box?action=lookup&uid=${encodeURIComponent(uid)}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await response.json();
        if (!response.ok || !data?.ok || !Array.isArray(data.chances)) return [];
        return data.chances.map(mapPublicSummaryToChance);
    },

    // 3. Marcar QR como escaneado vía API
    async markAsScanned(id: string): Promise<boolean> {
        const response = await fetch('/api/play-mystery-box', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, action: 'scan' })
        });
        return response.ok;
    },

    // 4. Rechazar el juego vía API
    async rejectChance(id: string): Promise<boolean> {
        const response = await fetch('/api/play-mystery-box', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, action: 'reject' })
        });
        return response.ok;
    },

    // 5. Play the game securely via the backend API
    async playChance(id: string): Promise<number | null> {
        const response = await fetch('/api/play-mystery-box', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id })
        });

        const data = await response.json();
        if (!response.ok || !data.ok) {
            console.error("Error from play-mystery-box API:", data.error);
            throw new Error(data.error || 'Error desconocido del servidor');
        }

        return data.pointsWon;
    },

    // 6. Get pending chances for a cashier (solo admin)
    async getPendingChancesForCashier(): Promise<MysteryBoxChance[]> {
        const now = new Date();
        const ref = collection(db, 'mystery_box_chances');
        const q = query(ref, where('status', '==', 'pending'));
        const snap = await getDocs(q);
        const chances: MysteryBoxChance[] = [];
        snap.forEach(docSnap => {
            const data = docSnap.data() as MysteryBoxChance;
            if (data.resendExpiresAt.toDate() > now) {
                chances.push(data);
            }
        });
        return chances.sort((a, b) => b.createdAt.toDate().getTime() - a.createdAt.toDate().getTime());
    }
};
