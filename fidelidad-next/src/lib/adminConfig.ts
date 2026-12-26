/**
 * APP VERSION & REVISION
 */
export const APP_VERSION = 'V.1.6.85';

/**
 * CONFIGURACIÓN DE SEGURIDAD ADMINISTRATIVA (White Label)
 * Los administradores deben autenticarse mediante Firebase Auth y estar registrados en `admins/{uid}`.
 */
export const MASTER_ADMINS = [
    'pablo_attala@yahoo.com.ar',
];

export const isMasterAdmin = (email: string | null | undefined): boolean => {
    if (!email) return false;
    return MASTER_ADMINS.includes(email.toLowerCase());
};
