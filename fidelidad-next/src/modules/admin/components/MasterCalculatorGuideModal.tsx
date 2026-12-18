import React, { useState } from 'react';
import { HelpCircle, X, BookOpen, Grid, Sparkles, CheckCircle, AlertTriangle, TrendingUp, Receipt, Trash2 } from 'lucide-react';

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

interface PercentInputProps {
    value: number;
    onChange: (val: number) => void;
    min?: number;
    max?: number;
    step?: number;
    placeholder?: string;
    className?: string;
}

/** Editable numeric percentage field allowing free typing (e.g. 43, 45) before clamping on blur. */
export const PercentInput = ({
    value,
    onChange,
    min = 1,
    max = 99,
    step = 0.5,
    placeholder,
    className = 'w-14 px-1.5 py-0.5 text-right text-xs font-black bg-white border border-slate-300 rounded-md text-slate-800 outline-none focus:border-indigo-500'
}: PercentInputProps) => {
    const [draft, setDraft] = useState<string>(String(value));
    const [focused, setFocused] = useState(false);

    React.useEffect(() => {
        if (!focused) setDraft(String(value));
    }, [value, focused]);

    const commitClamped = (raw: string) => {
        const parsed = parseFloat(raw.replace(',', '.'));
        if (Number.isNaN(parsed)) {
            setDraft(String(value));
            return;
        }
        const clamped = Math.min(max, Math.max(min, Number(parsed.toFixed(2))));
        onChange(clamped);
        setDraft(String(clamped));
    };

    return (
        <span className="inline-flex items-center gap-0.5">
            <input
                type="number"
                min={min}
                max={max}
                step={step}
                value={focused ? draft : String(value)}
                placeholder={placeholder}
                onFocus={() => {
                    setFocused(true);
                    setDraft(String(value));
                }}
                onChange={(e) => {
                    const next = e.target.value;
                    setDraft(next);
                    const parsed = parseFloat(next.replace(',', '.'));
                    if (!Number.isNaN(parsed) && parsed > 0 && parsed <= max) {
                        onChange(Number(parsed.toFixed(2)));
                    }
                }}
                onBlur={(e) => {
                    setFocused(false);
                    commitClamped(e.target.value);
                }}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commitClamped(draft);
                    }
                }}
                className={className}
            />
            <span className="text-[11px] font-black text-slate-500">%</span>
        </span>
    );
};

interface MarginMatrixRow {
    margen: number;
    etiqueta: string;
    factorSugerido: number;
    destacado?: boolean;
    custom?: boolean;
}

const samePct = (a: number, b: number) => Math.abs(a - b) < 0.01;
const suggestSafeFactor = (margen: number) => (margen >= 55 ? 4 : margen >= 45 ? 5 : 6);

const MARGIN_MATRIX_ROWS: MarginMatrixRow[] = [
    { margen: 30, etiqueta: 'Margen ajustado', factorSugerido: 6 },
    { margen: 35, etiqueta: 'Margen medio-bajo', factorSugerido: 6 },
    { margen: 40, etiqueta: 'Tu piso general (casi toda la mercadería)', factorSugerido: 6, destacado: true },
    { margen: 45, etiqueta: 'Mixto con mejor renta', factorSugerido: 5 },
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
    const [tab, setTab] = useState<'formulas' | 'matriz' | 'escasez' | 'historia'>('formulas');
    const [storyMargin, setStoryMargin] = useState<number>(40);
    const [finalAMinBuy, setFinalAMinBuy] = useState<number>(7500);
    const [customMargins, setCustomMargins] = useState<number[]>([]);
    const [hiddenMargins, setHiddenMargins] = useState<number[]>([]);
    const [newMarginDraft, setNewMarginDraft] = useState<string>('');

    const handleAddCustomMargin = () => {
        const parsed = parseFloat(newMarginDraft.replace(',', '.'));
        if (Number.isNaN(parsed)) return;
        const clean = Math.min(95, Math.max(5, Number(parsed.toFixed(2))));
        setHiddenMargins((prev) => prev.filter((m) => !samePct(m, clean)));
        const existsInBase = MARGIN_MATRIX_ROWS.some((r) => samePct(r.margen, clean));
        const existsInCustom = customMargins.some((m) => samePct(m, clean));
        if (!existsInBase && !existsInCustom) {
            setCustomMargins((prev) => [...prev, clean]);
        }
        setNewMarginDraft('');
    };

    const handleDeleteMatrixRow = (margen: number) => {
        setCustomMargins((prev) => prev.filter((m) => !samePct(m, margen)));
        const isBase = MARGIN_MATRIX_ROWS.some((r) => samePct(r.margen, margen));
        const isLoadedCalc = margenBruto > 0 && samePct(margenBruto, margen);
        if (isBase || isLoadedCalc) {
            setHiddenMargins((prev) => (prev.some((m) => samePct(m, margen)) ? prev : [...prev, margen]));
        }
    };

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
                    <button
                        type="button"
                        onClick={() => setTab('historia')}
                        className={`px-4 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-2 transition-colors ${tab === 'historia' ? 'bg-white text-indigo-700 border border-slate-200 border-b-white -mb-px' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                        <Receipt size={15} /> 4. Historia Real (Caso María)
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

                    {tab === 'matriz' && (() => {
                        const candidates: MarginMatrixRow[] = [...MARGIN_MATRIX_ROWS];
                        customMargins.forEach((m) => {
                            if (!candidates.some((r) => samePct(r.margen, m))) {
                                candidates.push({
                                    margen: m,
                                    etiqueta: 'Agregado por vos',
                                    factorSugerido: suggestSafeFactor(m),
                                    custom: true
                                });
                            }
                        });
                        if (margenBruto > 0 && !candidates.some((r) => samePct(r.margen, margenBruto))) {
                            candidates.push({
                                margen: margenBruto,
                                etiqueta: 'Cargado en calculadora',
                                factorSugerido: suggestSafeFactor(margenBruto)
                            });
                        }
                        const matrixRows = candidates
                            .filter((r) => !hiddenMargins.some((h) => samePct(h, r.margen)))
                            .sort((a, b) => a.margen - b.margen);

                        return (
                        <div className="space-y-6">
                            {/* Tabla 1: Márgenes vs Factor Multiplicador */}
                            <div>
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                    <div>
                                        <h4 className="text-sm font-black text-slate-900">Tabla 1: Matriz de Seguridad para Vouchers (según tu Margen Bruto)</h4>
                                        <p className="text-xs text-slate-500">Calcula el punto de empate y cuánto ganás en caja con un Voucher de $2.000 usando tu Multiplicador actual (<b>x{umbralMultiplicador}</b>).</p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
                                            <span className="text-[11px] font-bold text-slate-600">Agregar %:</span>
                                            <input
                                                type="number"
                                                min={5}
                                                max={95}
                                                step={0.5}
                                                value={newMarginDraft}
                                                onChange={(e) => setNewMarginDraft(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        handleAddCustomMargin();
                                                    }
                                                }}
                                                placeholder="ej. 43"
                                                className="w-16 px-1.5 py-0.5 bg-white border border-slate-300 rounded text-xs font-black text-slate-800 outline-none focus:border-indigo-500"
                                            />
                                            <button
                                                type="button"
                                                onClick={handleAddCustomMargin}
                                                className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-black text-[11px] transition-colors"
                                            >
                                                + Agregar
                                            </button>
                                        </div>
                                        {customMargins.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setCustomMargins([])}
                                                className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] transition-colors"
                                            >
                                                Limpiar pruebas
                                            </button>
                                        )}
                                        {hiddenMargins.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setHiddenMargins([])}
                                                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 font-bold text-[11px] transition-colors"
                                            >
                                                Restaurar base
                                            </button>
                                        )}
                                        <div className="flex items-center gap-1">
                                            <span className="text-slate-500 font-bold">Factor:</span>
                                            {[4, 5, 6, 7, 8].map((f) => (
                                                <button
                                                    key={f}
                                                    type="button"
                                                    onClick={() => onApplyFactor(f)}
                                                    className={`px-2 py-1 rounded-lg font-black border transition-colors ${umbralMultiplicador === f ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
                                                >
                                                    x{f}
                                                </button>
                                            ))}
                                        </div>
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
                                            {matrixRows.length === 0 ? (
                                                <tr className="bg-white">
                                                    <td colSpan={6} className="p-6 text-center text-slate-500">
                                                        No hay casos en la tabla.{' '}
                                                        <button
                                                            type="button"
                                                            onClick={() => setHiddenMargins([])}
                                                            className="font-black text-indigo-600 hover:underline ml-1"
                                                        >
                                                            Restaurar casos base
                                                        </button>
                                                    </td>
                                                </tr>
                                            ) : matrixRows.map((row) => {
                                                const cost = Number((100 - row.margen).toFixed(2));
                                                const eq = 100 / row.margen;
                                                const spend = 2000 * umbralMultiplicador;
                                                const roiAtCurrent = (spend - 2000) - (spend * (cost / 100));
                                                const isCurrent = samePct(margenBruto, row.margen);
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
                                                            <div className="inline-flex items-center gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onApplyMargin(row.margen)}
                                                                    className={`px-3 py-1.5 rounded-lg font-bold text-[11px] transition-colors ${isCurrent ? 'bg-indigo-600 text-white' : 'bg-slate-100 hover:bg-indigo-100 text-slate-700 hover:text-indigo-700'}`}
                                                                >
                                                                    {isCurrent ? 'Activo' : `Usar ${row.margen}%`}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleDeleteMatrixRow(row.margen)}
                                                                    title={`Borrar caso ${row.margen}%`}
                                                                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                                                                >
                                                                    <Trash2 size={14} />
                                                                </button>
                                                            </div>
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
                        );
                    })()}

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

                    {tab === 'historia' && (() => {
                        const scCostPct = Number((100 - storyMargin).toFixed(2));
                        const purchases = [
                            { visita: 'Alta en el Club', monto: 0, pts: 100, saldo: 100, nota: 'Bono bienvenida' },
                            { visita: 'Compra 1', monto: 18000, pts: 180, saldo: 280 },
                            { visita: 'Compra 2', monto: 22000, pts: 220, saldo: 500 },
                            { visita: 'Compra 3', monto: 20000, pts: 200, saldo: 700 }
                        ];
                        const subTotalSales = 60000;
                        const subTotalCost = Math.round(subTotalSales * (scCostPct / 100));
                        const subTotalProfit = subTotalSales - subTotalCost;

                        // Final A: Ravioles Franccesca (700 pts, costo real $2.600) + Compra Minima configurable ($7.500 o $0 retiro directo)
                        const aMinBuy = finalAMinBuy;
                        const aMinCost = Math.round(aMinBuy * (scCostPct / 100));
                        const aMinProfit = aMinBuy - aMinCost;
                        const aPrizeCost = 2600;
                        const aDay4Net = aMinProfit - aPrizeCost;
                        const aTotalCash = subTotalSales + aMinBuy;
                        const aTotalCost = subTotalCost + aMinCost + aPrizeCost;
                        const aTotalNet = aTotalCash - aTotalCost;
                        const aCededPct = (aPrizeCost / aTotalCash) * 100;
                        const aRemainingMarginPct = (aTotalNet / aTotalCash) * 100;

                        // Final B: Voucher $2.000 (550 pts) + Compra Minima $12.000 (x6)
                        const bBasket = 12000;
                        const bVoucher = 2000;
                        const bCashIn = bBasket - bVoucher;
                        const bBasketCost = Math.round(bBasket * (scCostPct / 100));
                        const bDay4Net = bCashIn - bBasketCost;
                        const bTotalList = subTotalSales + bBasket;
                        const bTotalCash = subTotalSales + bCashIn;
                        const bTotalCost = subTotalCost + bBasketCost;
                        const bTotalNet = bTotalCash - bTotalCost;
                        const bCededPct = (bVoucher / bTotalList) * 100;
                        const bRemainingMarginPct = (bTotalNet / bTotalList) * 100;
                        const cededLow = Math.min(bCededPct, aCededPct);
                        const cededHigh = Math.max(bCededPct, aCededPct);
                        const marginLow = Math.min(aRemainingMarginPct, bRemainingMarginPct);
                        const marginHigh = Math.max(aRemainingMarginPct, bRemainingMarginPct);

                        return (
                            <div className="space-y-5">
                                {/* Intro + Selector de margen */}
                                <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-50/70 border border-indigo-100 rounded-2xl p-4">
                                    <div>
                                        <h4 className="text-sm font-black text-slate-900">La historia completa de María: cuánto cedés realmente en toda su trayectoria</h4>
                                        <p className="text-xs text-slate-600 mt-0.5">
                                            Regla: <b>$100 = 1 punto</b> · Asumiendo en todas sus compras tu piso del <b>{storyMargin}% de margen</b> (costo {scCostPct}%). Si además lleva pastas Franccesca (&gt;50%), ganás todavía más.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-xs shrink-0">
                                        <span className="font-bold text-slate-600">Margen piso:</span>
                                        {[40, 43, 45, 50].map((m) => (
                                            <button
                                                key={m}
                                                type="button"
                                                onClick={() => setStoryMargin(m)}
                                                className={`px-2.5 py-1 rounded-lg font-black border transition-colors ${Math.abs(storyMargin - m) < 0.01 ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
                                            >
                                                {m}%
                                            </button>
                                        ))}
                                        <PercentInput
                                            value={storyMargin}
                                            onChange={setStoryMargin}
                                            min={5}
                                            max={95}
                                            step={0.5}
                                            className="w-14 px-1.5 py-1 text-right text-xs font-black bg-white border border-indigo-300 rounded-lg text-indigo-700 outline-none focus:border-indigo-500"
                                        />
                                    </div>
                                </div>

                                {/* Parte 1: Tabla de 3 compras previas */}
                                <div>
                                    <h5 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-2">Parte 1 · Las 3 compras previas de María antes del canje</h5>
                                    <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                                        <table className="w-full text-left text-xs">
                                            <thead className="bg-slate-100 text-slate-600 font-black uppercase text-[10px]">
                                                <tr>
                                                    <th className="p-3">Visita</th>
                                                    <th className="p-3">Compra</th>
                                                    <th className="p-3">Tu Costo ({scCostPct}%)</th>
                                                    <th className="p-3">Tu Ganancia ({storyMargin}%)</th>
                                                    <th className="p-3">Puntos sumados</th>
                                                    <th className="p-3 text-right">Saldo acumulado</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {purchases.map((p) => {
                                                    const c = Math.round(p.monto * (scCostPct / 100));
                                                    const g = p.monto - c;
                                                    return (
                                                        <tr key={p.visita} className="bg-white">
                                                            <td className="p-3 font-bold text-slate-800">
                                                                {p.visita}
                                                                {p.nota && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold">{p.nota}</span>}
                                                            </td>
                                                            <td className="p-3 font-mono font-bold text-slate-900">{p.monto > 0 ? `$${p.monto.toLocaleString('es-AR')}` : '—'}</td>
                                                            <td className="p-3 font-mono text-slate-500">{p.monto > 0 ? `$${c.toLocaleString('es-AR')}` : '—'}</td>
                                                            <td className="p-3 font-mono font-bold text-emerald-700">{p.monto > 0 ? `+$${g.toLocaleString('es-AR')}` : '—'}</td>
                                                            <td className="p-3 font-mono font-bold text-indigo-700">+{p.pts} pts</td>
                                                            <td className="p-3 text-right font-mono font-black text-slate-900">{p.saldo} pts</td>
                                                        </tr>
                                                    );
                                                })}
                                                <tr className="bg-slate-50 font-black">
                                                    <td className="p-3 text-slate-900">Subtotal antes del canje</td>
                                                    <td className="p-3 font-mono text-slate-900">${subTotalSales.toLocaleString('es-AR')}</td>
                                                    <td className="p-3 font-mono text-slate-600">${subTotalCost.toLocaleString('es-AR')}</td>
                                                    <td className="p-3 font-mono text-emerald-700">+${subTotalProfit.toLocaleString('es-AR')}</td>
                                                    <td className="p-3 font-mono text-indigo-700">600 + 100 pts</td>
                                                    <td className="p-3 text-right font-mono text-slate-900">700 pts</td>
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                </div>

                                {/* Parte 2: Visita 4 (Dos finales posibles) */}
                                <div>
                                    <h5 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-2">Parte 2 · Visita 4: Día del canje (dos finales posibles)</h5>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        {/* Opción A: Premio físico */}
                                        <div className="border border-pink-200 bg-pink-50/30 rounded-2xl p-5 space-y-3">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <h6 className="font-black text-sm text-pink-950">Final A · Ravioles Franccesca (700 pts)</h6>
                                                <div className="flex items-center gap-1 bg-white border border-pink-200 rounded-lg p-0.5 text-[10px] font-black">
                                                    <button
                                                        type="button"
                                                        onClick={() => setFinalAMinBuy(7500)}
                                                        className={`px-2 py-0.5 rounded transition-colors ${finalAMinBuy > 0 ? 'bg-pink-600 text-white' : 'text-pink-800 hover:bg-pink-50'}`}
                                                    >
                                                        Mín. $7.500
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setFinalAMinBuy(0)}
                                                        className={`px-2 py-0.5 rounded transition-colors ${finalAMinBuy === 0 ? 'bg-pink-600 text-white' : 'text-pink-800 hover:bg-pink-50'}`}
                                                    >
                                                        Directo ($0)
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="bg-white rounded-xl p-3 border border-pink-100 text-xs space-y-1 text-slate-700">
                                                <p className="font-bold text-slate-900">Qué pasa ese día en el mostrador:</p>
                                                <p>• Se lleva <b>1 caja de Ravioles gratis</b> (vidriera $6.900 · te cuesta <b>${aPrizeCost.toLocaleString('es-AR')}</b>).</p>
                                                {finalAMinBuy > 0 ? (
                                                    <>
                                                        <p>• Para destrabar el canje, compra mínimo <b>${aMinBuy.toLocaleString('es-AR')}</b> (ej. salsa/queso):</p>
                                                        <p className="pl-2">Cobrás <b>${aMinBuy.toLocaleString('es-AR')}</b> − Costo ({scCostPct}%) <b>${aMinCost.toLocaleString('es-AR')}</b> = Ganás <b>+${aMinProfit.toLocaleString('es-AR')}</b>.</p>
                                                        <p className={`font-black pt-1 border-t border-slate-100 ${aDay4Net >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                                                            → Balance solo de la Visita 4: +${aMinProfit.toLocaleString('es-AR')} − ${aPrizeCost.toLocaleString('es-AR')} = {aDay4Net >= 0 ? '+' : ''}${aDay4Net.toLocaleString('es-AR')}
                                                        </p>
                                                    </>
                                                ) : (
                                                    <>
                                                        <p>• Retiro directo <b>sin compra mínima</b> ($0 ese día en caja; no ingresa plata nueva en ese ticket).</p>
                                                        <p className="font-black pt-1 border-t border-slate-100 text-amber-700">
                                                            → Ticket aislado del día 4: −${aPrizeCost.toLocaleString('es-AR')} (ya pre-pagado con los +${subTotalProfit.toLocaleString('es-AR')} de las compras 1 a 3)
                                                        </p>
                                                    </>
                                                )}
                                            </div>
                                            <div className="bg-slate-900 text-white rounded-xl p-3.5 text-xs space-y-1">
                                                <p className="font-black text-emerald-300">Cierre completo Visitas 1 a 4:</p>
                                                <p>• Total cobrado en caja: <b>${aTotalCash.toLocaleString('es-AR')}</b> · Costo total c/ premio: <b>${aTotalCost.toLocaleString('es-AR')}</b></p>
                                                <p>• Ganancia neta final en tu bolsillo: <b className="text-emerald-300">+${aTotalNet.toLocaleString('es-AR')}</b></p>
                                                <p className="pt-1 border-t border-slate-700 text-slate-200">
                                                    <b>¿Cuánto cediste realmente de cada compra?</b> ${aPrizeCost.toLocaleString('es-AR')} ÷ ${aTotalCash.toLocaleString('es-AR')} = <b className="text-amber-300">{aCededPct.toFixed(2)}%</b> (apenas <b>${Math.round(aCededPct * 100)}</b> cada $10.000). Tu margen real quedó en <b>{aRemainingMarginPct.toFixed(2)}%</b> limpios.
                                                </p>
                                            </div>
                                        </div>

                                        {/* Opción B: Voucher */}
                                        <div className="border border-amber-200 bg-amber-50/40 rounded-2xl p-5 space-y-3">
                                            <div className="flex items-center justify-between gap-2">
                                                <h6 className="font-black text-sm text-amber-950">Final B · Voucher ${bVoucher.toLocaleString('es-AR')} (550 pts)</h6>
                                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">Compra Mín. ${bBasket.toLocaleString('es-AR')} (x6)</span>
                                            </div>
                                            <div className="bg-white rounded-xl p-3 border border-amber-100 text-xs space-y-1 text-slate-700">
                                                <p className="font-bold text-slate-900">Qué pasa ese día en el mostrador:</p>
                                                <p>• Lleva mercadería por <b>${bBasket.toLocaleString('es-AR')}</b>, aplica Voucher <b>−${bVoucher.toLocaleString('es-AR')}</b>.</p>
                                                <p>• Te paga neto en caja: <b>${bCashIn.toLocaleString('es-AR')}</b> (no genera faltante de arqueo).</p>
                                                <p>• Costo de esos ${bBasket.toLocaleString('es-AR')} ({scCostPct}%): <b>${bBasketCost.toLocaleString('es-AR')}</b>.</p>
                                                <p className="font-black pt-1 border-t border-slate-100 text-emerald-700">
                                                    → Ganancia solo de la Visita 4 (ROI): +${bDay4Net.toLocaleString('es-AR')} limpios (+ suma 100 pts → saldo 250 pts)
                                                </p>
                                            </div>
                                            <div className="bg-slate-900 text-white rounded-xl p-3.5 text-xs space-y-1">
                                                <p className="font-black text-emerald-300">Cierre completo Visitas 1 a 4:</p>
                                                <p>• Total lista: ${bTotalList.toLocaleString('es-AR')} · Cobrado neto: <b>${bTotalCash.toLocaleString('es-AR')}</b> · Costo: <b>${bTotalCost.toLocaleString('es-AR')}</b></p>
                                                <p>• Ganancia neta final en tu bolsillo: <b className="text-emerald-300">+${bTotalNet.toLocaleString('es-AR')}</b></p>
                                                <p className="pt-1 border-t border-slate-700 text-slate-200">
                                                    <b>¿Cuánto cediste realmente de cada compra?</b> ${bVoucher.toLocaleString('es-AR')} ÷ ${bTotalList.toLocaleString('es-AR')} = <b className="text-amber-300">{bCededPct.toFixed(2)}%</b> (apenas <b>${Math.round(bCededPct * 100)}</b> cada $10.000). Tu margen real quedó en <b>{bRemainingMarginPct.toFixed(2)}%</b> y ya quedó con 250 pts para volver.
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs text-emerald-950 font-medium">
                                    <b>Conclusión práctica:</b> con tu piso del <b>{storyMargin}%</b>, nunca ponés plata de más: por cada $100 vendidos separás apenas <b>${cededLow.toFixed(2)}</b> a <b>${cededHigh.toFixed(2)}</b> para pagar el premio y conservás <b>{marginLow.toFixed(1)}–{marginHigh.toFixed(1)}%</b> de ganancia neta{finalAMinBuy > 0 ? ' (y con compra mínima incluso la Visita 4 te deja saldo positivo en caja)' : ' incluso en retiro directo sin compra mínima'}.
                                </div>
                            </div>
                        );
                    })()}
                </div>
            </div>
        </div>
    );
};
