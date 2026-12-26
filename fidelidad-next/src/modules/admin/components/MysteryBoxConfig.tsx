import React from 'react';
import { Gift, AlertTriangle, Plus, Trash2, Printer, Sparkles } from 'lucide-react';
import QRCode from 'react-qr-code';
import type { AppConfig } from '../../../types';

const DEFAULT_MYSTERY_BOX: NonNullable<AppConfig['mysteryBox']> = {
    enabled: false,
    minAmount: 15000,
    pointsExpirationDays: 15,
    chanceDeadlineMinutes: 60,
    resendDeadlineMinutes: 60,
    enableCashierAlert: true,
    cashierDecision: false,
    cashierMessage: 'Avisar al cliente de la Caja Sorpresa',
    triggerTiers: [],
    allowCashierManualBox: true,
    manualMinPoints: 2,
    manualMaxPoints: 5,
    manualCooldownHours: 24,
    prizeScales: []
};

export const MysteryBoxConfig = ({ config, setConfig }: { config: AppConfig, setConfig: (config: AppConfig) => void }) => {
    const mb = {
        ...DEFAULT_MYSTERY_BOX,
        ...(config.mysteryBox || {}),
        prizeScales: Array.isArray(config.mysteryBox?.prizeScales) ? config.mysteryBox!.prizeScales : DEFAULT_MYSTERY_BOX.prizeScales,
        triggerTiers: Array.isArray(config.mysteryBox?.triggerTiers) ? config.mysteryBox!.triggerTiers : []
    };

    const updateMb = (updates: Partial<NonNullable<AppConfig['mysteryBox']>>) => {
        setConfig({
            ...config,
            mysteryBox: { ...mb, ...updates }
        });
    };

    const addTriggerTier = () => {
        const nextTier = {
            id: 'tier_' + Date.now(),
            minAmount: 15000,
            probabilityPct: 30
        };
        updateMb({ triggerTiers: [...(mb.triggerTiers || []), nextTier] });
    };

    const updateTriggerTier = (id: string, updates: { minAmount?: number; probabilityPct?: number }) => {
        const next = (mb.triggerTiers || []).map(t => t.id === id ? { ...t, ...updates } : t);
        updateMb({ triggerTiers: next });
    };

    const removeTriggerTier = (id: string) => {
        updateMb({ triggerTiers: (mb.triggerTiers || []).filter(t => t.id !== id) });
    };

    const applySuggestedTiers = () => {
        updateMb({
            minAmount: 15000,
            cashierDecision: false,
            triggerTiers: [
                { id: 'tier_mid', minAmount: 15000, probabilityPct: 30 },
                { id: 'tier_top', minAmount: 25000, probabilityPct: 80 }
            ],
            allowCashierManualBox: true,
            manualMinPoints: 2,
            manualMaxPoints: 5,
            manualCooldownHours: 24
        });
    };

    const addScale = () => {
        const newScale = {
            id: 'sc_' + Date.now(),
            minPoints: 1,
            maxPoints: 5,
            probabilityPct: 10
        };
        updateMb({ prizeScales: [...mb.prizeScales, newScale] });
    };

    const updateScale = (id: string, updates: any) => {
        const newScales = mb.prizeScales.map(s => s.id === id ? { ...s, ...updates } : s);
        updateMb({ prizeScales: newScales });
    };

    const removeScale = (id: string) => {
        updateMb({ prizeScales: mb.prizeScales.filter(s => s.id !== id) });
    };

    const totalProb = mb.prizeScales.reduce((acc, s) => acc + s.probabilityPct, 0);

    return (
        <div className="max-w-4xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4">
            <div className="bg-white p-8 rounded-2xl shadow-sm border border-gray-100">
                <div className="flex items-center justify-between mb-8 pb-6 border-b border-gray-100">
                    <div className="flex items-center gap-4">
                        <div className="bg-orange-50 p-4 rounded-2xl text-orange-600">
                            <Gift size={32} />
                        </div>
                        <div>
                            <h2 className="text-2xl font-black text-gray-800 tracking-tight">Motor de Sorteos (Cajas Sorpresa)</h2>
                            <p className="text-gray-500 mt-1">Configuración del juego instantáneo para premiar compras.</p>
                        </div>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer">
                        <input type="checkbox" className="sr-only peer" checked={mb.enabled} onChange={(e) => updateMb({ enabled: e.target.checked })} />
                        <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-orange-500"></div>
                        <span className="ml-3 text-sm font-bold text-gray-700">
                            {mb.enabled ? 'ACTIVADO' : 'APAGADO'}
                        </span>
                    </label>
                </div>

                {mb.enabled && (
                      <div className="space-y-8">
                          {/* CODIGO QR GENERICO */}
                          <div className="bg-orange-50/50 p-6 rounded-2xl border border-orange-100 flex items-center justify-between">
                              <div>
                                  <h3 className="text-lg font-bold text-orange-900 flex items-center gap-2">
                                      <Gift size={20} className="text-orange-600" />
                                      QR del Sorteo (Para Mostrador)
                                  </h3>
                                  <p className="text-sm text-orange-700/80 mt-1 max-w-md">
                                      Imprimí este cartel y colócalo en el mostrador. Los clientes escanearán este código e ingresarán el código secreto que les des al realizar la compra.
                                  </p>
                              </div>
                              <div className="flex flex-col items-center gap-3">
                                  <div className="bg-white p-3 rounded-xl shadow-sm">
                                      <QRCode value={`${config.contact?.pwaUrl || window.location.origin}/sorteo`} size={100} />
                                  </div>
                                  <button
                                      type="button"
                                      onClick={() => {
                                          const printWindow = window.open('', '', 'width=600,height=800');
                                          if (!printWindow) return;
                                          const rawBase = String(config.contact?.pwaUrl || '').trim();
                                          const safeBase = /^https?:\/\//i.test(rawBase) ? rawBase.replace(/\/+$/, '') : window.location.origin;
                                          const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(`${safeBase}/sorteo`)}`;

                                          const doc = printWindow.document;
                                          doc.title = 'QR Sorteo Mostrador';
                                          const body = doc.body;
                                          body.replaceChildren();
                                          body.setAttribute('style', 'display:flex; justify-content:center; align-items:center; height:100vh; flex-direction:column; font-family:sans-serif; text-align:center;');

                                          const h1 = doc.createElement('h1');
                                          h1.setAttribute('style', 'font-size:36px; margin-bottom:10px; color:#ea580c;');
                                          h1.textContent = '¡JUGÁ Y GANÁ!';

                                          const h2 = doc.createElement('h2');
                                          h2.setAttribute('style', 'font-size:24px; margin-bottom:40px; color:#4b5563;');
                                          h2.textContent = 'Escaneá el código para abrir tu Caja Sorpresa';

                                          const img = doc.createElement('img');
                                          img.src = qrUrl;

                                          const p = doc.createElement('p');
                                          p.setAttribute('style', 'margin-top:40px; font-size:18px; color:#6b7280; font-weight:bold;');
                                          p.textContent = '¡Pedile tu código secreto al cajero con tu compra!';

                                          body.append(h1, h2, img, p);
                                          img.onload = () => setTimeout(() => { printWindow.print(); printWindow.close(); }, 300);
                                          setTimeout(() => { if (!printWindow.closed) { printWindow.print(); printWindow.close(); } }, 1500);
                                      }}
                                      className="flex items-center gap-2 px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold rounded-lg transition-colors"
                                  >
                                      <Printer size={16} /> Imprimir Cartel
                                  </button>
                              </div>
                          </div>
                        {/* REGLAS GENERALES */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                            <div>
                                <label className="block text-sm font-bold text-gray-700 mb-2">Monto Mínimo de Compra ($)</label>
                                <input
                                    type="number"
                                    value={mb.minAmount}
                                    onChange={e => updateMb({ minAmount: Number(e.target.value) })}
                                    className="w-full border-gray-200 rounded-xl focus:ring-orange-500 focus:border-orange-500 text-lg p-3"
                                />
                                <p className="text-xs text-gray-500 mt-2">Compras por encima de este valor generarán un QR de sorteo.</p>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-gray-700 mb-2">Vencimiento Corto (Días)</label>
                                <input
                                    type="number"
                                    value={mb.pointsExpirationDays}
                                    onChange={e => updateMb({ pointsExpirationDays: Number(e.target.value) })}
                                    className="w-full border-gray-200 rounded-xl focus:ring-orange-500 focus:border-orange-500 text-lg p-3"
                                />
                                <p className="text-xs text-gray-500 mt-2">Los puntos ganados en el sorteo vencerán rápido para generar retorno.</p>
                            </div>
                        </div>

                        {/* DEADLINES */}
                        <div className="bg-gray-50 p-6 rounded-2xl border border-gray-100 grid grid-cols-1 md:grid-cols-2 gap-6">
                            <div>
                                <label className="block text-sm font-bold text-gray-700 mb-2">Deadline para Jugar (Minutos)</label>
                                <input
                                    type="number"
                                    value={mb.chanceDeadlineMinutes || 60}
                                    onChange={e => updateMb({ chanceDeadlineMinutes: Number(e.target.value) })}
                                    className="w-full border-gray-200 rounded-xl focus:ring-orange-500 focus:border-orange-500 p-3"
                                />
                                <p className="text-xs text-gray-500 mt-2">Tiempo máximo que tiene el cliente para escanear y abrir la caja.</p>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-gray-700 mb-2">Deadline de Reenvío del Cajero (Minutos)</label>
                                <input
                                    type="number"
                                    value={mb.resendDeadlineMinutes || 60}
                                    onChange={e => updateMb({ resendDeadlineMinutes: Number(e.target.value) })}
                                    className="w-full border-gray-200 rounded-xl focus:ring-orange-500 focus:border-orange-500 p-3"
                                />
                                <p className="text-xs text-gray-500 mt-2">Tiempo que el QR estará disponible en la solapa del panel de control.</p>
                            </div>
                        </div>

                        {/* MENSAJE CAJERO Y TRAMOS ALEATORIOS */}
                        <div className="bg-orange-50/40 p-6 rounded-2xl border border-orange-100 space-y-5">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <h3 className="text-base font-black text-gray-800">1. Probabilidad Aleatoria de Aparición (por Monto de Compra)</h3>
                                    <p className="text-xs text-gray-500 mt-0.5">
                                        El sistema decide solo sin pedir confirmación al cajero: a mayor compra, mayor chance de que le toque Caja Sorpresa. Si queda vacío, usa el Monto Mínimo clásico de arriba al 100%.
                                    </p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={applySuggestedTiers}
                                        className="px-3 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg font-bold text-xs hover:bg-emerald-100 transition flex items-center gap-1"
                                    >
                                        <Sparkles size={13} /> Tramos sugeridos
                                    </button>
                                    <button
                                        type="button"
                                        onClick={addTriggerTier}
                                        className="px-3 py-1.5 bg-orange-100 text-orange-700 rounded-lg font-bold text-xs hover:bg-orange-200 transition flex items-center gap-1"
                                    >
                                        <Plus size={14} /> Añadir Tramo
                                    </button>
                                </div>
                            </div>

                            {(mb.triggerTiers || []).length > 0 ? (
                                <div className="space-y-2">
                                    {[...(mb.triggerTiers || [])].sort((a, b) => a.minAmount - b.minAmount).map((tier) => (
                                        <div key={tier.id} className="grid grid-cols-12 gap-3 items-center bg-white p-3 rounded-xl border border-orange-200/80 shadow-sm">
                                            <div className="col-span-5">
                                                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Compra desde ($)</label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    step={500}
                                                    value={tier.minAmount}
                                                    onChange={e => updateTriggerTier(tier.id, { minAmount: Number(e.target.value) || 0 })}
                                                    className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm font-bold text-gray-800"
                                                />
                                            </div>
                                            <div className="col-span-5">
                                                <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Probabilidad que salga (%)</label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    max={100}
                                                    value={tier.probabilityPct}
                                                    onChange={e => updateTriggerTier(tier.id, { probabilityPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })}
                                                    className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm font-bold text-orange-600"
                                                />
                                            </div>
                                            <div className="col-span-2 flex justify-end pt-4">
                                                <button
                                                    type="button"
                                                    onClick={() => removeTriggerTier(tier.id)}
                                                    className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p className="text-xs text-gray-500 italic bg-white/70 p-3 rounded-xl border border-dashed border-orange-200">
                                    Sin tramos aleatorios cargados (usa Monto Mínimo clásico ${mb.minAmount.toLocaleString('es-AR')} al 100%). Tocá "Tramos sugeridos" para activar chances progresivas por monto.
                                </p>
                            )}

                            {/* CAJA MUESTRA MANUAL EN MOSTRADOR */}
                            <div className="pt-4 border-t border-orange-200/70 space-y-4">
                                <div className="flex items-center justify-between gap-4">
                                    <div>
                                        <h3 className="text-sm font-black text-gray-800">2. Caja Muestra Manual en Mostrador (para QR en local)</h3>
                                        <p className="text-xs text-gray-500">Permite al cajero enviarla "sí o sí" en una compra chica o si no salió en el sorteo, con micro-premio fijo acotado.</p>
                                    </div>
                                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                                        <input type="checkbox" className="sr-only peer" checked={mb.allowCashierManualBox !== false} onChange={(e) => updateMb({ allowCashierManualBox: e.target.checked })} />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-500"></div>
                                    </label>
                                </div>

                                {mb.allowCashierManualBox !== false && (
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-white p-4 rounded-xl border border-orange-100">
                                        <div>
                                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Mín. Pts Muestra</label>
                                            <input
                                                type="number"
                                                min={1}
                                                value={mb.manualMinPoints ?? 2}
                                                onChange={e => updateMb({ manualMinPoints: Math.max(1, Number(e.target.value) || 1) })}
                                                className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm font-bold text-gray-800"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Máx. Pts Muestra</label>
                                            <input
                                                type="number"
                                                min={1}
                                                value={mb.manualMaxPoints ?? 5}
                                                onChange={e => updateMb({ manualMaxPoints: Math.max(1, Number(e.target.value) || 1) })}
                                                className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm font-bold text-gray-800"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Espera por cliente (hs)</label>
                                            <input
                                                type="number"
                                                min={0}
                                                value={mb.manualCooldownHours ?? 24}
                                                onChange={e => updateMb({ manualCooldownHours: Math.max(0, Number(e.target.value) || 0) })}
                                                className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm font-bold text-gray-800"
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="flex items-center justify-between border-t border-orange-200/70 pt-4">
                                    <div>
                                        <h3 className="text-sm font-bold text-gray-700">Decisión del Cajero (solo modo clásico)</h3>
                                        <p className="text-xs text-gray-500">Con tramos aleatorios el sistema decide automático; en modo clásico, permite destildar en caja si está prendido.</p>
                                    </div>
                                    <label className="relative inline-flex items-center cursor-pointer">
                                        <input type="checkbox" className="sr-only peer" checked={mb.cashierDecision ?? false} onChange={(e) => updateMb({ cashierDecision: e.target.checked })} />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-500"></div>
                                    </label>
                            </div>
                        </div>

                        {/* ESCALAS DE PREMIOS */}
                        <div className="pt-6 border-t border-gray-100">
                            <div className="flex items-center justify-between mb-4">
                                <div>
                                    <h3 className="text-lg font-bold text-gray-800">Escalas de Premios y Probabilidades</h3>
                                    <p className="text-sm text-gray-500">Configurá los rangos de puntos y qué tan probable es que salgan.</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={addScale}
                                    className="px-4 py-2 bg-orange-100 text-orange-600 rounded-lg font-bold text-sm hover:bg-orange-200 transition flex items-center gap-2"
                                >
                                    <Plus size={16} />
                                    Añadir Rango
                                </button>
                            </div>

                            {totalProb !== 100 && mb.prizeScales.length > 0 && (
                                <div className="mb-4 bg-red-50 text-red-600 p-3 rounded-lg flex items-center gap-2 text-sm font-bold">
                                    <AlertTriangle size={16} />
                                    ¡Atención! La suma de probabilidades es {totalProb}%. Debe ser exactamente 100%.
                                </div>
                            )}

                            <div className="space-y-3">
                                {mb.prizeScales.map((scale, index) => (
                                    <div key={scale.id} className="flex items-center gap-4 bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
                                        <div className="w-8 h-8 bg-gray-100 rounded-lg flex items-center justify-center font-black text-gray-400">
                                            {index + 1}
                                        </div>
                                        <div className="flex-1 grid grid-cols-3 gap-4">
                                            <div>
                                                <label className="block text-xs font-bold text-gray-500 mb-1">Puntos Mínimos</label>
                                                <input
                                                    type="number"
                                                    value={scale.minPoints}
                                                    onChange={e => updateScale(scale.id, { minPoints: Number(e.target.value) })}
                                                    className="w-full border-gray-200 rounded-lg text-sm"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs font-bold text-gray-500 mb-1">Puntos Máximos</label>
                                                <input
                                                    type="number"
                                                    value={scale.maxPoints}
                                                    onChange={e => updateScale(scale.id, { maxPoints: Number(e.target.value) })}
                                                    className="w-full border-gray-200 rounded-lg text-sm"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-xs font-bold text-gray-500 mb-1">Probabilidad (%)</label>
                                                <input
                                                    type="number"
                                                    value={scale.probabilityPct}
                                                    onChange={e => updateScale(scale.id, { probabilityPct: Number(e.target.value) })}
                                                    className={`w-full border-gray-200 rounded-lg text-sm ${scale.probabilityPct <= 0 ? 'bg-red-50' : ''}`}
                                                />
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => removeScale(scale.id)}
                                            className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition"
                                        >
                                            <Trash2 size={20} />
                                        </button>
                                    </div>
                                ))}
                                {mb.prizeScales.length === 0 && (
                                    <div className="text-center py-8 bg-gray-50 rounded-xl border border-gray-200 border-dashed">
                                        <p className="text-gray-500 font-medium">No hay rangos configurados. Agregá uno para empezar.</p>
                                    </div>
                                )}
                            </div>
                        </div>

                    </div>
                )}
            </div>
        </div>
    );
};
