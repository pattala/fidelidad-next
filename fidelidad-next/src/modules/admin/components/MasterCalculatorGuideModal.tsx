import React, { useState } from 'react';
import { HelpCircle, X, BookOpen, Grid, Sparkles, CheckCircle, AlertTriangle, TrendingUp } from 'lucide-react';

interface MasterCalculatorGuideModalProps {
    isOpen: boolean;
    onClose: () => void;
    facturacionBruta: number;
    presupuestoMode: 'pct' | 'fixed';
    porcentajeCeder: number;
    presupuestoMensual: number;
    moneyPerPoint: number;
    tasaCanje: number;
    bolsaPuntosMensual: number;
    valorPuntoReal: number;
    margenBruto: number;
    umbralMultiplicador: number;
    valorMostradorTotal: number;
    onApplyMargin: (margen: number) => void;
    onApplyFactor: (factor: number) => void;
    onApplyPresetCasaPastas: () => void;
}

const MARGIN_MATRIX_ROWS = [
    { margen: 30, etiqueta: 'Margen ajustado', factorSugerido: 6 },
    { margen: 35, etiqueta: 'Margen medio-bajo', factorSugerido: 6 },
    { margen: 40, etiqueta: 'Tu piso general (casi toda la mercadería)', factorSugerido: 6, destacado: true },
    { margen: 50, etiqueta: 'Promedio mixto / Vichenzo', factorSugerido: 5 },
    { margen: 60, etiqueta: 'Pastas artesanales Franccesca (>50%)', factorSugerido: 4 }
];

const PRODUCT_MATRIX_SAMPLES = [
    { label: 'Queso Rayado 100g (SKU 167)', precio: 4900, costoRef: 2200, nota: 'Gancho rápido · Stock alto (999)' },
    { label: 'Ravioles Franccesca (Clásicos)', precio: 6900, costoRef: 2600, nota: 'Alto margen (~62%) · Base o cupo' },
    { label: 'Ñoquis Franccesca (Variantes)', precio: 8900, costoRef: 3800, nota: 'Estrella mensual · Cupo limitado (10–15 u.)' },
    { label: 'Sorrentinos Franccesca', precio: 12300, costoRef: 5800, nota: 'Estrella top · Cupo limitado (5–10 u.)' }
];

export const MasterCalculatorGuideModal = ({
    isOpen,
    onClose,
    facturacionBruta,
    presupuestoMode,
    porcentajeCeder,
    presupuestoMensual,
    moneyPerPoint,
    tasaCanje,
    bolsaPuntosMensual,
    valorPuntoReal,
    margenBruto,
    umbralMultiplicador,
    valorMostradorTotal,
    onApplyMargin,
    onApplyFactor,
    onApplyPresetCasaPastas
}: MasterCalculatorGuideModalProps) => {
    const [tab, setTab] = useState<'formulas' | 'matriz' | 'escasez'>('formulas');

    if (!isOpen) return null;

    const safeMoneyPerPt = Math.max(1, Number(moneyPerPoint) || 100);
    const costoPct = 100 - margenBruto;
    const factorEquilibrio = margenBruto > 0 ? 100 / margenBruto : 0;

    // Ejemplo didáctico en vivo con Voucher $2.000
    const exVoucher = 2000;
    const exMinSpend = exVoucher * umbralMultiplicador;
    const exCashIn = exMinSpend - exVoucher;
    const exMerchCost = exMinSpend * (costoPct / 100);
    const exRoi = exCashIn - exMerchCost;
    const exPtsVoucher = valorPuntoReal > 0 ? Math.ceil(exVoucher / valorPuntoReal) : 0;

    // Ejemplo didáctico en vivo con Premio físico ($6.900 / $2.600)
    const exProdPrice = 6900;
    const exProdCost = 2600;
    const exRetorno = 10;
    const exProdSpend = exProdPrice / (exRetorno / 100);
    const exProdPts = Math.ceil(exProdSpend / safeMoneyPerPt);
    const exProdRealPct = exProdSpend > 0 ? (exProdCost / exProdSpend) * 100 : 0;
    const exProdMinCoverFloor = margenBruto > 0 ? Math.ceil((exProdCost / (margenBruto / 100)) / 100) * 100 : 0;

    return (
        <div
            className="fixed inset-0 z-[10050] flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-6 animate-fade-in"
            onClick={onClose}
        >
            <div
                className="w-full max-w-5xl max-h-[90vh] bg-white rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between gap-4 shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center">
                            <HelpCircle size={22} />
                        </div>
                        <div>
                            <h3 className="text-lg font-black tracking-tight">Guía Práctica, Fórmulas y Matriz de Puntos</h3>
                            <p className="text-xs text-slate-400">Explicación paso a paso con tus números reales cargados hoy en la calculadora.</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
                    >
                        <X size={16} /> Volver
                    </button>
                </div>

                {/* Tabs */}
                <div className="bg-slate-100 px-6 pt-3 pb-0 border-b border-slate-200 flex flex-wrap gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={() => setTab('formulas')}
                        className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-2 transition-colors ${tab === 'formulas' ? 'bg-white text-indigo-700 border border-slate-200 border-b-white -mb-px' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                        <BookOpen size={15} /> 1. Cómo funciona (Paso a Paso)
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab('matriz')}
                        className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-2 transition-colors ${tab === 'matriz' ? 'bg-white text-indigo-700 border border-slate-200 border-b-white -mb-px' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                        <Grid size={15} /> 2. Matriz de Márgenes y Puntos
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab('escasez')}
                        className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-2 transition-colors ${tab === 'escasez' ? 'bg-white text-indigo-700 border border-slate-200 border-b-white -mb-px' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                        <Sparkles size={15} /> 3. Escasez de Stock y Plantilla Base
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-white">
                    {tab === 'formulas' && (
                        <div className="space-y-5">
                            {/* Resumen vivo */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-indigo-50/70 border border-indigo-100 rounded-2xl p-4">
                                <div>
                                    <p className="text-[10px] font-black uppercase text-indigo-500">Presupuesto (Costo)</p>
                                    <p className="text-base font-black text-slate-900">${Math.floor(presupuestoMensual).toLocaleString('es-AR')}</p>
                                    <p className="text-[11px] text-slate-500">{presupuestoMode === 'pct' ? `${porcentajeCeder}% de $${facturacionBruta.toLocaleString('es-AR')}` : 'Monto fijo mensual'}</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-black uppercase text-indigo-500">Regla de Emisión</p>
                                    <p className="text-base font-black text-slate-900">${safeMoneyPerPt.toLocaleString('es-AR')} = 1 Pt</p>
                                    <p className="text-[11px] text-slate-500">{Math.floor(facturacionBruta / safeMoneyPerPt).toLocaleString('es-AR')} pts emitidos/mes</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-black uppercase text-indigo-500">Bolsa Canjeable ({tasaCanje}%)</p>
                                    <p className="text-base font-black text-slate-900">{Math.floor(bolsaPuntosMensual).toLocaleString('es-AR')} pts</p>
                                    <p className="text-[11px] text-slate-500">{100 - tasaCanje}% vencen sin uso (Breakage)</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-black uppercase text-indigo-500">Valor Teórico del Punto</p>
                                    <p className="text-base font-black text-slate-900">${valorPuntoReal.toFixed(2)} c/pt</p>
                                    <p className="text-[11px] text-slate-500">Mostrador ≈ ${valorMostradorTotal.toLocaleString('es-AR')}</p>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {/* Card 1: Voucher y ROI */}
                                <div className="border border-slate-200 rounded-2xl p-5 space-y-3">
                                    <h4 className="font-black text-sm text-slate-900 flex items-center gap-2">
                                        <span className="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center text-xs">1</span>
                                        Vouchers, Factor Multiplicador (x) y Ganancia (ROI)
                                    </h4>
                                    <p className="text-xs text-slate-600 leading-relaxed">
                                        El <b>Factor Multiplicador (x{umbralMultiplicador})</b> indica cuántas veces el valor del voucher debe comprar el cliente en ese ticket para destrabar el descuento.
                                    </p>
                                    <div className="bg-slate-50 rounded-xl p-3 text-xs space-y-1.5 border border-slate-100">
                                        <p className="font-bold text-slate-700">Ejemplo vivo con Voucher de ${exVoucher.toLocaleString('es-AR')} (Margen {margenBruto}% / Costo {costoPct}%):</p>
                                        <p>• <b>Compra Mínima:</b> ${exVoucher.toLocaleString('es-AR')} × {umbralMultiplicador} = <b>${exMinSpend.toLocaleString('es-AR')}</b></p>
                                        <p>• <b>Entra en caja:</b> ${exMinSpend.toLocaleString('es-AR')} − ${exVoucher.toLocaleString('es-AR')} = <b>${exCashIn.toLocaleString('es-AR')}</b></p>
                                        <p>• <b>Costo mercadería ({costoPct}%):</b> <b>${Math.round(exMerchCost).toLocaleString('es-AR')}</b></p>
                                        <p className={`font-black pt-1 border-t border-slate-200 ${exRoi > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                                            → Ganancia (ROI) de ese ticket: {exRoi >= 0 ? '+' : ''}${Math.floor(exRoi).toLocaleString('es-AR')}
                                        </p>
                                    </div>
                                    <p className="text-[11px] text-slate-500">
                                        <b>Regla de equilibrio:</b> <code className="bg-slate-100 px-1 rounded">100 ÷ {margenBruto}% = x{factorEquilibrio.toFixed(2)}</code>. Todo multiplicador mayor a ese número siempre da ROI verde.
                                        Para pedir sus puntos en el catálogo, hace: <code className="bg-slate-100 px-1 rounded">${exVoucher.toLocaleString('es-AR')} ÷ ${valorPuntoReal.toFixed(2)} = {exPtsVoucher} pts</code>.
                                    </p>
                                </div>

                                {/* Card 2: Productos Físicos */}
                                <div className="border border-slate-200 rounded-2xl p-5 space-y-3">
                                    <h4 className="font-black text-sm text-slate-900 flex items-center gap-2">
                                        <span className="w-6 h-6 rounded-lg bg-pink-100 text-pink-700 flex items-center justify-center text-xs">2</span>
                                        Premios Físicos: Precio App y Costo Real
                                    </h4>
                                    <p className="text-xs text-slate-600 leading-relaxed">
                                        El <b>Retorno Percibido %</b> es cuánto siente el cliente que le devolvés a precio de vidriera. Como tu costo es mucho menor al precio público, a tu bolsillo le sale la mitad o menos.
                                    </p>
                                    <div className="bg-slate-50 rounded-xl p-3 text-xs space-y-1.5 border border-slate-100">
                                        <p className="font-bold text-slate-700">Ejemplo con Pasta ${exProdPrice.toLocaleString('es-AR')} (Costo ${exProdCost.toLocaleString('es-AR')}) al {exRetorno}% percibido:</p>
                                        <p>• <b>Gasto acumulado requerido:</b> ${exProdPrice.toLocaleString('es-AR')} ÷ {exRetorno}% = <b>${exProdSpend.toLocaleString('es-AR')}</b></p>
                                        <p>• <b>Precio App (${safeMoneyPerPt} = 1 pt):</b> <b>{exProdPts.toLocaleString('es-AR')} pts</b></p>
                                        <p className="font-black text-emerald-700 pt-1 border-t border-slate-200">
                                            → Tu Costo real s/ Facturación: ${exProdCost.toLocaleString('es-AR')} ÷ ${exProdSpend.toLocaleString('es-AR')} = {exProdRealPct.toFixed(1)}%
                                        </p>
                                    </div>
                                    <p className="text-[11px] text-slate-500">
                                        <b>Compra Mínima en Productos:</b> la tarjeta divide Costo ÷ Margen del producto. Si el cliente acompaña con mercadería de tu piso del <b>{margenBruto}%</b>, una compra mínima de <b>${exProdMinCoverFloor.toLocaleString('es-AR')}</b> (<code className="bg-slate-100 px-1 rounded">${exProdCost.toLocaleString('es-AR')} ÷ {margenBruto}%</code>) cubre el 100% del costo del premio en esa visita.
                                    </p>
                                </div>

                                {/* Card 3: Breakage + Mostrador */}
                                <div className="border border-slate-200 rounded-2xl p-5 space-y-2 md:col-span-2 bg-slate-50/70">
                                    <h4 className="font-black text-sm text-slate-900 flex items-center gap-2">
                                        <TrendingUp size={16} className="text-indigo-600" />
                                        3. Valor Mostrador, Breakage y Ecualizador Global
                                    </h4>
                                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-slate-600 pt-1">
                                        <div className="bg-white p-3 rounded-xl border border-slate-200">
                                            <p className="font-bold text-slate-800 mb-1">¿Por qué $100 = 1 pt no sale más caro?</p>
                                            <p>Si bajás de $1.000 a $100 = 1 pt, el cliente suma <b>10 veces más puntos</b> visualmente, pero los puntos de cada premio también llevan un cero más. Tu costo en pesos es exactamente idéntico.</p>
                                        </div>
                                        <div className="bg-white p-3 rounded-xl border border-slate-200">
                                            <p className="font-bold text-slate-800 mb-1">Tasa de Canje y Breakage</p>
                                            <p>Con reglas de vencimiento (ej. 90 días), un {100 - tasaCanje}% de los puntos no se usa antes de vencer. Es venta ya cobrada sin costo de premio, lo que reduce tu costo real mensual.</p>
                                        </div>
                                        <div className="bg-white p-3 rounded-xl border border-slate-200">
                                            <p className="font-bold text-slate-800 mb-1">Ecualizador y Valor Mostrador</p>
                                            <p>El Ecualizador calcula cuántas unidades entrarán por mes con tu bolsa (<code className="bg-slate-100 px-1 rounded">Bolsa × % ÷ Puntos</code>) y traduce tu presupuesto de costo a precio de vidriera.</p>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {tab === 'matriz' && (
                        <div className="space-y-6">
                            {/* Tabla 1: Márgenes vs Factor Multiplicador */}
                            <div>
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                    <div>
                                        <h4 className="text-sm font-black text-slate-900">Tabla 1: Matriz de Seguridad para Vouchers (según tu Margen Bruto)</h4>
                                        <p className="text-xs text-slate-500">Calcula el punto de empate y cuánto ganás en caja con un Voucher de $2.000 usando tu Multiplicador actual (<b>x{umbralMultiplicador}</b>).</p>
                                    </div>
                                    <div className="flex items-center gap-1.5 text-xs">
                                        <span className="text-slate-500 font-bold">Probar Factor:</span>
                                        {[4, 5, 6, 7, 8].map((f) => (
                                            <button
                                                key={f}
                                                type="button"
                                                onClick={() => onApplyFactor(f)}
                                                className={`px-2.5 py-1 rounded-lg font-black border transition-colors ${umbralMultiplicador === f ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
                                            >
                                                x{f}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                                    <table className="w-full text-left text-xs">
                                        <thead className="bg-slate-100 text-slate-600 font-black uppercase text-[10px]">
                                            <tr>
                                                <th className="p-3">Margen Bruto</th>
                                                <th className="p-3">Costo Mercad.</th>
                                                <th className="p-3">Empate ($0)</th>
                                                <th className="p-3">Factor Seguro Sugerido</th>
                                                <th className="p-3">ROI Voucher $2.000 (con x{umbralMultiplicador})</th>
                                                <th className="p-3 text-right">Acción</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {MARGIN_MATRIX_ROWS.map((row) => {
                                                const cost = 100 - row.margen;
                                                const eq = 100 / row.margen;
                                                const spend = 2000 * umbralMultiplicador;
                                                const roiAtCurrent = (spend - 2000) - (spend * (cost / 100));
                                                const isCurrent = margenBruto === row.margen;
                                                return (
                                                    <tr key={row.margen} className={isCurrent ? 'bg-indigo-50/70' : row.destacado ? 'bg-amber-50/40' : 'bg-white'}>
                                                        <td className="p-3 font-black text-slate-900">
                                                            {row.margen}%
                                                            <span className="block text-[10px] font-medium text-slate-500">{row.etiqueta}</span>
                                                        </td>
                                                        <td className="p-3 font-bold text-slate-600">{cost}%</td>
                                                        <td className="p-3 font-mono font-bold text-slate-700">x{eq.toFixed(2)}</td>
                                                        <td className="p-3">
                                                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-black text-[11px]">
                                                                x{row.factorSugerido} o más
                                                            </span>
                                                        </td>
                                                        <td className={`p-3 font-black font-mono ${roiAtCurrent > 0 ? 'text-emerald-700' : roiAtCurrent < 0 ? 'text-rose-600' : 'text-slate-600'}`}>
                                                            {roiAtCurrent > 0 ? '+' : ''}${Math.floor(roiAtCurrent).toLocaleString('es-AR')}
                                                            <span className="block text-[10px] font-sans font-normal text-slate-500">
                                                                Compra mín: ${spend.toLocaleString('es-AR')}
                                                            </span>
                                                        </td>
                                                        <td className="p-3 text-right">
                                                            <button
                                                                type="button"
                                                                onClick={() => onApplyMargin(row.margen)}
                                                                className={`px-3 py-1.5 rounded-lg font-bold text-[11px] transition-colors ${isCurrent ? 'bg-indigo-600 text-white' : 'bg-slate-100 hover:bg-indigo-100 text-slate-700 hover:text-indigo-700'}`}
                                                            >
                                                                {isCurrent ? 'Activo' : `Usar ${row.margen}%`}
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            {/* Tabla 2: Matriz de Puntaje según regla de emisión actual */}
                            <div>
                                <h4 className="text-sm font-black text-slate-900 mb-1">
                                    Tabla 2: Matriz de Puntaje sugerido para Premios (Regla actual: ${safeMoneyPerPt.toLocaleString('es-AR')} = 1 Pt)
                                </h4>
                                <p className="text-xs text-slate-500 mb-2">
                                    Con tu regla de emisión actual, cuántos puntos pedir según el retorno en vidriera que quieras dar, y cuál es tu costo real sobre lo que ya facturaste.
                                </p>
                                <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                                    <table className="w-full text-left text-xs">
                                        <thead className="bg-slate-100 text-slate-600 font-black uppercase text-[10px]">
                                            <tr>
                                                <th className="p-3">Premio de referencia</th>
                                                <th className="p-3">Público / Costo</th>
                                                <th className="p-3">Puntos (8% vidriera)</th>
                                                <th className="p-3 bg-indigo-50 text-indigo-800">Puntos (10% · Ideal)</th>
                                                <th className="p-3">Puntos (12% rápido)</th>
                                                <th className="p-3">Costo Real (al 10%)</th>
                                                <th className="p-3">Compra Mín. p/ empatar (al {margenBruto}%)</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {PRODUCT_MATRIX_SAMPLES.map((s) => {
                                                const pts8 = Math.ceil((s.precio / 0.08) / safeMoneyPerPt);
                                                const pts10 = Math.ceil((s.precio / 0.10) / safeMoneyPerPt);
                                                const pts12 = Math.ceil((s.precio / 0.12) / safeMoneyPerPt);
                                                const gasto10 = pts10 * safeMoneyPerPt;
                                                const realPct = gasto10 > 0 ? (s.costoRef / gasto10) * 100 : 0;
                                                const minCover = margenBruto > 0 ? Math.ceil((s.costoRef / (margenBruto / 100)) / 100) * 100 : 0;
                                                return (
                                                    <tr key={s.label} className="bg-white">
                                                        <td className="p-3 font-bold text-slate-900">
                                                            {s.label}
                                                            <span className="block text-[10px] font-medium text-slate-500">{s.nota}</span>
                                                        </td>
                                                        <td className="p-3 font-mono">
                                                            <b>${s.precio.toLocaleString('es-AR')}</b>
                                                            <span className="block text-[10px] text-slate-400">Costo ${s.costoRef.toLocaleString('es-AR')}</span>
                                                        </td>
                                                        <td className="p-3 font-mono font-bold text-slate-600">{pts8.toLocaleString('es-AR')} pts</td>
                                                        <td className="p-3 font-mono font-black text-indigo-700 bg-indigo-50/50">
                                                            {pts10.toLocaleString('es-AR')} pts
                                                            <span className="block text-[10px] font-sans font-normal text-indigo-500">Gasta ${gasto10.toLocaleString('es-AR')}</span>
                                                        </td>
                                                        <td className="p-3 font-mono font-bold text-slate-600">{pts12.toLocaleString('es-AR')} pts</td>
                                                        <td className="p-3 font-black text-emerald-700">{realPct.toFixed(1)}% s/vta</td>
                                                        <td className="p-3 font-mono font-bold text-orange-700">${minCover.toLocaleString('es-AR')}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    )}

                    {tab === 'escasez' && (
                        <div className="space-y-5">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-5 space-y-2">
                                    <h4 className="font-black text-sm text-emerald-900 flex items-center gap-2">
                                        <CheckCircle size={17} className="text-emerald-600" />
                                        1. Base siempre disponible (Stock alto: 999 en Catálogo)
                                    </h4>
                                    <p className="text-xs text-emerald-950/80 leading-relaxed">
                                        Poné stock alto en <b>Vouchers ($2.000 con Compra Mínima)</b> y en tu <b>Gancho rápido (Queso Rayado)</b>. Así el cliente nunca entra a la PWA y ve el catálogo vacío, vos siempre salís ganando por la compra mínima y <b>no tenés que estar cargando stock manual cada semana</b>.
                                    </p>
                                </div>

                                <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-5 space-y-2">
                                    <h4 className="font-black text-sm text-amber-900 flex items-center gap-2">
                                        <AlertTriangle size={17} className="text-amber-600" />
                                        2. Premios Estrella con cupo real (Stock: 5 a 15 u./mes)
                                    </h4>
                                    <p className="text-xs text-amber-950/80 leading-relaxed">
                                        En tus pastas estrella (<b>Ñoquis</b> o <b>Sorrentinos Franccesca</b>) cargá pocas unidades mensuales en Fidelidad. En la PWA del socio dice <i>“Disponibles: X unidades”</i>, generando urgencia real para volver pronto o aprovechar tus días x2 sin perder confianza si se agotan.
                                    </p>
                                </div>
                            </div>

                            <div className="bg-slate-900 text-white rounded-2xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                                <div className="space-y-1.5">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Plantilla lista para aplicar y ajustar</span>
                                    <h4 className="text-lg font-black">Configuración Base Recomendada (Casa de Pastas)</h4>
                                    <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
                                        Carga automáticamente: <b>Facturación $5.000.000</b> (mostrador), <b>Presupuesto 3% ($150.000)</b>, <b>$100 = 1 Pt</b>, <b>Tasa Canje 80%</b>, <b>Margen Piso 40%</b>, <b>Umbral x6 ($12.000 mín.)</b> + 4 escalones reales: <i>Queso Rayado 100g</i>, <i>Voucher $2.000</i>, <i>Ravioles Franccesca</i> y <i>Ñoquis Franccesca</i> repartidos al 100%.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        onApplyPresetCasaPastas();
                                        onClose();
                                    }}
                                    className="shrink-0 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black px-5 py-3.5 rounded-xl text-xs flex items-center gap-2 transition-colors shadow-lg"
                                >
                                    <Sparkles size={16} /> Cargar Plantilla Base
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
