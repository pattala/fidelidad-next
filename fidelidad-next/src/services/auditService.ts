import { auth, getAuthHeaders } from '../lib/firebase';

export type AuditAction =
    | 'prize_created' | 'prize_updated' | 'prize_deleted'
    | 'campaign_created' | 'campaign_updated' | 'campaign_deleted' | 'campaign_mgmt' | 'campaign_diffusion'
    | 'config_updated'
    | 'admin_invited'
    | 'socio_number_assigned'
    | 'user_mgmt' | 'user_updated_profile' | 'data_export' | 'points_assignment' | 'prizes_redemption';

export const AuditService = {
    log: async (type: string, summary: string, details: any[] = []) => {
        try {
            const user = auth.currentUser;
            const executor = user?.email || user?.uid || 'admin';

            // Disparar en segundo plano para no bloquear al usuario
            fetch('/api/log-audit', {
                method: 'POST',
                headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                    type,
                    status: 'success',
                    summary,
                    details,
                    executor
                })
            }).catch(e => console.error('Error logging audit background:', e));
        } catch (error) {
            console.error('Error logging audit prep:', error);
        }
    }
};
