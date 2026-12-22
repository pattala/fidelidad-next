import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Users, Search, Plus, Filter, Mail, Phone, MapPin, Trash2, Edit, X, Download, Gift, ArrowRight, History, Calendar, Star, CheckCircle2, AlertCircle, Camera, User, Zap, MessageCircle, Eye, Clock, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { collection, addDoc, getDocs, query, orderBy, limit, doc, deleteDoc, updateDoc, increment, runTransaction, arrayUnion, where, setDoc, collectionGroup, onSnapshot, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db, auth } from '../../../lib/firebase';
import { ConfigService, DEFAULT_TEMPLATES } from '../../../services/configService';
import { NotificationService } from '../../../services/notificationService';
import { EmailService } from '../../../services/emailService';
import { CampaignService } from '../../../services/campaignService';
import { TimeService } from '../../../services/timeService';
import { PET_BRANDS, PET_BREEDS, DOG_BREEDS, CAT_BREEDS } from '../../../data/petshop_constants';
import type { Client } from '../../../types';
import { RedemptionModal } from '../components/RedemptionModal';
import { PointsHistoryModal } from '../components/PointsHistoryModal';
import { VisitHistoryModal } from '../components/VisitHistoryModal';
import { ExpirationService } from '../../../services/expirationService';
import { AuditService } from '../../../services/auditService';
import { ARGENTINA_LOCATIONS } from '../../../data/locations';
import { useAdminAuth } from '../contexts/AdminAuthContext';
import { PhoneUtils } from '../../../utils/phoneUtils';
import { buildUserSearchFieldsClient } from '../../../utils/searchUtils';

const INITIAL_CLIENT_STATE_V1_4_33 = {
    name: '',
    email: '',
    dni: '',
    phone: '',
    provincia: '',
    partido: '',
    localidad: '',
    calle: '',
    numero: '',
    piso: '',
    depto: '',
    cp: '',
    photoUrl: '',
    socioNumber: '',
    points: 0,
    birthDate: '',
    isTestUser: false,
    pets: [] as any[]
};


const PointsTimer = ({ endTime, graceMins = 15 }: { endTime?: string; graceMins?: number }) => {
    const [timeLeft, setTimeLeft] = useState<string>('');
    const [isGrace, setIsGrace] = useState(false);

    useEffect(() => {
        if (!endTime) return;
        const interval = setInterval(() => {
            const now = TimeService.now();
            const [h, m] = endTime.split(':').map(Number);
            const target = new Date(now);
            target.setHours(h, m, 0, 0);

            const diff = target.getTime() - now.getTime();
            const finalGrace = (graceMins !== undefined && graceMins !== null && !isNaN(Number(graceMins))) ? Number(graceMins) : 15;

            if (diff > 0) {
                setIsGrace(false);
                const mm = Math.floor(diff / (1000 * 60));
                const ss = Math.floor((diff % (1000 * 60)) / 1000);
                setTimeLeft(`${mm}:${ss.toString().padStart(2, '0')}`);
            } else {
                setIsGrace(true);
                const graceDiff = diff + (finalGrace * 60 * 1000);
                if (graceDiff > 0) {
                    const mm = Math.floor(graceDiff / (1000 * 60));
                    const ss = Math.floor((graceDiff % (1000 * 60)) / 1000);
                    setTimeLeft(`${mm}:${ss.toString().padStart(2, '0')}`);
                } else {
                    setTimeLeft('00:00');
                }
            }
        }, 1000);
        return () => clearInterval(interval);
    }, [endTime]);

    if (!endTime) return null;

    return (
        <div className="flex items-center gap-1">
            <span className={`text-[8px] px-1 rounded-full font-black ${isGrace ? 'bg-orange-100 text-orange-600' : 'bg-green-100 text-green-600 animate-pulse'}`}>
                {isGrace ? 'TOLERANCIA' : '¡ACTIVA!'}
            </span>
            <span className={`text-[9px] font-black px-1 rounded-sm ${isGrace ? 'bg-orange-50 text-orange-600' : 'bg-green-50 text-green-600'}`}>
                {isGrace ? 'CIERRA EN: ' : 'TERMINA EN: '}{timeLeft}
            </span>
        </div>
    );
};

export const ClientsPage = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { isReadOnly } = useAdminAuth();

    // Estados
    const [clients, setClients] = useState<Client[]>([]);
    const [loading, setLoading] = useState(false);
    const [showingAllClients, setShowingAllClients] = useState(false);
    const [actionLoading, setActionLoading] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [filterMode, setFilterMode] = useState<'all' | 'dormant'>('all');
    const [config, setConfig] = useState<any>(null);
    const [dormantDays, setDormantDays] = useState(30);

    // Estado del Modal CRUD
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [formStep, setFormStep] = useState(1); // 1: Personal, 2: Domicilio
    const [formData, setFormData] = useState(INITIAL_CLIENT_STATE_V1_4_33);

    // Estado Modal Asignar Puntos
    const [pointsModalOpen, setPointsModalOpen] = useState(false);
    const [selectedClientForPoints, setSelectedClientForPoints] = useState<Client | null>(null);
    const [pointsData, setPointsData] = useState({ amount: '', concept: 'Compra en local', isPesos: true, purchaseDate: TimeService.now().toISOString().split('T')[0] });
    const [notifyWhatsapp, setNotifyWhatsapp] = useState(false); 
    const [sendEmailNotification, setSendEmailNotification] = useState(true); // New state for Welcome Email
    const [applyPromotions, setApplyPromotions] = useState(true); // New State: Default True
    const [availablePromotions, setAvailablePromotions] = useState<any[]>([]);
    const [selectedPromos, setSelectedPromos] = useState<string[]>([]);
    const [isPetFoodPurchase, setIsPetFoodPurchase] = useState(false);
    const [selectedPetsForFood, setSelectedPetsForFood] = useState<string[]>([]);
    const [isPetLitterPurchase, setIsPetLitterPurchase] = useState(false);
    const [selectedPetsForLitter, setSelectedPetsForLitter] = useState<string[]>([]);
    const [generateMysteryBox, setGenerateMysteryBox] = useState(true);

    // Toggles Alta Cliente
    const [applyWelcomeBonus, setApplyWelcomeBonus] = useState(true);
    const [applyAddressBonus, setApplyAddressBonus] = useState(true);
    const [sendWelcomeWa, setSendWelcomeWa] = useState(true);

    // Estado Modal Canje
    const [redemptionModalOpen, setRedemptionModalOpen] = useState(false);
    const [selectedClientForRedemption, setSelectedClientForRedemption] = useState<Client | null>(null);

    // Estado Modal Historial
    const [historyModalOpen, setHistoryModalOpen] = useState(false);
    const [visitHistoryModalOpen, setVisitHistoryModalOpen] = useState(false);
    const [selectedClientForHistory, setSelectedClientForHistory] = useState<Client | null>(null);

    // Sincronizar con parámetros de URL (Ej: desde Métricas)
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const filterParam = params.get('filter');
        const daysParam = params.get('days');

        if (filterParam === 'dormant') {
            setFilterMode('dormant');
        } else {
            setFilterMode('all');
        }
    }, [location.search]);

    // Escuchar cambios en el simulador de tiempo para refrescar el filtro automáticamente
    useEffect(() => {
        const handleTimeChange = () => {
            // Forzamos un refresco visual de la lista disparando el fetchData con el snapshot actual o recargando
            fetchData(); 
        };
        window.addEventListener('time-simulation-change', handleTimeChange);
        return () => window.removeEventListener('time-simulation-change', handleTimeChange);
    }, [clients]);


    // 1. Cargar Clientes y Config
    async function fetchData(cachedSnapshot?: any, forceFull = false) {
        try {
            const freshConfig = config || await ConfigService.get();
            if (!config) setConfig(freshConfig);

            let snapshot = cachedSnapshot;
            if (!snapshot) {
                const q = (forceFull || showingAllClients)
                    ? query(collection(db, 'users'), where('role', '!=', 'admin'))
                    : query(collection(db, 'users'), orderBy('updatedAt', 'desc'), limit(50));
                snapshot = await getDocs(q);
                if (forceFull) setShowingAllClients(true);
            }

            const loadedClients = snapshot.docs.map((doc: any) => {
                const data = doc.data();
                const provincia = data.domicilio?.components?.provincia || data.provincia || '';
                const partido = data.domicilio?.components?.partido || data.partido || '';
                const localidad = data.domicilio?.components?.localidad || data.localidad || '';
                const calle = data.domicilio?.components?.calle || data.calle || '';
                const piso = data.domicilio?.components?.piso || data.piso || '';
                const depto = data.domicilio?.components?.depto || data.depto || '';
                const cp = data.domicilio?.components?.zipCode || data.cp || '';

                let liveExpirations = [];
                if (data.expirationDetails && Array.isArray(data.expirationDetails)) {
                    liveExpirations = data.expirationDetails.map((e: any) => ({
                        date: e.date?.toDate ? e.date.toDate() : new Date(e.date),
                        points: e.points
                    }));
                }
                
                let finalExpirations = [...liveExpirations];
                if (finalExpirations.length === 0 && (data.points || data.puntos) > 0 && data.nextExpirationDate) {
                    finalExpirations.push({
                        date: new Date(data.nextExpirationDate + 'T12:00:00'),
                        points: data.nextExpirationAmount || (data.points || data.puntos)
                    });
                }

                const sortedExpirations = finalExpirations.sort((a: any, b: any) => a.date.getTime() - b.date.getTime());

                return {
                    id: doc.id,
                    ...data,
                    name: data.name || data.nombre || '',
                    email: data.email || '',
                    dni: data.dni || '',
                    phone: data.phone || data.telefono || '',
                    points: Math.max(0, (data.points ?? data.puntos ?? 0)),
                    socioNumber: String(data.socioNumber || data.numeroSocio || ''),
                    expiringPoints: data.nextExpirationAmount || 0,
                    virtualExpired: 0,
                    expirationDetails: sortedExpirations,
                    totalSpent: 0,
                    redeemedPoints: 0,
                    redeemedValue: 0,
                    registrationDate: data.createdAt || data.fechaInscripcion || null,
                    provincia, partido, localidad, calle, piso, depto, cp,
                    createdAt: data.createdAt
                } as Client;
            });

            const sortedAndFiltered = loadedClients
                .filter((c: Client) => (c as any).role !== 'admin' && (c.name || c.dni))
                .sort((a: Client, b: Client) => {
                    const dateA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
                    const dateB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
                    return dateB - dateA;
                });

            setClients(sortedAndFiltered);
        } catch (error) {
            console.error("Error cargando datos:", error);
            toast.error("Error de conexión");
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        setLoading(true);
        // Config listener (Real-time)
        const unsubConfig = ConfigService.subscribe((fullConfig) => {
            setConfig(fullConfig);
            if (fullConfig.dormantDays) {
                setDormantDays(fullConfig.dormantDays);
            }
        });

        // Clients listener acotado en vivo a los últimos 50 actualizados (sin bajar todo el padrón cada vez)
        if (!showingAllClients) {
            const qRecent = query(collection(db, 'users'), orderBy('updatedAt', 'desc'), limit(50));
            const unsubscribe = onSnapshot(qRecent, (snapshot) => {
                fetchData(snapshot);
            });
            return () => {
                unsubscribe();
                unsubConfig();
            };
        }

        fetchData(undefined, true);
        return () => {
            unsubConfig();
        };
    }, [showingAllClients]);

    // Si buscan >=3 letras o activan filtro dormidos y el padrón supera los 50 visibles, cargar todo bajo demanda
    useEffect(() => {
        if (showingAllClients) return;
        if (filterMode === 'dormant' || (searchTerm.trim().length >= 3 && clients.length >= 45)) {
            setShowingAllClients(true);
        }
    }, [filterMode, searchTerm, clients.length, showingAllClients]);

    useEffect(() => {
        const queryParams = new URLSearchParams(location.search);
        if (queryParams.get('filter') === 'dormant') {
            setFilterMode('dormant');
            setSearchTerm('');
        }
    }, [location.search]);

    // 2. Guardar Cliente (CRUD)
    async function handleSave(e: React.FormEvent) {
        e.preventDefault();
        if (isReadOnly) return;
        
        // Pre-apertura de WhatsApp para evitar bloqueos del navegador
        let waWindow: Window | null = null;
        if (sendWelcomeWa && formData.phone && !editingId) {
            waWindow = window.open('about:blank', '_blank');
        }

        setActionLoading(true);

        const safeDni = formData.dni.trim();
        const safeEmail = formData.email.trim();
        let newDocId = editingId || '';
        let finalSocioId = formData.socioNumber;

        if (!safeEmail.includes('@')) {
            toast.error('El email debe ser válido');
            setActionLoading(false);
            return;
        }

        if (!safeDni || safeDni.length < 6) {
            toast.error('El DNI es obligatorio y debe tener al menos 6 caracteres (se usará como contraseña)');
            setActionLoading(false);
            return;
        }

        if (!formData.phone) {
            toast.error('El teléfono es obligatorio');
            setActionLoading(false);
            return;
        }

        try {
            const usersRef = collection(db, 'users');
            if (safeDni) {
                const qDni = query(usersRef, where('dni', '==', safeDni));
                const snapDni = await getDocs(qDni);
                const duplicateDni = snapDni.docs.find(d => d.id !== editingId);
                if (duplicateDni) {
                    toast.error(`Ya existe un cliente con el DNI ${safeDni}`);
                    setActionLoading(false);
                    return;
                }
            }

            if (safeEmail) {
                const qEmail = query(usersRef, where('email', '==', safeEmail));
                const snapEmail = await getDocs(qEmail);
                const duplicateEmail = snapEmail.docs.find(d => d.id !== editingId);
                if (duplicateEmail) {
                    toast.error(`Ya existe un cliente con el email ${safeEmail}`);
                    setActionLoading(false);
                    return;
                }
            }

            const formattedAddress = `${formData.calle}, ${formData.localidad}, ${formData.partido}, ${formData.provincia}, Argentina`;
            
            if (editingId) {
                const clientPayload = {
                    ...formData,
                    nombre: formData.name.trim(),
                    name: formData.name.trim(),
                    telefono: formData.phone.trim(),
                    phone: formData.phone.trim(),
                    numeroSocio: Number(formData.socioNumber),
                    socioNumber: Number(formData.socioNumber),
                    ...buildUserSearchFieldsClient({ name: formData.name.trim(), dni: safeDni, socioNumber: formData.socioNumber }),
                    updatedAt: TimeService.now(),
                    formatted_address: formattedAddress,
                    calle: `${formData.calle} ${formData.numero}`.trim(),
                    numero: formData.numero,
                    domicilio: {
                        status: 'complete',
                        addressLine: formattedAddress,
                        components: {
                            calle: formData.calle,
                            numero: formData.numero,
                            piso: formData.piso,
                            depto: formData.depto,
                            localidad: formData.localidad,
                            partido: formData.partido,
                            provincia: formData.provincia,
                            zipCode: formData.cp
                        }
                    },
                    pets: (formData.pets || []).map(p => ({ ...p, receiveAlerts: p.receiveAlerts !== false })), // Ensure receiveAlerts defaults to true
                    termsAccepted: true,
                    termsAcceptedAt: TimeService.now().toISOString()
                };
                await updateDoc(doc(db, 'users', editingId), clientPayload);
                AuditService.log('user_mgmt', `Perfil actualizado: ${formData.name}`, [
                    { action: 'user_updated_profile', status: 'success', info: `Cambios en perfil de ${formData.name}. DNI: ${formData.dni}, Tel: ${formData.phone}` }
                ]);
                toast.success('Cliente actualizado correctamente');
            } else {
                if (!finalSocioId) {
                    try {
                        await runTransaction(db, async (transaction) => {
                            const counterRef = doc(db, 'config', 'counters');
                            const counterDoc = await transaction.get(counterRef);
                            let nextId = 1000;
                            if (counterDoc.exists()) nextId = (counterDoc.data()?.lastSocioId || 1000) + 1;
                            transaction.set(counterRef, { lastSocioId: nextId }, { merge: true });
                            finalSocioId = nextId.toString();
                        });
                    } catch (e) {
                        finalSocioId = Math.floor(10000 + Math.random() * 9000).toString();
                    }
                }

                const apiPayload = {
                    nombre: formData.name.trim(),
                    email: safeEmail,
                    dni: safeDni,
                    telefono: formData.phone.trim(),
                    birthDate: formData.birthDate,
                    localidad: formData.localidad,
                    numeroSocio: finalSocioId,
                    pets: (formData.pets || []).map(p => ({ ...p, receiveAlerts: p.receiveAlerts !== false })),
                    domicilio: {
                        status: 'complete',
                        addressLine: formattedAddress,
                        components: {
                            calle: formData.calle,
                            numero: formData.numero,
                            piso: formData.piso,
                            depto: formData.depto,
                            localidad: formData.localidad,
                            partido: formData.partido,
                            provincia: formData.provincia,
                            zipCode: formData.cp
                        }
                    },
                    role: 'client',
                    source: 'local',
                    termsAccepted: true,
                    termsAcceptedAt: TimeService.now().toISOString(),
                    isTestUser: formData.isTestUser || false
                };

                let apiSuccess = false;
                try {
                    const token = await auth.currentUser?.getIdToken();
                    const res = await fetch('/api/users?action=create', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'x-api-key': import.meta.env.VITE_API_KEY || '',
                            'Authorization': `Bearer ${token}`
                        },
                        body: JSON.stringify(apiPayload)
                    });
                    if (res.ok) {
                        const data = await res.json();
                        if (data.ok) {
                            newDocId = data.firestore.docId;
                            apiSuccess = true;
                            toast.success('¡Cliente registrado con éxito!');
                        }
                    } else if (res.status === 400 || res.status === 401) {
                        const err = await res.json();
                        toast.error(err.error || "Error de validación");
                        setActionLoading(false);
                        return;
                    }
                } catch (e) { console.warn("API error", e); }

                if (!apiSuccess) {
                    try {
                        const newRef = doc(collection(db, 'users'));
                        newDocId = newRef.id;
                        await setDoc(newRef, {
                            ...apiPayload,
                            name: formData.name.trim(),
                            phone: formData.phone.trim(),
                            socioNumber: Number(finalSocioId),
                            numeroSocio: Number(finalSocioId),
                            points: 0,
                            createdAt: TimeService.now(),
                            updatedAt: TimeService.now()
                        });
                        toast.success('Cliente registrado (Modo Local)');
                    } catch (errLocal) {
                        console.error("Local save error", errLocal);
                        toast.error("Error al guardar cliente");
                        setActionLoading(false);
                        return;
                    }
                }

                if (newDocId) {
                    const freshConfig = await ConfigService.get();
                    let finalWelcomePoints = 0;
                    if (applyWelcomeBonus || applyAddressBonus) {
                        try {
                            const bonusReason = (applyWelcomeBonus && applyAddressBonus) ? 'welcome_signup' : (applyWelcomeBonus ? 'welcome_signup' : 'profile_address');
                            
                            const resBonus = await fetch('/api/assign-points', {
                                method: 'POST',
                                headers: { 
                                    'Content-Type': 'application/json',
                                    'x-api-key': import.meta.env.VITE_API_KEY || '' 
                                },
                                body: JSON.stringify({
                                    uid: newDocId,
                                    reason: bonusReason,
                                    metadata: { 
                                        includeAddressBonus: applyAddressBonus && !!(formData.calle?.trim() && formData.numero?.trim()),
                                        includeWelcomeBonus: applyWelcomeBonus
                                    },
                                    simulatedDate: freshConfig?.simulatedOffsetDays ? TimeService.now().toISOString() : undefined
                                })
                            });
                            const bonusData = await resBonus.json();
                            if (bonusData.ok) finalWelcomePoints = bonusData.pointsAdded || 0;
                        } catch (errBonus) {
                            console.error("Error asignando bonos automáticos:", errBonus);
                        }
                    }

                    const welcomeTemplate = freshConfig?.messaging?.templates?.welcome || DEFAULT_TEMPLATES.welcome;
                    const welcomeMsg = welcomeTemplate
                        .replace(/{nombre}/g, formData.name.split(' ')[0])
                        .replace(/{nombre_completo}/g, formData.name)
                        .replace(/{puntos}/g, finalWelcomePoints.toString())
                        .replace(/{dni}/g, formData.dni)
                        .replace(/{email}/g, formData.email)
                        .replace(/{socio}/g, finalSocioId)
                        .replace(/{numero_socio}/g, finalSocioId)
                        .replace(/{telefono}/g, formData.phone)
                        .replace(/{siteName}/g, freshConfig?.siteName || 'nuestro Club');
                    if (formData.phone && sendWelcomeWa) {
                        const cleanPhone = PhoneUtils.formatForWhatsApp(formData.phone);
                        if (cleanPhone) {
                            const waUrl = `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(welcomeMsg.trim())}`;
                            
                            // Redirigir la ventana pre-abierta o abrir una nueva si falló
                            if (waWindow && !waWindow.closed) {
                                waWindow.location.href = waUrl;
                                toast.success("¡Cliente registrado y WhatsApp enviado!");
                            } else {
                                // Fallback por si la pre-apertura falló o fue cerrada
                                const retryWindow = window.open(waUrl, '_blank');
                                if (!retryWindow) {
                                    toast.success((t) => (
                                        <div className="flex flex-col gap-2">
                                            <span className="font-bold text-sm text-green-800">✅ ¡Cliente Registrado!</span>
                                            <p className="text-[10px]">Los puntos se cargaron con éxito.</p>
                                            <button 
                                                onClick={() => {
                                                    window.open(waUrl, '_blank');
                                                    toast.dismiss(t.id);
                                                }}
                                                className="bg-green-600 text-white px-4 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-2 hover:bg-green-700 transition-all shadow-lg"
                                            >
                                                <MessageCircle size={14} /> ENVIAR WHATSAPP AHORA
                                            </button>
                                        </div>
                                    ), { duration: 10000, position: 'top-center' });
                                } else {
                                    retryWindow.location.href = waUrl;
                                    toast.success("¡Cliente registrado y WhatsApp enviado!");
                                }
                            }
                        } else if (waWindow) {
                            waWindow.close();
                        }
                    } else if (waWindow) {
                        waWindow.close();
                    }

                    if (formData.email && sendEmailNotification) {
                        const welcomeSubject = `¡Bienvenido a ${freshConfig?.siteName || 'nuestro Club'}!`;
                        const htmlContent = EmailService.generateBrandedTemplate(freshConfig || {}, welcomeSubject, welcomeMsg);
                        EmailService.sendEmail(formData.email, welcomeSubject, htmlContent).catch(() => { });
                    }
                    
                    NotificationService.sendToClient(newDocId, { 
                        title: `¡Bienvenido a ${freshConfig?.siteName || 'nuestro Club'}!`, 
                        body: welcomeMsg, 
                        type: 'welcome', 
                        icon: freshConfig?.logoUrl 
                    }).catch(() => { });
                }
            }
            closeModal();
            setTimeout(() => fetchData(), 500);
        } catch (error: any) { console.error("Error saving:", error); toast.error(error.message || "Error al guardar"); }
        finally { setActionLoading(false); }
    }

    // 3. Eliminar
    async function handleDelete(id: string, name: string) {
        if (isReadOnly) return;
        const masterEmails = ['pablo_attala@yahoo.com.ar', 'admin@admin.com'];
        const targetClient = clients.find(c => c.id === id);
        if (targetClient && masterEmails.includes(targetClient.email?.toLowerCase())) {
            toast.error("Esta es una cuenta maestra del sistema y no puede ser eliminada.");
            return;
        }

        if (!window.confirm(`¿Estás seguro de eliminar a ${name}? Esta acción borrará permanentemente sus puntos, visitas y mensajes.`)) return;

        const toastId = toast.loading('Eliminando usuario y limpiando datos...');
        try {
            const response = await fetch('/api/users?action=delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-api-key': import.meta.env.VITE_API_KEY || '' },
                body: JSON.stringify({ docId: id })
            });
            if (response.ok) {
                AuditService.log('user_mgmt', `Cliente eliminado: ${name}`, [{ action: 'client_deleted', status: 'success', info: `ID: ${id}, Nombre: ${name}` }]);
                toast.success('Cliente y todos sus datos eliminados correctamente', { id: toastId });
            } else {
                const err = await response.json();
                throw new Error(err.error || 'Error en el servidor al purgar datos');
            }
            fetchData();
        } catch (error: any) {
            console.error("Delete error:", error);
            toast.error(`Error de purga: ${error.message}. Intenta de nuevo o verifica tu conexión.`, { id: toastId });
        }
    }

    // 4. Asignar Puntos
    async function handleAssignPoints(e: React.FormEvent) {
        e.preventDefault();
        if (isReadOnly || !selectedClientForPoints) return;

        // Abrir ventana en blanco inmediatamente para evitar bloqueo del navegador
        let waWindow: Window | null = null;
        if (notifyWhatsapp) {
            waWindow = window.open('about:blank', '_blank');
        }

        setActionLoading(true);
        try {
            const inputVal = parseFloat(pointsData.amount);
            if (isNaN(inputVal) || inputVal <= 0) {
                toast.error("Ingrese un monto válido");
                if (waWindow) waWindow.close();
                setActionLoading(false);
                return;
            }
            const token = await auth.currentUser?.getIdToken();
            const res = await fetch('/api/assign-points', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`,
                    'x-api-key': import.meta.env.VITE_API_KEY || '',
                    'x-executor-role': (auth.currentUser as any)?.reloadUserInfo?.customAttributes?.includes('editor') ? 'editor' : 'admin'
                },
                body: JSON.stringify({
                    uid: selectedClientForPoints.id,
                    amount: pointsData.amount,
                    concept: pointsData.concept,
                    date: pointsData.purchaseDate,
                    reason: pointsData.isPesos ? 'external_integration' : 'manual',
                    bonusIds: applyPromotions ? selectedPromos : [],
                    applyWhatsApp: notifyWhatsapp,
                    isPetFood: isPetFoodPurchase,
                    petIds: isPetFoodPurchase ? selectedPetsForFood : [],
                    isPetLitter: isPetLitterPurchase,
                    petLitterIds: isPetLitterPurchase ? selectedPetsForLitter : [],
                    generateMysteryBox: generateMysteryBox
                })
            });
            const data = await res.json();
            if (data.ok) {
                // Redirigir la ventana abierta al link de WhatsApp
                if (data.whatsappLink && notifyWhatsapp && waWindow) {
                    waWindow.location.href = data.whatsappLink;
                } else if (waWindow) {
                    waWindow.close();
                }

                toast.success((t) => (
                    <div className="flex flex-col gap-2">
                        <span className="font-bold text-sm">✨ ¡Se asignaron {data.pointsAdded} puntos!</span>
                        {data.whatsappLink && (
                            <a href={data.whatsappLink} target="_blank" rel="noopener noreferrer" onClick={() => toast.dismiss(t.id)} className="bg-green-600 text-white px-4 py-2 rounded-xl text-center font-black text-xs hover:bg-green-700 transition shadow-sm flex items-center justify-center gap-2">
                                <MessageCircle size={14} /> RE-ENVIAR COMPROBANTE WA
                            </a>
                        )}
                    </div>
                ), { duration: 6000 });

                ExpirationService.updateNextExpirationCache(selectedClientForPoints.id);
                closePointsModal();
                fetchData();
            } else toast.error(`Error: ${data.error}`);
        } catch (error) { console.error("Error assigning points:", error); toast.error("Error de conexión al asignar puntos"); }
        finally { setActionLoading(false); }
    }

    const refreshAndOpen = async (client: Client, openFn: (c: Client) => void) => {
        try {
            const snap = await getDocs(query(collection(db, 'users'), where('__name__', '==', client.id)));
            if (!snap.empty) {
                const data = snap.docs[0].data();
                const refreshed = { id: snap.docs[0].id, ...data } as Client;
                openFn(refreshed);
            } else {
                openFn(client);
            }
        } catch (e) {
            openFn(client);
        }
    };

    const openNewClientModal = () => {
        if (isReadOnly) return;
        setEditingId(null);
        setFormStep(1);
        setFormData(INITIAL_CLIENT_STATE_V1_4_33);
        setIsModalOpen(true);
    };

    const openEditClientModal = (client: Client) => {
        if (isReadOnly) return;
        setEditingId(client.id);
        setFormData({
            name: client.name || '',
            email: client.email || '',
            dni: client.dni || '',
            phone: client.phone || '',
            provincia: client.provincia || '',
            partido: client.partido || '',
            localidad: client.localidad || '',
            calle: client.calle || '',
            numero: client.numero || '',
            piso: client.piso || '',
            depto: client.depto || '',
            cp: client.cp || '',
            socioNumber: client.socioNumber || '',
            points: client.points || 0,
            birthDate: client.birthDate || '',
            isTestUser: client.isTestUser || false,
            pets: client.pets || [],
            photoUrl: client.photoUrl || ''
        });
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingId(null);
        setFormStep(1);
        setFormData(INITIAL_CLIENT_STATE_V1_4_33);
    };

    const openPointsModal = async (client: Client) => {
        if (isReadOnly) return;
        setSelectedClientForPoints(client);
        setPointsData({ amount: '', concept: 'Compra en local', isPesos: true, purchaseDate: TimeService.now().toISOString().split('T')[0] });

        const isWAEnabled = NotificationService.isChannelEnabled(config, 'pointsAdded', 'whatsapp');
        setNotifyWhatsapp(isWAEnabled);

        const promos = await CampaignService.getActiveBonusesForToday();
        const calculablePromos = promos.filter(p => p.rewardType === 'FIXED' || p.rewardType === 'MULTIPLIER' || p.rewardType === 'INFO' || p.rewardType === 'TEXT');

        // --- REFINAMIENTO DE VISIBILIDAD (Marketing Dinámico) ---
        const GRACE_PERIOD_MINS = 15;
        const now = TimeService.now();
        const curHHmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

        const filteredPromos = calculablePromos.filter(p => {
            if (!p.startTime && !p.endTime) return true;

            // Si no empezó, no se muestra (evita ruido en carga)
            if (p.startTime && p.startTime > curHHmm) return false;

            // Si terminó, chequear periodo de gracia de 15 min
            if (p.endTime) {
                const [h, m] = p.endTime.split(':').map(Number);
                const endTimestamp = new Date(now);
                endTimestamp.setHours(h, m + GRACE_PERIOD_MINS, 0, 0);
                if (now > endTimestamp) return false;
            }
            return true;
        });

        setAvailablePromotions(filteredPromos);

        // Auto-seleccionar promos (incluyendo periodo de gracia para paridad con extensión)
        const autoSelected = filteredPromos.map(p => p.id);

        setSelectedPromos(autoSelected);
        setPointsModalOpen(true);
    };

    const closePointsModal = () => {
        setPointsModalOpen(false);
        setSelectedClientForPoints(null);
    };

    const openRedemptionModal = (client: Client) => {
        if (isReadOnly) return;
        setSelectedClientForRedemption(client);
        setRedemptionModalOpen(true);
    };

    const openHistoryModal = async (client: Client) => {
        // Aseguramos que los puntos estén actualizados calculando vencimientos antes de mostrar
        try {
            await ExpirationService.processExpirations(client.id);
        } catch (e) { }
        setSelectedClientForHistory(client);
        setHistoryModalOpen(true);
    };

    async function handleExportExcel() {
        let exportList = clients;
        if (!showingAllClients) {
            const toastId = toast.loading('Cargando padrón completo para exportar...');
            try {
                const snapAll = await getDocs(query(collection(db, 'users'), where('role', '!=', 'admin')));
                exportList = snapAll.docs.map((d: any) => {
                    const data = d.data();
                    return {
                        id: d.id,
                        ...data,
                        name: data.name || data.nombre || '',
                        dni: data.dni || '',
                        phone: data.phone || data.telefono || '',
                        points: Math.max(0, (data.points ?? data.puntos ?? 0)),
                        socioNumber: String(data.socioNumber || data.numeroSocio || ''),
                        expiringPoints: data.nextExpirationAmount || 0,
                        registrationDate: data.createdAt || data.fechaInscripcion || null,
                        provincia: data.domicilio?.components?.provincia || data.provincia || '',
                        partido: data.domicilio?.components?.partido || data.partido || '',
                        localidad: data.domicilio?.components?.localidad || data.localidad || '',
                        calle: data.domicilio?.components?.calle || data.calle || '',
                        piso: data.domicilio?.components?.piso || data.piso || '',
                        depto: data.domicilio?.components?.depto || data.depto || '',
                        cp: data.domicilio?.components?.zipCode || data.cp || ''
                    } as Client;
                }).filter((c: any) => c.role !== 'admin' && (c.name || c.dni));
                toast.dismiss(toastId);
            } catch (err) {
                toast.dismiss(toastId);
            }
        }
        AuditService.log('data_export', 'Exportación de base de clientes a Excel', [{ action: 'excel_export', status: 'success', info: `Total registros: ${exportList.length}` }]);
        const headers = ['Socio', 'Nombre', 'Email', 'DNI', 'Telefono', 'Fecha Alta', 'Puntos Actuales', 'Puntos por Vencer', 'Puntos Canjeados Total', 'Valor Canjes ($)', 'Total Gastado ($ Estimado)', 'Provincia', 'Partido', 'Localidad', 'Calle', 'Piso', 'Depto', 'CP', 'Visitas', 'Ultima Conexion', 'GPS', 'Notif', 'TyC'];
        const rows = exportList.map(c => [c.socioNumber || '', c.name || '', c.email || '', c.dni || '', c.phone || '', c.registrationDate ? new Date(c.registrationDate?.toDate?.() || c.registrationDate).toLocaleDateString() : '', c.points || 0, c.expiringPoints || 0, c.redeemedPoints || 0, c.redeemedValue || 0, c.totalSpent || 0, c.provincia || '', c.partido || '', c.localidad || '', c.calle || '', c.piso || '', c.depto || '', c.cp || '', c.visitCount || 0, c.lastActive ? new Date(c.lastActive?.toDate?.() || c.lastActive).toLocaleString() : '', c.permissions?.geolocation?.status || 'pendiente', c.permissions?.notifications?.status || 'pendiente', c.termsAccepted ? 'si' : 'no']);
        const csvContent = [headers.join(';'), ...rows.map(r => r.map(v => { if (typeof v === 'number') return v.toFixed(2).replace('.', ','); return `"${v}"`; }).join(';'))].join('\n');
        const blob = new Blob(["\ufeff" + csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a"); link.setAttribute("href", url); link.setAttribute("download", `clientes_${TimeService.now().toISOString().split('T')[0]}.csv`); link.style.visibility = 'hidden'; document.body.appendChild(link); link.click(); document.body.removeChild(link);
        toast.success("Excel exportado correctamente");
    }

    const filteredClients = clients.filter(c => {
        const matchesSearch = !searchTerm || 
            c.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
            c.dni?.includes(searchTerm) ||
            c.socioNumber?.includes(searchTerm) ||
            c.phone?.includes(searchTerm);
            
        if (!matchesSearch) return false;

        if (filterMode === 'dormant') {
            const effectiveDormantDays = config?.dormantDays || 30;
            const threshold = TimeService.now();
            threshold.setDate(threshold.getDate() - effectiveDormantDays);
            
            const lastPurchase = c.lastPurchaseDate?.toDate ? c.lastPurchaseDate.toDate() : (c.lastPurchaseDate ? new Date(c.lastPurchaseDate) : null);
            const registration = c.createdAt?.toDate ? c.createdAt.toDate() : (c.createdAt ? new Date(c.createdAt) : null);
            const lastActivity = lastPurchase || registration;

            if (!lastActivity) return true; 
            return lastActivity < threshold;
        }

        return true;
    });

    return (
        <div className="animate-fade-in pb-20">
            {filterMode === 'dormant' && (
                <div className="mb-6 flex items-center justify-between bg-orange-50 border border-orange-100 p-4 rounded-2xl animate-fade-in">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-orange-100 text-orange-600 rounded-xl">
                            <Clock size={20} />
                        </div>
                        <div>
                            <h4 className="text-sm font-black text-orange-700 uppercase tracking-tighter">Vista de Clientes Dormidos</h4>
                            <div className="flex items-center gap-2 mt-1">
                                <p className="text-xs text-orange-600 font-medium">No compran hace más de</p>
                                <div className="flex items-center gap-1">
                                    <input 
                                        type="number" 
                                        value={dormantDays} 
                                        onChange={(e) => setDormantDays(Number(e.target.value))}
                                        className="w-16 px-2 py-0.5 bg-white border border-orange-200 rounded text-xs font-bold text-orange-700 outline-none focus:ring-1 focus:ring-orange-300"
                                    />
                                    <button 
                                        onClick={async () => {
                                            try {
                                                await updateDoc(doc(db, 'config', 'general'), {
                                                    dormantDays: dormantDays
                                                });
                                                toast.success("Días guardados correctamente");
                                            } catch (err) {
                                                toast.error("Error al guardar");
                                            }
                                        }}
                                        className="p-1 bg-orange-600 text-white rounded hover:bg-orange-700 transition-colors"
                                        title="Guardar como predeterminado"
                                    >
                                        <RefreshCw size={12} />
                                    </button>
                                </div>
                                <p className="text-xs text-orange-600 font-medium">días.</p>
                            </div>
                        </div>
                    </div>
                    <button 
                        onClick={() => {
                            setFilterMode('all');
                            navigate('/admin/clients', { replace: true });
                        }}
                        className="px-4 py-2 bg-white text-orange-600 border border-orange-200 rounded-xl text-xs font-black uppercase hover:bg-orange-100 transition-all flex items-center gap-2"
                    >
                        <X size={14} /> Quitar Filtro
                    </button>
                </div>
            )}
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
                <div>
                    <h1 className="text-3xl font-bold text-gray-800">Clientes</h1>
                    <p className="text-gray-500">Gestiona la base de datos de socios y sus puntos.</p>
                </div>
                <div className="flex items-center gap-3">
                    <button
                        onClick={handleExportExcel}
                        className="flex items-center justify-center gap-2 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-6 py-3 rounded-xl font-bold transition shadow-sm"
                    >
                        <Download size={20} className="text-blue-600" /> Exportar a Excel
                    </button>
                    {!isReadOnly && (
                        <button
                            onClick={openNewClientModal}
                            className="flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-xl font-bold transition shadow-lg shadow-blue-100"
                        >
                            <Plus size={20} /> Nuevo Cliente
                        </button>
                    )}
                </div>
            </div>

            {/* Barra de Búsqueda */}
            <div className="bg-white p-4 rounded-2xl shadow-sm border border-gray-100 mb-6 flex flex-col md:flex-row gap-4">
                <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                    <input
                        type="text"
                        placeholder="Buscar por nombre, DNI o número de socio..."
                        className="w-full pl-10 pr-4 py-3 rounded-xl border border-gray-100 focus:ring-2 focus:ring-blue-100 outline-none transition"
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                    />
                </div>
                <div className="flex items-center gap-2 text-sm text-gray-500 px-3 py-2 font-medium bg-gray-50 rounded-lg">
                    <Users size={16} />
                    <span>{filteredClients.length} clientes{!showingAllClients ? ' (últimos 50 en vivo)' : ''}</span>
                    {!showingAllClients && (
                        <button
                            type="button"
                            onClick={() => setShowingAllClients(true)}
                            className="ml-2 text-xs font-bold text-blue-600 hover:text-blue-700 underline"
                        >
                            Cargar todos
                        </button>
                    )}
                </div>
            </div>

            {/* Lista de Clientes (Tabla) */}
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left">
                        <thead className="bg-gray-50 border-b border-gray-100">
                            <tr>
                                <th className="px-6 py-4 text-left text-[10px] font-black text-gray-400 uppercase tracking-widest">Socio / Perfil</th>
                                <th className="px-6 py-4 text-left text-[10px] font-black text-gray-400 uppercase tracking-widest">Contacto</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider">Dirección / Maps</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider text-center">Dispositivo / Push</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider text-center">Actividad / Visitas</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider text-center">Puntos</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider text-center">Dinero a Favor</th>
                                <th className="px-6 py-4 text-xs font-bold text-gray-400 uppercase tracking-wider text-right">Acciones</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {filteredClients.map((client) => (
                                <tr key={client.id} className="hover:bg-gray-50/50 transition-colors group">
                                    <td className="px-6 py-4">
                                        <div className="flex items-center gap-4">
                                            <div className="w-12 h-12 rounded-2xl bg-gray-50 flex-shrink-0 border-2 border-white shadow-sm overflow-hidden flex items-center justify-center text-gray-300">
                                                {client.photoUrl ? (
                                                    <img src={client.photoUrl} alt="Perfil" className="w-full h-full object-cover" />
                                                ) : (
                                                    <User size={24} />
                                                )}
                                            </div>
                                            <div className="flex flex-col gap-0.5">
                                                <div className="flex items-center gap-2">
                                                    <div className="text-sm font-black text-gray-900 group-hover:text-blue-600 transition-colors uppercase tracking-tight line-height-tight">{client.name}</div>
                                                    {client.socioNumber && (
                                                        <span className="bg-blue-50 px-1.5 py-0.5 rounded text-[9px] font-black text-blue-600 border border-blue-100 shadow-sm">#{client.socioNumber}</span>
                                                    )}
                                                    {/* Badge de origen de registro */}
                                                    {(() => {
                                                        const src = client.source || (client as any).metadata?.createdFrom || '';
                                                        if (src === 'pwa') return <span title="Se registró por la App" className="bg-purple-50 px-1.5 py-0.5 rounded text-[9px] font-black text-purple-600 border border-purple-100">📱 App</span>;
                                                        if (src === 'local') return <span title="Registrado en el local" className="bg-emerald-50 px-1.5 py-0.5 rounded text-[9px] font-black text-emerald-600 border border-emerald-100">🏪 Local</span>;
                                                        return null;
                                                    })()}
                                                </div>
                                                <div className="text-[10px] font-bold text-gray-400 flex items-center gap-1.5">
                                                    <span className="bg-gray-50/50 px-1.5 py-0.5 rounded text-gray-400 border border-gray-100 uppercase tracking-tighter">DNI {client.dni}</span>
                                                    {client.registrationDate && (
                                                        <span className="text-[9px] text-gray-300 font-bold flex items-center gap-1">
                                                            <Calendar size={10} />
                                                            Inscrito: {new Date(client.registrationDate?.toDate?.() || client.registrationDate).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                                                        </span>
                                                    )}
                                                </div>
                                                {config?.enablePetModule && client.pets && client.pets.length > 0 && (
                                                    <div className="flex flex-wrap gap-1.5 mt-0.5">
                                                        {client.pets.slice(0, 3).map((pet, idx) => (
                                                            <div key={idx} className="flex items-center gap-1 text-[9px] font-bold text-gray-500 bg-orange-50/50 px-1.5 py-0.5 rounded border border-orange-100">
                                                                <span>{(pet.type || '').toLowerCase().trim() === 'perro' ? '🐶' : (pet.type || '').toLowerCase().trim() === 'gato' ? '🐱' : '🐾'}</span>
                                                                <span className="uppercase">{pet.name}</span>
                                                            </div>
                                                        ))}
                                                        {client.pets.length > 3 && (
                                                            <span className="text-[8px] text-gray-300 font-black">+{client.pets.length - 3}</span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4">
                                        <div className="flex flex-col">
                                            <div className="flex items-center gap-2 text-[10px] text-gray-400 font-bold">
                                                <Phone size={10} className="text-gray-300" />
                                                {client.phone}
                                            </div>
                                            {client.email && (
                                                <div className="flex items-center gap-2 text-[10px] text-gray-400 font-bold mt-1">
                                                    <Mail size={10} className="text-gray-300" />
                                                    {client.email}
                                                </div>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4">
                                        {client.calle ? (
                                            <div className="max-w-[180px]">
                                                <div className="text-sm text-gray-700 font-medium truncate">
                                                    {client.calle} {client.numero} {client.piso ? ` ${client.piso}°${client.depto}` : ''}
                                                </div>
                                                <div className="text-[10px] text-gray-400 truncate">
                                                    {client.localidad}, {client.provincia}
                                                </div>
                                                <a
                                                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${client.calle} ${client.numero}, ${client.localidad}, ${client.provincia}, Argentina`)}`}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-1 text-[10px] text-blue-500 hover:text-blue-700 font-bold mt-1"
                                                >
                                                    <MapPin size={10} /> Ver en Mapa
                                                </a>
                                            </div>
                                        ) : (
                                            <span className="text-gray-300 italic text-xs">Sin dirección</span>
                                        )}
                                    </td>
                                    <td className="px-6 py-4">
                                        <div className="flex justify-center gap-2">
                                            <div className="flex flex-col items-center gap-1" title={client.termsAccepted ? "Términos Aceptados" : "Términos Pendientes"}>
                                                <div className={`p-1.5 rounded-md ${client.termsAccepted ? 'text-blue-600 bg-blue-50' : 'text-gray-300 bg-gray-50'}`}>
                                                    <CheckCircle2 size={14} strokeWidth={3} />
                                                </div>
                                                <span className={`text-[7px] font-black uppercase ${client.termsAccepted ? 'text-blue-500' : 'text-gray-300'}`}>
                                                    {client.termsAccepted ? 'OK' : 'PEND'}
                                                </span>
                                            </div>

                                            <div className="flex flex-col items-center gap-1" title={(() => {
                                                    const hasToken = !!(client.fcmToken || (client.fcmTokens && client.fcmTokens.length > 0));
                                                    const tokenCount = (client.fcmTokens || []).length;
                                                    const s = client.permissions?.notifications?.status;
                                                    if (s === 'granted' && hasToken) return `✅ Push activo (${tokenCount} token${tokenCount !== 1 ? 's' : ''})`;
                                                    if (s === 'granted' && !hasToken) return `⚠️ Permiso concedido pero SIN token FCM. El push fallará. El cliente debe abrir la PWA para registrar el token. Estado FCM: ${client.fcmState || 'desconocido'}`;
                                                    if (s === 'blocked') return '🚫 Cliente bloqueó notificaciones';
                                                    if (s === 'later' || s === 'later_phase1_complete') return '⏳ Cliente eligió recordar después';
                                                    return 'Sin interacción aún';
                                                })()}>
                                                <div className={`p-1.5 rounded-md ${
                                                    (() => {
                                                        const hasToken = !!(client.fcmToken || (client.fcmTokens && client.fcmTokens.length > 0));
                                                        const s = client.permissions?.notifications?.status;
                                                        if (s === 'granted' && hasToken) return 'text-purple-600 bg-purple-50 border border-purple-100 shadow-sm';
                                                        if (s === 'granted' && !hasToken) return 'text-orange-500 bg-orange-50 border border-orange-200 shadow-sm';
                                                        if (s === 'blocked') return 'text-red-400 bg-red-50 border border-red-100';
                                                        return 'text-gray-300 bg-gray-50';
                                                    })()
                                                }`}>
                                                    <AlertCircle size={14} />
                                                </div>
                                                <span className={`text-[7px] font-black uppercase ${
                                                    (() => {
                                                        const hasToken = !!(client.fcmToken || (client.fcmTokens && client.fcmTokens.length > 0));
                                                        const s = client.permissions?.notifications?.status || (client.permissions?.notifications as any)?.mobile_status || (client.permissions?.notifications as any)?.pc_status;
                                                        if (s === 'granted' && hasToken) return 'text-purple-600';
                                                        if (s === 'granted' && !hasToken) return 'text-orange-500';
                                                        if (s === 'blocked') return 'text-red-400';
                                                        return 'text-gray-300';
                                                    })()
                                                }`}>
                                                    {(() => {
                                                        const hasToken = !!(client.fcmToken || (client.fcmTokens && client.fcmTokens.length > 0));
                                                        const s = client.permissions?.notifications?.status || (client.permissions?.notifications as any)?.mobile_status || (client.permissions?.notifications as any)?.pc_status;
                                                        if (s === 'granted' && hasToken) return 'TOKEN✓';
                                                        if (s === 'granted' && !hasToken) return '⚠️ SIN';
                                                        if (s === 'blocked') return 'BLOCK';
                                                        if (s === 'later' || s === 'later_phase1_complete') return 'ESPERA';
                                                        return 'PEND';
                                                    })()}
                                                </span>
                                            </div>

                                            {/* v6.0 - Detalle de Dispositivo y Estrategia */}
                                            <div className="flex flex-col items-center gap-1 border-l border-gray-100 pl-2 ml-1" title={client.deviceContext?.ua || 'UA Desconocido'}>
                                                <div className={`p-1.5 rounded-md text-gray-500 bg-gray-50 flex items-center justify-center font-bold text-[10px]`}>
                                                    {client.deviceContext?.isIOS ? (
                                                        <span className="text-gray-900" title="iPhone/iPad">🍎</span>
                                                    ) : client.deviceContext?.isSamsung ? (
                                                        <span className="text-blue-600" title="Samsung Internet">S</span>
                                                    ) : (
                                                        <span className="text-gray-400" title="Chrome/Otros">C</span>
                                                    )}
                                                </div>
                                                <span className={`text-[7px] font-black uppercase ${client.lastPushResult === 'SUCCESS' ? 'text-green-600' : (client.lastPushResult === 'NO_PROMPT' ? 'text-orange-500' : 'text-gray-400')}`}>
                                                    {client.lastPushResult || 'N/A'}
                                                </span>
                                            </div>

                                            <div className="flex flex-col items-center gap-1">
                                                <button
                                                    onClick={() => {
                                                        if (client.lastLocation) {
                                                            const coords = `${client.lastLocation.lat}, ${client.lastLocation.lng}`;
                                                            navigator.clipboard.writeText(coords);
                                                            toast.success(`Coordenadas copiadas: ${coords}`);
                                                        }
                                                    }}
                                                    title={`Ubicación: ${(client.permissions?.geolocation?.status === 'granted' || (client.permissions?.geolocation as any)?.mobile_status === 'granted' || (client.permissions?.geolocation as any)?.pc_status === 'granted') ? (client.lastLocation ? 'Activa (Con Coordenadas - Clic para copiar)' : 'Permiso concedido pero sin datos aún') : 'Pendiente/Denegado'}`}
                                                    className={`p-1.5 rounded-md transition-all ${((client.permissions?.geolocation?.status === 'granted' || (client.permissions?.geolocation as any)?.mobile_status === 'granted' || (client.permissions?.geolocation as any)?.pc_status === 'granted') && client.lastLocation) ? 'text-green-600 bg-green-50 border border-green-100 shadow-sm hover:scale-110 active:scale-95' : 'text-gray-300 bg-gray-50'}`}
                                                >
                                                    <MapPin size={14} />
                                                </button>
                                                <span className={`text-[7px] font-black uppercase ${client.permissions?.geolocation?.status === 'granted' ? 'text-green-600' : (client.permissions?.geolocation?.status === 'blocked' ? 'text-red-400' : 'text-gray-300')}`}>
                                                    {(() => {
                                                        const s = client.permissions?.geolocation?.status || (client.permissions?.geolocation as any)?.mobile_status || (client.permissions?.geolocation as any)?.pc_status;
                                                        const visits = client.visitCount || 0;
                                                        if (s === 'granted') return 'ACTIVO';
                                                        if (s === 'blocked') return 'BLOCK';
                                                        if (s === 'later' || s === 'later_phase1_complete') return 'ESPERA';
                                                        return visits > 0 ? 'PEND' : 'NUNCA';
                                                    })()}
                                                </span>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 text-center">
                                        <button
                                            onClick={() => { setSelectedClientForHistory(client); setVisitHistoryModalOpen(true); }}
                                            className="hover:bg-blue-50 p-1.5 rounded-lg transition-colors group/visits"
                                            title="Ver historial de aperturas de la App"
                                        >
                                            <div className="text-xs font-bold text-gray-700 group-hover/visits:text-blue-600 transition-colors">{client.visitCount || 0} visitas</div>
                                            <div className="text-[10px] text-gray-400 mt-0.5 flex items-center justify-center gap-1 group-hover/visits:text-blue-500">
                                                {client.lastActive ? (
                                                    `Hoy ${new Date(client.lastActive.toDate ? client.lastActive.toDate() : client.lastActive).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })}`
                                                ) : 'Nunca'}
                                                <Star size={10} className="opacity-0 group-hover/visits:opacity-100" />
                                            </div>
                                        </button>
                                    </td>
                                    <td className="px-6 py-4 text-center">
                                        {(() => {
                                            const todayLocal = TimeService.startOfToday();
                                            const todayStr = todayLocal.toISOString().split('T')[0];
                                            let totalPoints = client.points || 0;
                                            
                                            // 1. Calcular puntos vencidos virtualmente según simulador
                                            let virtualExpired = 0;
                                            if (client.expirationDetails) {
                                                client.expirationDetails.forEach((e: any) => {
                                                    if (!e.date) return;
                                                    // Convertir Firebase Timestamp a Date si es necesario
                                                    const d = e.date.toDate ? e.date.toDate() : new Date(e.date);
                                                    const expStr = d.toISOString().split('T')[0];
                                                    if (expStr < todayStr) virtualExpired += e.points;
                                                });
                                            }
                                            
                                            const realPoints = Math.max(0, totalPoints - virtualExpired);

                                            return (
                                                <>
                                                    {/* SALDO ACTUALIZADO (SMART) */}
                                                    {realPoints > 0 ? (
                                                        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-50 text-blue-700 rounded-full font-black mb-1">
                                                            <History size={14} />
                                                            {realPoints}
                                                        </div>
                                                    ) : (
                                                        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-gray-50 text-gray-400 rounded-full font-black mb-1 opacity-50">
                                                            <History size={14} />
                                                            0
                                                        </div>
                                                    )}

                                                    {/* BADGES: SOLO HOY O FUTUROS (VENCIDOS DESAPARECEN DEL DASH) */}
                                                    {client.expirationDetails && client.expirationDetails.filter((e: any) => {
                                                        if (!e.date || e.points <= 0) return false;
                                                        const d = e.date.toDate ? e.date.toDate() : new Date(e.date);
                                                        return d.toISOString().split('T')[0] >= todayStr;
                                                    }).length > 0 ? (
                                                        <div className="space-y-1 mt-1">
                                                            {client.expirationDetails
                                                                .filter((e: any) => {
                                                                    if (!e.date || e.points <= 0) return false;
                                                                    const d = e.date.toDate ? e.date.toDate() : new Date(e.date);
                                                                    return d.toISOString().split('T')[0] >= todayStr;
                                                                })
                                                                .slice(0, 3)
                                                                .map((exp: any, idx: number) => {
                                                                    const d = exp.date.toDate ? exp.date.toDate() : new Date(exp.date);
                                                                    const expStr = d.toISOString().split('T')[0];
                                                                    const isToday = expStr === todayStr;

                                                                    return (
                                                                        <div
                                                                            key={idx}
                                                                            className={`flex items-center justify-center gap-1 text-[9px] font-bold py-0.5 px-1.5 rounded border ${isToday
                                                                                ? 'text-red-600 bg-red-50 border-red-100 animate-pulse'
                                                                                : 'text-orange-600 bg-orange-50 border-orange-100'
                                                                                }`}
                                                                            title={isToday ? "VENCE HOY" : "Próximo vencimiento"}
                                                                        >
                                                                            <Calendar size={10} />
                                                                            {exp.points} ({d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })})
                                                                        </div>
                                                                    );
                                                                })}
                                                        </div>
                                                    ) : realPoints > 0 ? (
                                                        <div className="text-[9px] text-gray-300 font-bold mt-1">Sin vencimientos</div>
                                                    ) : null}
                                                </>
                                            );
                                        })()}
                                    </td>
                                    <td className="px-6 py-4 text-center">
                                        <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-black ${(client.accumulated_balance || 0) > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-50 text-gray-400 opacity-50'}`}>
                                            <Star size={14} />
                                            ${(client.accumulated_balance || 0).toLocaleString()}
                                        </div>
                                        {client.accumulated_balance_updated_at && (
                                            <div className="text-[8px] text-gray-400 mt-1 font-bold">
                                                Act: {new Date(client.accumulated_balance_updated_at.toDate ? client.accumulated_balance_updated_at.toDate() : client.accumulated_balance_updated_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })}
                                            </div>
                                        )}
                                    </td>
                                    <td className="px-6 py-4 text-right">
                                        <div className="flex flex-col items-end gap-2">
                                            {/* Primary Actions Row */}
                                            {!isReadOnly && (
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        onClick={() => openPointsModal(client)}
                                                        className="px-3 py-1.5 bg-green-600 text-white hover:bg-green-700 rounded-lg transition-all font-bold flex items-center gap-1.5 shadow-sm shadow-green-100 text-xs"
                                                        title="Sumar Puntos"
                                                    >
                                                        <Plus size={14} /> Sumar
                                                    </button>
                                                    <button
                                                        onClick={() => openRedemptionModal(client)}
                                                        className="px-3 py-1.5 bg-blue-600 text-white hover:bg-blue-700 rounded-lg transition-all font-bold flex items-center gap-1.5 shadow-sm shadow-blue-100 text-xs"
                                                        title="Canjear"
                                                    >
                                                        <Gift size={14} /> Canjes
                                                    </button>
                                                </div>
                                            )}
                                            
                                            {/* Functional Icons Row */}
                                            <div className="flex items-center gap-2">
                                                <button
                                                    onClick={() => openHistoryModal(client)}
                                                    className="p-1.5 bg-gray-50 text-gray-500 hover:bg-gray-600 hover:text-white rounded-lg transition-all"
                                                    title="Ver Historial"
                                                >
                                                    <History size={16} />
                                                </button>
                                                {!isReadOnly && (
                                                    <>
                                                        <button
                                                            onClick={() => openEditClientModal(client)}
                                                            className="p-1.5 hover:bg-gray-100 text-gray-400 hover:text-blue-600 rounded-lg transition-all"
                                                            title="Editar"
                                                        >
                                                            <Edit size={16} />
                                                        </button>
                                                        <button
                                                            onClick={() => handleDelete(client.id, client.name)}
                                                            className="p-1.5 hover:bg-red-50 text-gray-400 hover:text-red-600 rounded-lg transition-all"
                                                            title="Eliminar"
                                                        >
                                                            <Trash2 size={16} />
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {filteredClients.length === 0 && (
                        <div className="p-20 text-center text-gray-400">
                            <Users size={48} className="mx-auto mb-4 opacity-20" />
                            <p className="text-lg">No se encontraron clientes</p>
                            <p className="text-sm">Prueba ajustando los términos de búsqueda</p>
                        </div>
                    )}
                </div>
            </div>

            {/* MODAL: CRUD Cliente */}
            {
                isModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fade-in">
                        <div className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
                            <div className="bg-blue-600 p-6 flex justify-between items-center text-white">
                                <div>
                                    <h2 className="text-xl font-bold">{editingId ? 'Editar Cliente' : 'Nuevo Cliente'}</h2>
                                    {!editingId && (
                                        <p className="text-blue-100 text-xs mt-1">
                                            Paso {formStep} de 2: {formStep === 1 ? 'Datos Personales' : 'Dirección y Domicilio'}
                                        </p>
                                    )}
                                    
                                    {/* Piedras Sanitarias (Solo si tiene gatos) */}
                                    {selectedClientForPoints?.pets && selectedClientForPoints.pets.some((p: any) => (p.type || '').toLowerCase().trim() === 'gato') && (
                                        <div className="bg-orange-50/50 p-2.5 rounded-xl border border-orange-100 flex flex-col gap-2 mt-2">
                                            <label className="flex items-center gap-3 cursor-pointer group">
                                                <input 
                                                    type="checkbox"
                                                    className="w-5 h-5 rounded border-orange-300 text-orange-600 focus:ring-orange-500"
                                                    checked={isPetLitterPurchase}
                                                    onChange={e => {
                                                        setIsPetLitterPurchase(e.target.checked);
                                                        if (e.target.checked) {
                                                            const catIds = selectedClientForPoints.pets!.filter((p: any) => (p.type || '').toLowerCase().trim() === 'gato').map((p: any) => p.id);
                                                            setSelectedPetsForLitter(catIds);
                                                        }
                                                    }}
                                                />
                                                <span className="text-sm font-bold text-orange-700">Reposición Piedras 💨</span>
                                            </label>
                                            
                                            {isPetLitterPurchase && selectedClientForPoints.pets.filter((p: any) => (p.type || '').toLowerCase().trim() === 'gato').length > 1 && (
                                                <div className="flex flex-wrap gap-2 pl-8 animate-fade-in">
                                                    {selectedClientForPoints.pets.filter((p: any) => (p.type || '').toLowerCase().trim() === 'gato').map((pet: any) => (
                                                        <label key={pet.id} className="flex items-center gap-1.5 cursor-pointer bg-white border border-orange-100 px-2 py-1 rounded-lg">
                                                            <input
                                                                type="checkbox"
                                                                className="w-3.5 h-3.5 rounded text-orange-500 focus:ring-orange-400"
                                                                checked={selectedPetsForLitter.includes(pet.id)}
                                                                onChange={e => {
                                                                    if (e.target.checked) setSelectedPetsForLitter([...selectedPetsForLitter, pet.id]);
                                                                    else setSelectedPetsForLitter(selectedPetsForLitter.filter((id: string) => id !== pet.id));
                                                                }}
                                                            />
                                                            <span className="text-[10px] font-bold text-gray-600 uppercase">{pet.name}</span>
                                                        </label>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                                <button onClick={closeModal} className="p-2 hover:bg-white/10 rounded-full transition"><X size={20} /></button>
                            </div>

                            <form onSubmit={(e) => {
                                if (!editingId && formStep === 1) {
                                    e.preventDefault();
                                    if (!formData.name || !formData.email || !formData.dni || !formData.phone) {
                                        toast.error("Completá todos los campos obligatorios");
                                        return;
                                    }
                                    setFormStep(2);
                                } else {
                                    handleSave(e);
                                }
                            }} className="p-8 space-y-6 overflow-y-auto">

                                {!editingId && (
                                    <div className="flex justify-center gap-3 mb-4">
                                        <div className={`h-2 w-16 rounded-full transition-all ${formStep === 1 ? 'bg-blue-600' : 'bg-blue-100'}`}></div>
                                        <div className={`h-2 w-16 rounded-full transition-all ${formStep === 2 ? 'bg-blue-600' : 'bg-blue-100'}`}></div>
                                    </div>
                                )}

                                {(editingId || formStep === 1) && (
                                    <div className="animate-fade-in">
                                        <div className="flex shrink-0 gap-6">
                                            {/* Photo (ReadOnly for Admin) */}
                                            <div className="w-24 h-24 rounded-3xl bg-gray-50 flex-shrink-0 border-2 border-white shadow-lg overflow-hidden flex items-center justify-center text-gray-300">
                                                {formData.photoUrl ? (
                                                    <img src={formData.photoUrl as string} alt="Perfil" className="w-full h-full object-cover" />
                                                ) : (
                                                    <Camera size={40} />
                                                )}
                                            </div>

                                            <div className="flex-1 space-y-4">
                                                <div className="grid grid-cols-2 gap-4">
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Nombre Completo</label>
                                                        <div className="relative">
                                                            <Users className="absolute left-3 top-3 text-gray-300" size={16} />
                                                            <input
                                                                type="text"
                                                                className="w-full bg-gray-50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all"
                                                                placeholder="Juan Pérez"
                                                                value={formData.name}
                                                                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                                                required
                                                            />
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Email</label>
                                                        <div className="relative">
                                                            <Mail className="absolute left-3 top-3 text-gray-300" size={16} />
                                                            <input
                                                                type="email"
                                                                className="w-full bg-gray-50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all"
                                                                placeholder="juan@email.com"
                                                                value={formData.email}
                                                                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                                                                required
                                                            />
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-2 gap-4">
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">DNI (Usuario y Clave)</label>
                                                        <div className="relative">
                                                            <User className="absolute left-3 top-3 text-gray-300" size={16} />
                                                            <input
                                                                type="text"
                                                                className="w-full bg-gray-50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all"
                                                                placeholder="30123456"
                                                                value={formData.dni}
                                                                onChange={(e) => setFormData({ ...formData, dni: e.target.value.replace(/\D/g, '') })}
                                                                required
                                                            />
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Teléfono</label>
                                                        <div className="relative">
                                                            <Phone className="absolute left-3 top-3 text-gray-300" size={16} />
                                                            <input
                                                                type="text"
                                                                className="w-full bg-gray-50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all"
                                                                placeholder="1144556677"
                                                                value={formData.phone}
                                                                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                                                                required
                                                            />
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-2 gap-4">
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Fecha de Nacimiento</label>
                                                        <div className="relative">
                                                            <Calendar className="absolute left-3 top-3 text-gray-300" size={16} />
                                                            <input
                                                                type="date"
                                                                className="w-full bg-gray-50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all text-gray-600"
                                                                value={formData.birthDate}
                                                                onChange={(e) => setFormData({ ...formData, birthDate: e.target.value })}
                                                                max={TimeService.now().toISOString().split('T')[0]}
                                                            />
                                                        </div>
                                                    </div>
                                                    {editingId && formData.registrationDate && (
                                                        <div>
                                                            <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Fecha de Inscripción</label>
                                                            <div className="relative">
                                                                <Clock className="absolute left-3 top-3 text-gray-300" size={16} />
                                                                <input
                                                                    type="text"
                                                                    readOnly
                                                                    className="w-full bg-gray-100/50 pl-10 pr-4 py-2.5 rounded-xl border border-transparent outline-none text-sm font-bold text-gray-500 cursor-not-allowed"
                                                                    value={new Date(formData.registrationDate?.toDate?.() || formData.registrationDate).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                                                />
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>

                                                <div className="pt-2">
                                                    <label className="flex items-center gap-3 cursor-pointer p-3 bg-blue-50/50 rounded-xl border border-blue-100 hover:bg-blue-50 transition shadow-sm">
                                                        <input
                                                            type="checkbox"
                                                            checked={formData.isTestUser}
                                                            onChange={(e) => setFormData({ ...formData, isTestUser: e.target.checked })}
                                                            className="w-5 h-5 rounded border-blue-300 text-blue-600 focus:ring-blue-500"
                                                        />
                                                        <div className="flex flex-col">
                                                            <span className="text-sm font-black text-blue-700 flex items-center gap-2">
                                                                <Zap size={14} className="animate-pulse" /> USUARIO TESTER
                                                            </span>
                                                            <span className="text-[10px] text-blue-500 font-bold">Habilita panel de diagnóstico FCM en el celular.</span>
                                                        </div>
                                                    </label>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {(editingId || formStep === 2) && (
                                    <div className="animate-fade-in space-y-6">
                                        <hr className="border-gray-100" />
                                        <h3 className="font-bold text-gray-800 flex items-center gap-2"><MapPin size={16} /> Ubicación</h3>

                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Provincia</label>
                                                <select
                                                    className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold"
                                                    value={formData.provincia}
                                                    onChange={(e) => setFormData({ ...formData, provincia: e.target.value, partido: '', localidad: '' })}
                                                >
                                                    <option value="">Provincia</option>
                                                    {Object.keys(ARGENTINA_LOCATIONS).map(p => <option key={p} value={p}>{p}</option>)}
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Partido</label>
                                                <select
                                                    className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold disabled:opacity-50"
                                                    value={formData.partido}
                                                    disabled={!formData.provincia}
                                                    onChange={(e) => setFormData({ ...formData, partido: e.target.value, localidad: '' })}
                                                >
                                                    <option value="">Partido</option>
                                                    {formData.provincia && Object.keys((ARGENTINA_LOCATIONS as any)[formData.provincia] || {}).map(p => <option key={p} value={p}>{p}</option>)}
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Localidad</label>
                                                <select
                                                    className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold disabled:opacity-50"
                                                    value={formData.localidad}
                                                    disabled={!formData.partido}
                                                    onChange={(e) => setFormData({ ...formData, localidad: e.target.value })}
                                                >
                                                    <option value="">Localidad</option>
                                                    {formData.provincia && formData.partido && ((ARGENTINA_LOCATIONS as any)[formData.provincia][formData.partido] || []).map((l: string) => <option key={l} value={l}>{l}</option>)}
                                                </select>
                                            </div>
                                        </div>

                                            <div className="grid grid-cols-4 gap-4">
                                                <div className="col-span-1">
                                                    <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Calle</label>
                                                    <input
                                                        type="text"
                                                        className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold transition-all"
                                                        placeholder="Ej: Av. Santa Fe"
                                                        value={formData.calle}
                                                        onChange={e => setFormData({ ...formData, calle: e.target.value })}
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Nro</label>
                                                    <input
                                                        type="text"
                                                        className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold text-center transition-all"
                                                        placeholder="1234"
                                                        value={formData.numero}
                                                        onChange={e => setFormData({ ...formData, numero: e.target.value })}
                                                    />
                                                </div>
                                                <div className="grid grid-cols-2 gap-1">
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Piso</label>
                                                        <input
                                                            type="text"
                                                            className="w-full bg-gray-50 px-2 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold text-center"
                                                            placeholder="2"
                                                            value={formData.piso}
                                                            onChange={e => setFormData({ ...formData, piso: e.target.value })}
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">Dpto</label>
                                                        <input
                                                            type="text"
                                                            className="w-full bg-gray-50 px-2 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold text-center"
                                                            placeholder="A"
                                                            value={formData.depto}
                                                            onChange={e => setFormData({ ...formData, depto: e.target.value })}
                                                        />
                                                    </div>
                                                </div>
                                                <div>
                                                    <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5 ml-1">CP</label>
                                                    <input
                                                        type="text"
                                                        className="w-full bg-gray-50 px-4 py-2.5 rounded-xl border border-transparent focus:bg-white focus:border-purple-200 outline-none text-sm font-bold text-center transition-all"
                                                        placeholder="1425"
                                                        value={formData.cp}
                                                        onChange={e => setFormData({ ...formData, cp: e.target.value })}
                                                    />
                                                </div>
                                            </div>
                                    </div>
                                )}

                                {/* SECCION MASCOTAS (Módulo Petshop) */}
                                {config?.enablePetModule && (editingId || formStep === 2) && (
                                    <div className="animate-fade-in space-y-4 pt-6 border-t border-gray-100">
                                        <h3 className="font-bold text-gray-800 flex items-center gap-2"><span>🐾</span> Mis Mascotas</h3>
                                        
                                        <div className="space-y-4">
                                            {formData.pets.map((pet: any, idx: number) => (
                                                <div key={idx} className="p-4 bg-orange-50/50 rounded-2xl border border-orange-100 relative group animate-fade-in flex gap-4">
                                                    {/* Pet Photo */}
                                                    <div className="w-16 h-16 rounded-xl bg-white border border-orange-100 flex-shrink-0 flex items-center justify-center text-orange-200 overflow-hidden shadow-sm">
                                                        {pet.photoUrl ? (
                                                            <img src={pet.photoUrl} alt={pet.name} className="w-full h-full object-cover" />
                                                        ) : (
                                                            <span className="text-2xl">{(pet.type || '').toLowerCase().trim() === 'perro' ? '🐶' : (pet.type || '').toLowerCase().trim() === 'gato' ? '🐱' : '🐾'}</span>
                                                        )}
                                                    </div>
                                                    
                                                    <div className="flex-1">
                                                        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                                                            <div className="col-span-1">
                                                                <label className="block text-[10px] font-bold text-orange-700 uppercase mb-1">Nombre</label>
                                                                <input 
                                                                    type="text"
                                                                    value={pet.name}
                                                                    onChange={e => {
                                                                        const newPets = [...formData.pets];
                                                                        newPets[idx].name = e.target.value;
                                                                        setFormData({ ...formData, pets: newPets });
                                                                    }}
                                                                    className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200"
                                                                    placeholder="Ej: Firulais"
                                                                />
                                                            </div>
                                                            <div className="col-span-1">
                                                                <label className="block text-[10px] font-bold text-orange-700 uppercase mb-1">Tipo</label>
                                                                <select
                                                                    value={pet.type || 'perro'}
                                                                    onChange={e => {
                                                                        const newPets = [...formData.pets];
                                                                        newPets[idx].type = e.target.value as any;
                                                                        setFormData({ ...formData, pets: newPets });
                                                                    }}
                                                                    className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200"
                                                                >
                                                                    <option value="perro">🐶 Perro</option>
                                                                    <option value="gato">🐱 Gato</option>
                                                                    <option value="otro">🐾 Otro</option>
                                                                </select>
                                                            </div>
                                                            <div className="col-span-1">
                                                                <label className="block text-[10px] font-bold text-orange-700 uppercase mb-1">Raza</label>
                                                                {(pet.breed && !(pet.type === 'gato' ? CAT_BREEDS : pet.type === 'perro' ? DOG_BREEDS : PET_BREEDS).includes(pet.breed)) ? (
                                                                    <div className="relative">
                                                                        <input 
                                                                            type="text"
                                                                            value={pet.breed}
                                                                            onChange={e => {
                                                                                const newPets = [...formData.pets];
                                                                                newPets[idx].breed = e.target.value;
                                                                                setFormData({ ...formData, pets: newPets });
                                                                            }}
                                                                            className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200"
                                                                            placeholder="Escribe la raza..."
                                                                            autoFocus
                                                                        />
                                                                        <button 
                                                                            type="button"
                                                                            onClick={() => {
                                                                                const newPets = [...formData.pets];
                                                                                newPets[idx].breed = '';
                                                                                setFormData({ ...formData, pets: newPets });
                                                                            }}
                                                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-orange-600 uppercase"
                                                                        >
                                                                            Lista
                                                                        </button>
                                                                    </div>
                                                                ) : (
                                                                    <select
                                                                        value={(pet.type === 'gato' ? CAT_BREEDS : pet.type === 'perro' ? DOG_BREEDS : PET_BREEDS).includes(pet.breed || '') ? (pet.breed || '') : 'Otro'}
                                                                        onChange={e => {
                                                                            const newPets = [...formData.pets];
                                                                            newPets[idx].breed = e.target.value === 'Otro' ? ' ' : e.target.value;
                                                                            setFormData({ ...formData, pets: newPets });
                                                                        }}
                                                                        className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200 cursor-pointer"
                                                                    >
                                                                        <option value="" disabled>Seleccione Raza</option>
                                                                        {(pet.type === 'gato' ? CAT_BREEDS : pet.type === 'perro' ? DOG_BREEDS : PET_BREEDS).map(b => (
                                                                            <option key={b} value={b}>{b}</option>
                                                                        ))}
                                                                        <option value="Otro">✎ Otro (Escribir...)</option>
                                                                    </select>
                                                                )}
                                                            </div>
                                                            <div className="col-span-1">
                                                                <label className="block text-[10px] font-bold text-orange-700 uppercase mb-1">Marca Alimento</label>
                                                                {(pet.foodBrand && !PET_BRANDS.includes(pet.foodBrand)) ? (
                                                                    <div className="relative">
                                                                        <input 
                                                                            type="text"
                                                                            value={pet.foodBrand || pet.brand || ''}
                                                                            onChange={e => {
                                                                                const newPets = [...formData.pets];
                                                                                newPets[idx].foodBrand = e.target.value;
                                                                                setFormData({ ...formData, pets: newPets });
                                                                            }}
                                                                            className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200"
                                                                            placeholder="Escribe la marca..."
                                                                            autoFocus
                                                                        />
                                                                        <button 
                                                                            type="button"
                                                                            onClick={() => {
                                                                                const newPets = [...formData.pets];
                                                                                newPets[idx].foodBrand = '';
                                                                                setFormData({ ...formData, pets: newPets });
                                                                            }}
                                                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-orange-600 uppercase"
                                                                        >
                                                                            Lista
                                                                        </button>
                                                                    </div>
                                                                ) : (
                                                                    <select
                                                                        value={PET_BRANDS.includes(pet.foodBrand || pet.brand || '') ? (pet.foodBrand || pet.brand || '') : 'Otro'}
                                                                        onChange={e => {
                                                                            const newPets = [...formData.pets];
                                                                            newPets[idx].foodBrand = e.target.value === 'Otro' ? ' ' : e.target.value;
                                                                            setFormData({ ...formData, pets: newPets });
                                                                        }}
                                                                        className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200 cursor-pointer"
                                                                    >
                                                                        <option value="" disabled>Seleccione Alimento</option>
                                                                        {PET_BRANDS.map(b => (
                                                                            <option key={b} value={b}>{b}</option>
                                                                        ))}
                                                                        <option value="Otro">✎ Otro (Escribir...)</option>
                                                                    </select>
                                                                )}
                                                            </div>
                                                            <div>
                                                                <label className="block text-[10px] font-bold text-orange-700 uppercase mb-1">Frecuencia (Días)</label>
                                                                <input 
                                                                    type="number"
                                                                    value={pet.frequencyDays || 30}
                                                                    onChange={e => {
                                                                        const newPets = [...formData.pets];
                                                                    newPets[idx].frequencyDays = Math.max(1, parseInt(e.target.value) || 30);
                                                                    setFormData({ ...formData, pets: newPets });
                                                                }}
                                                                className="w-full p-2 bg-white rounded-lg border border-orange-100 text-sm font-bold outline-none focus:ring-2 focus:ring-orange-200"
                                                                min="1"
                                                            />
                                                            <div className="flex items-center gap-2 mt-2">
                                                                <input 
                                                                    type="checkbox" 
                                                                    checked={pet.enableFoodAlerts ?? true}
                                                                    onChange={(e) => {
                                                                        const newPets = [...formData.pets];
                                                                        newPets[idx].enableFoodAlerts = e.target.checked;
                                                                        setFormData({ ...formData, pets: newPets });
                                                                    }}
                                                                    className="w-3.5 h-3.5 rounded border-gray-300 text-orange-600 focus:ring-orange-500"
                                                                />
                                                                <label className="text-[10px] text-gray-500 font-medium">Recibir alertas de alimento</label>
                                                            </div>
                                                            </div>

                                                            {/* Información de Ciclo Real */}
                                                            <div className="col-span-2 bg-orange-100/50 border border-orange-200 rounded-xl p-3 flex flex-col gap-1">
                                                                <div className="flex justify-between items-center">
                                                                    <span className="text-[9px] font-black text-orange-800 uppercase">Última Compra:</span>
                                                                    <span className="text-xs font-bold text-orange-900">{pet.lastPurchaseDate ? (typeof pet.lastPurchaseDate === 'string' ? pet.lastPurchaseDate : (pet.lastPurchaseDate.toDate ? pet.lastPurchaseDate.toDate().toLocaleDateString() : 'N/A')) : 'Sin registros'}</span>
                                                                </div>
                                                                {pet.lastPurchaseDate && (
                                                                    <div className="flex justify-between items-center">
                                                                        <span className="text-[9px] font-black text-orange-800 uppercase">Fin de Alimento Estimado:</span>
                                                                        <span className="text-xs font-bold text-orange-600 underline">
                                                                            {(() => {
                                                                                if (!pet.lastPurchaseDate) return '-';
                                                                                const last = pet.lastPurchaseDate instanceof Date ? pet.lastPurchaseDate : (pet.lastPurchaseDate.toDate ? pet.lastPurchaseDate.toDate() : new Date(pet.lastPurchaseDate));
                                                                                const next = new Date(last);
                                                                                next.setDate(next.getDate() + (pet.frequencyDays || 0));
                                                                                return next.toLocaleDateString();
                                                                            })()}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                            
                                                            {/* BLOQUE PIEDRAS (Solo Gatos) */}
                                                            {pet.type === 'gato' && (
                                                                <div className="col-span-2 mt-2 pt-2 border-t border-orange-100/50">
                                                                    <div className="grid grid-cols-2 gap-4">
                                                                        <div className="col-span-2 bg-gray-50 border border-gray-200 rounded-xl p-3 flex flex-col gap-2">
                                                                            <h4 className="text-[10px] font-black text-gray-700 uppercase flex items-center gap-1">
                                                                                <span className="text-sm">💨</span> Configuración de Piedras Sanitarias
                                                                            </h4>
                                                                            <div>
                                                                                <label className="block text-[10px] font-bold text-gray-700 uppercase mb-1">Frecuencia Piedras (Días)</label>
                                                                                <input 
                                                                                    type="number"
                                                                                    value={pet.litterFrequencyDays || 15}
                                                                                    onChange={e => {
                                                                                        const newPets = [...formData.pets];
                                                                                    newPets[idx].litterFrequencyDays = Math.max(1, parseInt(e.target.value) || 15);
                                                                                    setFormData({ ...formData, pets: newPets });
                                                                                }}
                                                                                className="w-full p-2 bg-white rounded-lg border border-gray-300 text-sm font-bold outline-none focus:ring-2 focus:ring-gray-400"
                                                                                min="1"
                                                                            />
                                                                            <div className="flex items-center gap-2 mt-2">
                                                                                <input 
                                                                                    type="checkbox" 
                                                                                    checked={pet.enableLitterAlerts ?? true}
                                                                                    onChange={(e) => {
                                                                                        const newPets = [...formData.pets];
                                                                                        newPets[idx].enableLitterAlerts = e.target.checked;
                                                                                        setFormData({ ...formData, pets: newPets });
                                                                                    }}
                                                                                    className="w-3.5 h-3.5 rounded border-gray-300 text-orange-600 focus:ring-orange-500"
                                                                                />
                                                                                <label className="text-[10px] text-gray-500 font-medium">Recibir alertas de piedras</label>
                                                                            </div>
                                                                            </div>
                                                                            <div className="flex justify-between items-center mt-1">
                                                                                <span className="text-[9px] font-black text-gray-600 uppercase">Última Compra:</span>
                                                                                <span className="text-xs font-bold text-gray-800">{pet.lastLitterPurchaseDate ? (typeof pet.lastLitterPurchaseDate === 'string' ? pet.lastLitterPurchaseDate : (pet.lastLitterPurchaseDate.toDate ? pet.lastLitterPurchaseDate.toDate().toLocaleDateString() : 'N/A')) : 'Sin registros'}</span>
                                                                            </div>
                                                                            {pet.lastLitterPurchaseDate && (
                                                                                <div className="flex justify-between items-center">
                                                                                    <span className="text-[9px] font-black text-gray-600 uppercase">Fin de Piedras Estimado:</span>
                                                                                    <span className="text-xs font-bold text-gray-800 underline">
                                                                                        {(() => {
                                                                                            if (!pet.lastLitterPurchaseDate) return '-';
                                                                                              const last = pet.lastLitterPurchaseDate instanceof Date ? pet.lastLitterPurchaseDate : (pet.lastLitterPurchaseDate.toDate ? pet.lastLitterPurchaseDate.toDate() : new Date(pet.lastLitterPurchaseDate));
                                                                                            const next = new Date(last);
                                                                                            next.setDate(next.getDate() + (pet.litterFrequencyDays || 0));
                                                                                            return next.toLocaleDateString();
                                                                                        })()}
                                                                                    </span>
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            )}

                                                            <div className="col-span-2 mt-2 flex justify-between items-center pt-2 border-t border-orange-100/50">
                                                                <label className="flex items-center gap-2 cursor-pointer group">
                                                                    <input 
                                                                        type="checkbox"
                                                                        checked={pet.receiveAlerts !== false}
                                                                        onChange={e => {
                                                                            const newPets = [...formData.pets];
                                                                            newPets[idx].receiveAlerts = e.target.checked;
                                                                            setFormData({ ...formData, pets: newPets });
                                                                        }}
                                                                        className="w-4 h-4 rounded border-orange-300 text-orange-600 focus:ring-orange-500"
                                                                    />
                                                                    <span className="text-[10px] font-bold text-orange-600 uppercase group-hover:text-orange-800 transition-colors">Activar Avisos de Alimento</span>
                                                                </label>

                                                                <button 
                                                                    type="button"
                                                                    onClick={() => {
                                                                        const newPets = [...formData.pets];
                                                                        newPets.splice(idx, 1);
                                                                        setFormData({ ...formData, pets: newPets });
                                                                    }}
                                                                    className="text-red-400 hover:text-red-600 text-[10px] font-black uppercase flex items-center gap-1 px-2 py-1 hover:bg-red-50 rounded-lg transition-all"
                                                                >
                                                                    <Trash2 size={12} /> Eliminar Mascota
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                            
                                            <button 
                                                type="button"
                                                onClick={() => setFormData({ 
                                                    ...formData, 
                                                    pets: [...formData.pets, { id: Math.random().toString(36).substr(2, 9), name: '', type: 'perro', breed: '', age: '', foodBrand: '', receiveAlerts: true, enableFoodAlerts: true, enableLitterAlerts: true, frequencyDays: 30, litterFrequencyDays: 15, createdAt: new Date() }] 
                                                })}
                                                className="w-full py-3 border-2 border-dashed border-orange-200 rounded-2xl text-orange-600 font-bold text-sm hover:bg-orange-50 hover:border-orange-300 transition-all flex items-center justify-center gap-2"
                                            >
                                                <Plus size={16} /> Agregar Mascota
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {!editingId && formStep === 2 && (
                                    <div className="space-y-3">
                                            {(config?.welcomePoints || 0) > 0 && config?.enableWelcomeBonus !== false && (
                                                <label className="flex items-center gap-3 cursor-pointer p-2 hover:bg-orange-100/50 rounded-lg transition">
                                                    <input
                                                        type="checkbox"
                                                        checked={applyWelcomeBonus}
                                                        onChange={e => setApplyWelcomeBonus(e.target.checked)}
                                                        className="w-5 h-5 rounded border-orange-300 text-orange-600 focus:ring-orange-500"
                                                    />
                                                    <span className="text-sm font-bold text-gray-700">
                                                        Sumar {config.welcomePoints} pts por Registro Inicial
                                                    </span>
                                                </label>
                                            )}

                                            {(config?.pointsForAddress || 0) > 0 && config?.enableAddressBonus !== false && (
                                                <label className="flex items-center gap-3 cursor-pointer p-2 hover:bg-orange-100/50 rounded-lg transition">
                                                    <input
                                                        type="checkbox"
                                                        checked={applyAddressBonus}
                                                        onChange={e => setApplyAddressBonus(e.target.checked)}
                                                        className="w-5 h-5 rounded border-orange-300 text-orange-600 focus:ring-orange-500"
                                                    />
                                                    <span className="text-sm font-bold text-gray-700">
                                                        Sumar {config.pointsForAddress} pts por Domicilio Completo
                                                    </span>
                                                </label>
                                            )}

                                            <label className="flex items-center gap-3 cursor-pointer p-2 hover:bg-green-50 rounded-lg transition border border-transparent hover:border-green-100">
                                                <input
                                                    type="checkbox"
                                                    checked={sendWelcomeWa}
                                                    onChange={e => setSendWelcomeWa(e.target.checked)}
                                                    className="w-5 h-5 rounded border-green-300 text-green-600 focus:ring-green-500"
                                                />
                                                <div className="flex flex-col">
                                                    <span className="text-sm font-bold text-green-800">
                                                        Enviar WhatsApp de Bienvenida
                                                    </span>
                                                    <span className="text-[10px] text-green-600">Abre una pestaña de WhatsApp Web al finalizar.</span>
                                                </div>
                                            </label>

                                            <label className="flex items-center gap-3 cursor-pointer p-2 hover:bg-blue-50 rounded-lg transition border border-transparent hover:border-blue-100">
                                                <input
                                                    type="checkbox"
                                                    checked={sendEmailNotification}
                                                    onChange={e => setSendEmailNotification(e.target.checked)}
                                                    className="w-5 h-5 rounded border-blue-300 text-blue-600 focus:ring-blue-500"
                                                />
                                                <div className="flex flex-col">
                                                    <span className="text-sm font-bold text-blue-800">
                                                        Enviar Email de Bienvenida
                                                    </span>
                                                    <span className="text-[10px] text-blue-600">Envía el correo oficial con los puntos de regalo.</span>
                                                </div>
                                            </label>
                                        </div>
                                    )}


                                <div className="mt-8 flex justify-end gap-3 pt-6 border-t border-gray-50">
                                    {formStep === 2 && !editingId && (
                                        <button
                                            type="button"
                                            onClick={() => setFormStep(1)}
                                            className="px-8 py-3 rounded-xl font-bold text-gray-500 hover:bg-gray-50 transition border border-gray-100"
                                            disabled={actionLoading}
                                        >
                                            Atrás
                                        </button>
                                    )}
                                    <button type="button" onClick={closeModal} className="px-8 py-3 rounded-xl font-bold text-gray-500 hover:bg-gray-50 transition" disabled={actionLoading}>Cancelar</button>
                                    <button
                                        type="submit"
                                        disabled={actionLoading}
                                        className="px-10 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition shadow-lg shadow-blue-100 disabled:opacity-50 flex items-center justify-center min-w-[180px] gap-2"
                                    >
                                        {actionLoading ? (
                                            <>
                                                <RefreshCw className="animate-spin" size={18} />
                                                {editingId ? 'Guardando...' : 'Registrando...'}
                                            </>
                                        ) : (!editingId && formStep === 1 ? (
                                            <>Siguiente <ArrowRight size={18} /></>
                                        ) : (
                                            editingId ? 'Guardar Cambios' : 'Finalizar Registro'
                                        ))}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )
            }

            {/* MODAL: Asignar Puntos */}
            {
                pointsModalOpen && selectedClientForPoints && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fade-in">
                        <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl overflow-hidden">
                            <div className="bg-green-600 p-6 flex justify-between items-center text-white">
                                <div>
                                    <h2 className="text-xl font-bold">Sumar Puntos</h2>
                                    <p className="text-green-100 text-xs">{selectedClientForPoints.name}</p>
                                    {config?.enablePetModule && selectedClientForPoints.pets && selectedClientForPoints.pets.length > 0 && (
                                        <div className="flex flex-wrap gap-1 mt-2">
                                            {selectedClientForPoints.pets.map((p, i) => (
                                                <div key={i} className="bg-white/20 px-2 py-1 rounded-lg flex items-center gap-1.5 border border-white/20">
                                                    <span className="text-[10px]">🐾</span>
                                                    <span className="text-[10px] font-bold uppercase">{p.name}</span>
                                                    <span className="text-[9px] opacity-70">({p.foodBrand})</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <button onClick={closePointsModal} className="p-2 hover:bg-white/10 rounded-full transition"><X size={20} /></button>
                            </div>
                            <form onSubmit={handleAssignPoints} className="p-8 space-y-6">
                                <div className="flex gap-4 p-1 bg-gray-50 rounded-xl mb-4">
                                    <button type="button" onClick={() => setPointsData({ ...pointsData, isPesos: true })} className={`flex-1 py-2 rounded-lg font-bold text-sm transition ${pointsData.isPesos ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}>Por Monto ($)</button>
                                    <button type="button" onClick={() => setPointsData({ ...pointsData, isPesos: false })} className={`flex-1 py-2 rounded-lg font-bold text-sm transition ${!pointsData.isPesos ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}>Puntos Directos</button>
                                </div>

                                <div>
                                    <label className="block text-sm font-bold text-gray-700 mb-2">{pointsData.isPesos ? 'Monto de la Compra ($)' : 'Cantidad de Puntos'}</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">{pointsData.isPesos ? '$' : 'pts'}</span>
                                        <input
                                            type="number"
                                            required
                                            autoFocus
                                            className="w-full pl-10 pr-4 py-4 rounded-xl border border-gray-200 text-2xl font-black focus:ring-2 focus:ring-green-100 outline-none"
                                            value={pointsData.amount}
                                            onChange={e => setPointsData({ ...pointsData, amount: e.target.value })}
                                        />
                                    </div>
                                    {/* PV PREVIEW */}
                                    <div className="mt-2 ml-2">
                                        {pointsData.isPesos && (selectedClientForPoints.accumulated_balance || 0) > 0 && (
                                            <p className="text-[10px] text-emerald-600 font-black uppercase tracking-tighter mb-1 animate-pulse">
                                                ★ Incluye ${(selectedClientForPoints.accumulated_balance || 0).toLocaleString()} de Puntos a Favor previos
                                            </p>
                                        )}
                                        {(() => {
                                            const val = parseFloat(pointsData.amount);
                                            if (isNaN(val) || val <= 0) return <span className="text-[11px] text-gray-400 font-medium italic">Ingresa un monto para ver los puntos</span>;

                                            // --- PUNTO BASE ---
                                            let ptsBase = 0;
                                            if (pointsData.isPesos) {
                                                const curAcc = selectedClientForPoints.accumulated_balance || 0;
                                                const total = val + curAcc;
                                                const ratio = config?.pointsPerPeso || 1;
                                                ptsBase = Math.floor((total / 100) * ratio);
                                            } else {
                                                ptsBase = Math.floor(val);
                                            }

                                            const ptsAfterPromo = ptsBase;

                                            let bonus = 0;
                                            if (applyPromotions) {
                                                availablePromotions.filter(p => selectedPromos.includes(p.id)).forEach(b => {
                                                    const isFlash = b.isFlash;
                                                    const rType = isFlash ? (b.flashRewardType || b.rewardType) : b.rewardType;
                                                    const rValue = isFlash ? (b.flashRewardValue ?? b.rewardValue) : b.rewardValue;

                                                    if (rType === 'MULTIPLIER') bonus += Math.floor(ptsAfterPromo * (rValue - 1));
                                                    else bonus += (rValue || 0);
                                                });
                                            }
                                            const totalFinal = ptsAfterPromo + bonus;
                                            return (
                                                <div className="animate-fade-in space-y-1">
                                                    <span className="text-xs text-gray-500 font-bold flex items-center gap-1.5 ">
                                                        ✨ Se asignarán: <strong className="text-green-600 font-black">{totalFinal} puntos</strong>
                                                    </span>
                                                    {bonus > 0 && (
                                                        <div className="text-[10px] text-blue-500 font-medium italic">
                                                            + Bonus extra: {bonus} pts
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                    </div>
                                </div>



                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-sm font-bold text-gray-700 mb-2">Concepto / Motivo</label>
                                        <input
                                            type="text"
                                            className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-green-100 outline-none"
                                            value={pointsData.concept}
                                            onChange={e => setPointsData({ ...pointsData, concept: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-gray-700 mb-2">Fecha de Compra</label>
                                        <input
                                            type="date"
                                            className="w-full p-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-green-100 outline-none"
                                            value={pointsData.purchaseDate}
                                            onChange={e => setPointsData({ ...pointsData, purchaseDate: e.target.value })}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-3 p-4 bg-gray-50 rounded-2xl">
                                    <label className="flex items-center gap-3 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            className="w-5 h-5 rounded border-gray-300 text-green-600 focus:ring-green-500"
                                            checked={applyPromotions}
                                            onChange={e => setApplyPromotions(e.target.checked)}
                                        />
                                        <span className="text-sm font-medium text-gray-700">Aplicar Promociones / Bonus</span>
                                    </label>

                                    {applyPromotions && availablePromotions.length > 0 && (
                                        <div className="mt-2 pl-8 space-y-2 border-l-2 border-green-100 ml-2 animate-fade-in">
                                            {availablePromotions.map(promo => (
                                                <label key={promo.id} className="flex items-center gap-2 cursor-pointer group">
                                                    <input
                                                        type="checkbox"
                                                        className="w-4 h-4 rounded border-gray-300 text-green-500 focus:ring-green-400"
                                                        checked={selectedPromos.includes(promo.id)}
                                                        onChange={e => {
                                                            if (e.target.checked) setSelectedPromos([...selectedPromos, promo.id]);
                                                            else setSelectedPromos(selectedPromos.filter(id => id !== promo.id));
                                                        }}
                                                    />
                                                    <div className="flex flex-col">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="text-[10px] font-bold text-gray-700 uppercase group-hover:text-green-600 transition">
                                                                {promo.name || promo.title}
                                                            </span>
                                                            {(() => {
                                                                if (!promo.startTime && !promo.endTime) return null;
                                                                const now = TimeService.now();
                                                                const curHHmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                                                                const isExpiredToday = promo.endTime && promo.endTime < curHHmm;
                                                                const isActiveNow = !isExpiredToday;

                                                                return (
                                                                    <PointsTimer endTime={promo.endTime} graceMins={promo.flashGraceMins} />
                                                                );
                                                            })()}
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-[9px] text-gray-400 font-bold">
                                                                {(() => {
                                                                    const isFlash = promo.isFlash;
                                                                    const rType = isFlash ? (promo.flashRewardType || promo.rewardType) : promo.rewardType;
                                                                    const rValue = isFlash ? (promo.flashRewardValue ?? promo.rewardValue) : promo.rewardValue;
                                                                    const rText = isFlash ? (promo.flashRewardText || promo.rewardText) : promo.rewardText;

                                                                    if (rType === 'MULTIPLIER') return `Multiplicador x${rValue}`;
                                                                    if (rType === 'FIXED') return `Bonus +${rValue} pts`;
                                                                    if (rType === 'TEXT') return rText || 'Beneficio Especial';
                                                                    return isFlash ? '⚡ Informativa / Flash' : 'Informativa';
                                                                })()}
                                                            </span>
                                                            {(promo.startTime || promo.endTime) && (
                                                                <span className="text-[9px] text-purple-400 font-black">
                                                                    ⏰ {promo.startTime || '00:00'} a {promo.endTime || '23:59'} hs
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </label>
                                            ))}
                                        </div>
                                    )}

                                    <label className="flex items-center gap-3 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            className="w-5 h-5 rounded border-gray-300 text-green-600 focus:ring-green-500"
                                            checked={notifyWhatsapp}
                                            onChange={e => setNotifyWhatsapp(e.target.checked)}
                                        />
                                        <span className="text-sm font-medium text-gray-700">Notificar por WhatsApp</span>
                                    </label>

                                    
                                    {/* SECCION PETSHOP: Listado de mascotas estilo Extension */}
                                    {config?.enablePetModule && selectedClientForPoints.pets && selectedClientForPoints.pets.length > 0 && (
                                        <div className="mt-4 pt-4 border-t border-gray-100 flex flex-col gap-1.5">
                                            {selectedClientForPoints.pets.map(pet => {
                                                // Calcular fecha de vencimiento Alimento
                                                let foodDiffDays = 0;
                                                let foodFormatted = '';
                                                let hasFoodDate = false;
                                                if (pet.lastPurchaseDate) {
                                                    const raw = pet.lastPurchaseDate;
                                                    let parsedDate = raw instanceof Date ? new Date(raw) : (raw._seconds ? new Date(raw._seconds * 1000) : new Date(raw + 'T12:00:00'));
                                                    if (isNaN(parsedDate.getTime())) parsedDate = new Date();
                                                    parsedDate.setDate(parsedDate.getDate() + (Number(pet.frequencyDays) || 30));
                                                    
                                                    const today = new Date();
                                                    today.setHours(0,0,0,0);
                                                    foodDiffDays = Math.floor((today.getTime() - parsedDate.getTime()) / (1000 * 60 * 60 * 24));
                                                    foodFormatted = parsedDate.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });
                                                    hasFoodDate = pet.enableFoodAlerts !== false;
                                                }

                                                // Calcular fecha de vencimiento Piedras (solo gatos)
                                                let litterDiffDays = 0;
                                                let litterFormatted = '';
                                                let hasLitterDate = false;
                                                const isCat = (pet.type || '').toLowerCase().trim() === 'gato';
                                                if (isCat && pet.lastLitterPurchaseDate) {
                                                    const raw = pet.lastLitterPurchaseDate;
                                                    let parsedDate = raw instanceof Date ? new Date(raw) : (raw._seconds ? new Date(raw._seconds * 1000) : new Date(raw + 'T12:00:00'));
                                                    if (isNaN(parsedDate.getTime())) parsedDate = new Date();
                                                    parsedDate.setDate(parsedDate.getDate() + (Number(pet.litterFrequencyDays) || 15));
                                                    
                                                    const today = new Date();
                                                    today.setHours(0,0,0,0);
                                                    litterDiffDays = Math.floor((today.getTime() - parsedDate.getTime()) / (1000 * 60 * 60 * 24));
                                                    litterFormatted = parsedDate.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });
                                                    hasLitterDate = pet.enableLitterAlerts !== false;
                                                }

                                                return (
                                                    <div key={pet.id} className="flex flex-col gap-1.5">
                                                        {/* Fila Alimento */}
                                                        <label className="flex items-center gap-2 bg-orange-50 border border-orange-200 px-3 py-2 rounded-xl cursor-pointer text-sm font-bold text-orange-800">
                                                            <input 
                                                                type="checkbox" 
                                                                className="w-4 h-4 rounded text-orange-600 focus:ring-orange-500 bg-white"
                                                                checked={selectedPetsForFood.includes(pet.id)}
                                                                onChange={e => {
                                                                    const newSelection = e.target.checked 
                                                                        ? [...selectedPetsForFood, pet.id] 
                                                                        : selectedPetsForFood.filter(id => id !== pet.id);
                                                                    setSelectedPetsForFood(newSelection);
                                                                    setIsPetFoodPurchase(newSelection.length > 0);
                                                                }}
                                                            />
                                                            🐾 Alimento {pet.name || ''}
                                                            {hasFoodDate && (
                                                                foodDiffDays > 0 
                                                                    ? <span className="text-red-600 font-black ml-1">(venció el {foodFormatted} - hace {foodDiffDays} días)</span>
                                                                    : <span className="opacity-70 ml-1 font-medium">(vence {foodFormatted})</span>
                                                            )}
                                                        </label>

                                                        {/* Fila Piedras */}
                                                        {isCat && (
                                                            <label className="flex items-center gap-2 bg-gray-50 border border-gray-200 px-3 py-2 rounded-xl cursor-pointer text-sm font-bold text-gray-700">
                                                                <input 
                                                                    type="checkbox" 
                                                                    className="w-4 h-4 rounded text-gray-600 focus:ring-gray-500 bg-white"
                                                                    checked={selectedPetsForLitter.includes(pet.id)}
                                                                    onChange={e => {
                                                                        const newSelection = e.target.checked 
                                                                            ? [...selectedPetsForLitter, pet.id] 
                                                                            : selectedPetsForLitter.filter(id => id !== pet.id);
                                                                        setSelectedPetsForLitter(newSelection);
                                                                        setIsPetLitterPurchase(newSelection.length > 0);
                                                                    }}
                                                                />
                                                                💨 Piedras {pet.name || ''}
                                                                {hasLitterDate && (
                                                                    litterDiffDays > 0 
                                                                        ? <span className="text-red-600 font-black ml-1">(venció el {litterFormatted} - hace {litterDiffDays} días)</span>
                                                                        : <span className="opacity-70 ml-1 font-medium">(vence {litterFormatted})</span>
                                                                )}
                                                            </label>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {/* SECCION CAJA SORPRESA */}
                                    {config?.mysteryBox?.enabled && (
                                        <div className="mt-4 p-3 bg-orange-50 border border-orange-300 rounded-xl border-dashed">
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input 
                                                    type="checkbox" 
                                                    className="w-5 h-5 rounded text-orange-600 focus:ring-orange-500"
                                                    checked={generateMysteryBox}
                                                    onChange={e => setGenerateMysteryBox(e.target.checked)}
                                                />
                                                <div className="flex flex-col">
                                                    <span className="text-sm font-bold text-orange-900">🎁 Generar Caja Sorpresa</span>
                                                    <span className="text-xs text-orange-700">El cliente recibirá un sorteo por su compra</span>
                                                </div>
                                            </label>
                                        </div>
                                    )}
</div>

                                <button type="submit" disabled={actionLoading} className="w-full py-4 bg-green-600 text-white rounded-2xl font-bold text-lg hover:bg-green-700 transition shadow-lg shadow-green-100 disabled:opacity-50">
                                    {actionLoading ? 'Procesando...' : 'Asignar Puntos'}
                                </button>
                            </form>
                        </div>
                    </div>
                )
            }

            {/* MODAL: Canje */}
            {
                redemptionModalOpen && selectedClientForRedemption && (
                    <RedemptionModal
                        client={selectedClientForRedemption}
                        onClose={() => setRedemptionModalOpen(false)}
                        onRedeemSuccess={() => {
                            setRedemptionModalOpen(false);
                            fetchData();
                        }}
                    />
                )
            }

            {/* MODAL: Historial */}
            {
                historyModalOpen && selectedClientForHistory && (
                    <PointsHistoryModal
                        client={selectedClientForHistory}
                        isOpen={historyModalOpen}
                        onClose={() => setHistoryModalOpen(false)}
                        onClientUpdated={fetchData}
                    />
                )
            }

            {
                visitHistoryModalOpen && selectedClientForHistory && (
                    <VisitHistoryModal
                        isOpen={visitHistoryModalOpen}
                        client={selectedClientForHistory}
                        onClose={() => setVisitHistoryModalOpen(false)}
                    />
                )
            }
        </div >
    );
};
