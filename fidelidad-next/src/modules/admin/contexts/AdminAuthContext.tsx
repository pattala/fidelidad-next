
import React, { createContext, useContext, useState, useEffect } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../../../lib/firebase';
import { MASTER_ADMINS } from '../../../lib/adminConfig';

export type AdminRole = 'admin' | 'editor' | 'viewer' | null;

interface AdminAuthContextType {
    user: User | null;
    role: AdminRole;
    loading: boolean;
    isReadOnly: boolean;
}

const AdminAuthContext = createContext<AdminAuthContextType>({
    user: null,
    role: null,
    loading: true,
    isReadOnly: false,
});

export const AdminAuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    const [role, setRole] = useState<AdminRole>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
            if (firebaseUser) {
                const userEmail = firebaseUser.email?.toLowerCase() || '';
                localStorage.removeItem(`admin_role_${firebaseUser.uid}`);

                const fetchRole = async (retryCount = 0): Promise<void> => {
                    try {
                        const isMaster = MASTER_ADMINS.map(e => e.toLowerCase()).includes(userEmail);
                        let resolvedRole: AdminRole = null;

                        if (isMaster) {
                            resolvedRole = 'admin';
                        } else {
                            const adminDoc = await getDoc(doc(db, 'admins', firebaseUser.uid));
                            if (adminDoc.exists() && adminDoc.data()?.active !== false) {
                                resolvedRole = (adminDoc.data().role as AdminRole) || null;
                            }
                        }

                        setRole(resolvedRole);
                        setUser(firebaseUser);
                        setLoading(false);
                    } catch (e: any) {
                        console.error(`[AdminAuth] Error fetching role (attempt ${retryCount + 1}):`, e);

                        if (e.code === 'permission-denied' || e.message?.includes('permission')) {
                            setRole(null);
                            setUser(firebaseUser);
                            setLoading(false);
                            return;
                        }

                        if (retryCount < 2) {
                            setTimeout(() => fetchRole(retryCount + 1), 1000);
                        } else {
                            setRole(null);
                            setUser(firebaseUser);
                            setLoading(false);
                        }
                    }
                };

                fetchRole();
            } else {
                // Grace period: give Firebase 800ms to restore session before treating as logged out
                // This prevents false guest redirects during page load with LOCAL persistence
                setTimeout(() => {
                    if (!auth.currentUser) {
                        setUser(null);
                        setRole(null);
                        setLoading(false);
                    }
                }, 4000);
            }
        });

        return () => unsubscribe();
    }, []);

    return (
        <AdminAuthContext.Provider value={{ user, role, loading, isReadOnly: role === 'viewer' }}>
            {children}
        </AdminAuthContext.Provider>
    );
};

export const useAdminAuth = () => useContext(AdminAuthContext);
