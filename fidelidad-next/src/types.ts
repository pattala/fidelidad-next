export interface Pet {
    id: string;
    name: string;
    type: 'perro' | 'gato' | 'otro';
    breed: string;
    age: string;
    brand: string;
    variant: string;
    photoUrl?: string;
    frequencyDays: number;
    lastPurchaseDate?: any;
    receiveAlerts: boolean;
    enableFoodAlerts?: boolean;
    enableLitterAlerts?: boolean;
    createdAt: any;
    foodBrand?: string;
    birthDate?: any;
    litterFrequencyDays?: number;
    lastLitterPurchaseDate?: any;
}

export interface Client {
    id: string;
    name: string;
    email: string;
    dni: string;
    phone: string;
    photoUrl?: string;
    role?: string;
    socioNumber?: string;
    points: number;
    accumulated_balance?: number;
    accumulated_balance_updated_at?: any;
    tags?: string[];
    fcmToken?: string;
    createdAt?: any;
    // Address fields
    calle?: string;
    numero?: string;
    piso?: string;
    depto?: string;
    provincia?: string;
    partido?: string;
    localidad?: string;
    cp?: string;
    formatted_address?: string;
    lastLocation?: {
        lat: number;
        lng: number;
        timestamp: any;
    };
    termsAccepted?: boolean;
    termsAcceptedAt?: any;
    visitCount?: number;
    lastActive?: any;
    permissions?: {
        notifications?: {
            status: string;
            updatedAt: number;
            deniedCount: number;
            nextPrompt: number;
            pc_dismissedCount?: number;
            mobile_dismissedCount?: number;
            platforms?: string[];
        };
        geolocation?: {
            status: string;
            updatedAt: number;
            deniedCount: number;
            nextPrompt: number;
            mobile_dismissedCount?: number;
        };
    };
    expiringPoints?: number;
    expirationDetails?: Array<{ date: any; points: number }>;
    totalSpent?: number;
    redeemedPoints?: number;
    redeemedValue?: number;
    registrationDate?: any;
    source?: 'pwa' | 'local';
    birthDate?: string; // Format: YYYY-MM-DD
    // Referrals
    referralCode?: string;
    referredBy?: string; // UID of the referrer
    nextExpirationDate?: string | null;
    nextExpirationAmount?: number;
    lastExpirationNotice?: string | null;
    referralStats?: {
        count: number;
        pointsEarned: number;
        processed?: boolean;
        processedAt?: any;
    };
    isTestUser?: boolean;
    pwaInstalled?: boolean; // Nueva: Flag para saber si el usuario instaló la App
    pets?: Pet[];
}

export interface User {
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL?: string | null;
}

export type MessagingChannel = 'whatsapp' | 'email' | 'push';

export type MysteryBoxPrizeScale = any;

export interface AppConfig {
    extensionRefreshInterval?: number;
    // Branding
    siteName: string;
    primaryColor: string;
    strictMinimumPurchaseBlock?: boolean;
    allowEmployeePrizeOverride?: boolean;
    secondaryColor: string;
    backgroundColor?: string;
    logoUrl: string;
    logoSize?: number;
    pwaPaddingTop?: number; // Padding superior en píxeles para páginas de la PWA
    siteNameFont?: string;
    siteNameSize?: number;
    siteNameAlignment?: 'left' | 'center' | 'right';

    // Contacto & Redes
    contact?: {
        whatsapp?: string; // Different from messaging.whatsappPhoneNumber? Maybe keep separate as "Display/Support" number vs "System" number, or sync them. User said "numero de contacto".
        email?: string;
        instagram?: string;
        facebook?: string;
        website?: string;
        termsAndConditions?: string; // URL for TyC (Legacy/External)
        termsContent?: string; // Markdown/Text content for internal TyC
        pwaUrl?: string; // URL for the client application
        address?: string; // Dirección del local
        openingHours?: string; // Horarios de atención
    };

    // Reglas del Negocio (Points Logic)
    pointsPerPeso?: number;
    pointsMoneyBase?: number;
    // Point Valorization
    pointValue?: number; // Used for 'manual' method
    useAutomaticPointValue?: boolean; // @deprecated: Migration to calculationMethod
    pointCalculationMethod?: 'manual' | 'average' | 'budget';
    budgetMode?: 'pct' | 'fixed';
    budgetPercentage?: number;
    budgetFixedAmount?: number;
    pointValueBudget?: number; // Used for 'budget' method
    masterCalculatorSettings?: {
        baseCalculo: 'A' | 'B' | 'dashboard_unified';
        bolsaMensualPuntos: number;
        facturacionEstimada?: number;
        presupuestoEstimado?: number;
        tasaCanje?: number;
        margenBruto?: number;
        umbralMultiplicador?: number;
        distribucionNiveles?: Array<{
            id: string;
            nombre: string;
            costo: number;
            pct: number;
            type?: string;
            publicPrice?: number;
            perceivedReturn?: number;
            internalCost?: number;
            voucherValue?: number;
            manualPointsOverride?: number;
        }>;
    };

    // Extended Branding
    sectionTitleColor?: string;
    linkColor?: string;

    pointsForAddress?: number;
    enableAddressBonus?: boolean;
    petFoodAlertLeadDays?: number;
    petLitterAlertLeadDays?: number;
    welcomePoints?: number;
    enableWelcomeBonus?: boolean;
    enableWelcomeMessage?: boolean;
    birthdayPoints?: number;
    enableBirthdayBonus?: boolean;
    enableBirthdayMessage?: boolean;
    enableExternalIntegration?: boolean;

    // Gamification & Bonos

    // Vencimiento por Rangos
    expirationRules?: Array<{
        minPoints: number;
        maxPoints: number | null;
        validityDays: number;
    }>;

    // Mensajería
    messaging?: {
        emailEnabled: boolean;
        whatsappEnabled: boolean;
        pushEnabled: boolean;
        whatsappPhoneNumber?: string;
        whatsappDefaultMessage?: string;

        eventConfigs?: {
            welcome?: { channels: MessagingChannel[] };
            pointsAdded?: { channels: MessagingChannel[] };
            redemption?: { channels: MessagingChannel[] };
            campaign?: { channels: MessagingChannel[] };
            offer?: { channels: MessagingChannel[] };
            birthday?: { channels: MessagingChannel[] };
            referralReward?: { channels: MessagingChannel[] };
            referralPoints?: { channels: MessagingChannel[] };
            expirationWarning?: { channels: MessagingChannel[] };
            petFoodAlert?: { channels: MessagingChannel[] };
            petLitterAlert?: { channels: MessagingChannel[] };
        };

        templates?: {
            // Cuerpo Principal (Email/Push body) - campos existentes
            pointsAdded?: string;
            redemption?: string;
            welcome?: string;
            campaign?: string;
            offer?: string;
            flashOffer?: string;
            birthday?: string;
            birthdaySimple?: string;
            expirationWarning?: string;
            referralChallenge?: string;
            referralReward?: string;
            referralPoints?: string;
            petFoodAlert?: string;
            petLitterAlert?: string;
            // Títulos para Email/Push (asunto del email / título del push)
            pointsAdded_title?: string;
            redemption_title?: string;
            welcome_title?: string;
            campaign_title?: string;
            offer_title?: string;
            flashOffer_title?: string;
            birthday_title?: string;
            expirationWarning_title?: string;
            referralChallenge_title?: string;
            referralReward_title?: string;
            referralPoints_title?: string;
            petFoodAlert_title?: string;
            petLitterAlert_title?: string;
            // Cuerpo específico de WhatsApp (si difiere del cuerpo principal)
            pointsAdded_whatsapp?: string;
            redemption_whatsapp?: string;
            welcome_whatsapp?: string;
            campaign_whatsapp?: string;
            offer_whatsapp?: string;
            flashOffer_whatsapp?: string;
            birthday_whatsapp?: string;
            expirationWarning_whatsapp?: string;
            referralChallenge_whatsapp?: string;
            referralReward_whatsapp?: string;
            referralPoints_whatsapp?: string;
            petFoodAlert_whatsapp?: string;
            petLitterAlert_whatsapp?: string;
        };
        enableExpirationWarnings?: boolean;
        repeatExpirationWarnings?: boolean;
        expirationWarningDays?: number;
        automaticCheckHour?: number; // 0-23
        expirationReminderIntervalDays?: number; // Motor Automático Diario
        engineAllowedStartHour?: number | string; // Default 9
        engineAllowedEndHour?: number | string;
        enableDashboardTrigger?: boolean;
        enableClientTrigger?: boolean;
        enableExtensionTrigger?: boolean;
        enableQStashTrigger?: boolean;
        notificationPromptIntervalDays?: number; // Días para repetir aviso de permisos
        enablePermissionPromptRepetition?: boolean; // Nuevo: Toggle para encender/apagar re-preguntas PWA
        enableLargePrompt?: boolean; // Nuevo: Toggle para encender/apagar carteles grandes (Fase 1)
        enableContextualNotifPrompt?: boolean; // Banner contextual de notif al ganar puntos
        enableContextualGeoPrompt?: boolean; // Banner contextual de geo al visitar Premios
        maxContextualDismissals?: number; // @deprecated
        maxLargePromptDismissals?: number; // @deprecated
        maxLargePromptDismissalsPC?: number;
        maxLargePromptDismissalsMobile?: number;
        maxContextualDismissalsPC?: number;
        maxContextualDismissalsMobile?: number;
        mobileCooldownHours?: number; // Cooldown para móviles en horas (0 = inmediato)
        pwaInstallPromptCooldownHours?: number; // Nueva: Cooldown para el cartel de "Instalar" pos-compra
        pwaInstallPromptMaxAttempts?: number; // Nueva: Máximo de intentos para el cartel "Instalar"
        pwaInstallPromptResetDays?: number; // Nueva: Días para reiniciar el ciclo de intentos (ej. 30 días)
        enablePwaInstallPromptRepetition?: boolean; // Nueva: Toggle para activar el reinicio del ciclo
    };

    // Sistema de Referidos
    referrals?: {
        enabled: boolean;
        pointsForReferrer: number;
        pointsForReferee: number;
        rewardCriteria: 'first_transaction' | 'registration';
        challenge?: {
            enabled: boolean;
            startDate: string; // YYYY-MM-DD
            endDate: string;   // YYYY-MM-DD
            tiers: Array<{
                count: number;
                bonus: number;
            }>;
            isInternal?: boolean;
        };
    };
    // Sistema de Sorteos por Compra (Caja Sorpresa)
    mysteryBox?: {
        enabled: boolean;
        minAmount: number;
        pointsExpirationDays: number;
        chanceDeadlineMinutes: number;
        resendDeadlineMinutes: number;
        enableCashierAlert: boolean;
        cashierDecision?: boolean;
        cashierMessage: string;
        prizeScales: MysteryBoxPrizeScale[];
        triggerTiers?: Array<{
            id: string;
            minAmount: number;
            probabilityPct: number;
        }>;
        allowCashierManualBox?: boolean;
        manualMinPoints?: number;
        manualMaxPoints?: number;
        manualCooldownHours?: number;
    };

    enableDateSimulator?: boolean;
    simulatedOffsetDays?: number;
    enableDuplicateControl?: boolean;
    pwaIconUrl?: string;
    carouselSpeedSeconds?: number;
    enablePetModule?: boolean;
    discountRecoveryRatio?: number; 
    dormantDays?: number;
}

export interface Prize {
    id: string;
    name: string;
    pointsRequired: number;
    stock: number;
    description?: string;
    active: boolean;
    imageUrl?: string;
    cashValue?: number; // Valor en pesos para reportes (Precio Público / Valor Percibido)
    internalCost?: number; // Costo real interno de insumos / producción
    isInternal?: boolean;
    requiresMinimumPurchase?: boolean;
    minimumPurchaseAmount?: number;
    expirationDate?: string; // Fecha límite de canje (YYYY-MM-DD)
    posType?: 'product' | 'voucher' | 'cost_only';
    posSku?: string; // Código / EAN principal del producto en POS (compatibilidad)
    posSkus?: string[]; // Lista de SKUs / códigos de variantes válidas para el canje en POS
}
