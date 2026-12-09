import React, { useState, useEffect, useRef } from 'react';
import { 
  CreditCard, 
  Banknote, 
  Smartphone, 
  CheckCircle2, 
  X, 
  Receipt, 
  Printer, 
  ShieldCheck,
  SplitSquareVertical,
  Download,
  UserCheck
} from 'lucide-react';
import { Table, TableItem, TenantInfo, UserProfile } from '../types';
import { generateHaciendaXmlV44, downloadXmlFile, buildClaveYConsecutivo, reserveConsecutivoNumber } from '../services/haciendaXml';
import { cashShiftService } from '../services/cashShiftService';
import { haciendaService } from '../services/haciendaService';
import { inventoryService } from '../services/inventoryService';
import { printerService } from '../services/printerService';
import { getTenantItem } from '../services/tenantStorage';
import { buildInvoiceEffectOperationId, calculateHaciendaTotals } from '../services/haciendaRules';
import { localDB } from '../services/db';
import { PosNotification } from './NotificationToast';
import { buildOrderPaymentOperationId, isWholeOrderPayment } from '../services/paymentOrder';

interface QuickPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  table: Table;
  tenant: TenantInfo;
  subAccountId?: number | 'ALL';
  dinerName?: string;
  onPaymentComplete: (method: string, amount: number, serverOrderClosed: boolean) => void | Promise<void>;
  onNotify?: (notif: PosNotification) => void;
  staffList?: UserProfile[];
}

type PaymentMode = 'single' | 'mixed';
type SingleMethod = 'Tarjeta' | 'Efectivo' | 'Efectivo USD' | 'SINPE Móvil' | 'Crédito Funcionario';

export const QuickPaymentModal: React.FC<QuickPaymentModalProps> = ({
  isOpen,
  onClose,
  table,
  tenant,
  subAccountId = 'ALL',
  dinerName,
  onPaymentComplete,
  onNotify,
  staffList = []
}) => {
  const currentRegister = cashShiftService.getCurrentRegister();
  const terminalCode = currentRegister.terminalCode || '00001';
  const branchCode = currentRegister.branchCode || '001';

  // Mode: Single method or Mixed payment
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('single');
  const [singleMethod, setSingleMethod] = useState<SingleMethod>('Tarjeta');

  // Single payment inputs
  const [cashReceived, setCashReceived] = useState<string>('');
  const [usdReceived, setUsdReceived] = useState<string>('');
  const [exchangeRate, setExchangeRate] = useState<number>(510);
  const [sinpeRef, setSinpeRef] = useState<string>('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');

  // Mixed payment inputs
  const [mixedCash, setMixedCash] = useState<number>(0);
  const [mixedCashGiven, setMixedCashGiven] = useState<number>(0);
  const [mixedCard, setMixedCard] = useState<number>(0);
  const [mixedSinpe, setMixedSinpe] = useState<number>(0);

  // Status states
  const [isProcessing, setIsProcessing] = useState(false);
  const processingLockRef = useRef(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState('');
  const [showReceiptView, setShowReceiptView] = useState(false);
  const [paymentSynced, setPaymentSynced] = useState(false);
  const [paymentServerClosedOrder, setPaymentServerClosedOrder] = useState<boolean | null>(null);
  const [clave50Digitos, setClave50Digitos] = useState('');
  const [generatedXml, setGeneratedXml] = useState('');
  const [consecutivo, setConsecutivo] = useState('');

  const rawItems = table?.activeOrder?.items || [];
  const items: TableItem[] = subAccountId === 'ALL'
    ? rawItems
    : rawItems.filter(i => (i.subAccountId || 1) === subAccountId);
  const closesWholeOrder = isWholeOrderPayment(subAccountId, rawItems, items);

  const isSimplified = tenant.taxRegime === 'SIMPLIFIED';
  const calculatedTaxes = calculateHaciendaTotals(items, {
    simplified: isSimplified,
    includeService10: tenant.includeService10ByDefault ?? true
  });
  const subtotal = calculatedTaxes.subtotal;
  const ivaTotal = calculatedTaxes.taxTotal;
  const iva13 = calculatedTaxes.taxByRate['0.13'] || 0;
  const iva4 = calculatedTaxes.taxByRate['0.04'] || 0;
  const iva2 = calculatedTaxes.taxByRate['0.02'] || 0;
  const iva1 = calculatedTaxes.taxByRate['0.01'] || 0;
  const servicio10 = calculatedTaxes.service10;
  const total = tenant.roundToInteger === false ? calculatedTaxes.total : Math.round(calculatedTaxes.total);

  // Opción de emitir a Hacienda (DGT) o solo ticket interno de caja
  const [emitToHacienda, setEmitToHacienda] = useState<boolean>(() => {
    if (tenant.taxRegime === 'SIMPLIFIED') return false;
    try {
      const saved = localStorage.getItem('saborai_pos_emit_hacienda');
      if (saved !== null) return saved === 'true';
    } catch {}
    return true;
  });

  const handleToggleHacienda = (val: boolean) => {
    setEmitToHacienda(val);
    try {
      localStorage.setItem('saborai_pos_emit_hacienda', String(val));
    } catch {}
  };

  useEffect(() => {
    if (isOpen) {
      setPaymentMode('single');
      setSingleMethod('Tarjeta');
      setCashReceived('');
      setUsdReceived('');
      setSinpeRef('');
      setSelectedEmployeeId('');
      setMixedCash(0);
      setMixedCashGiven(0);
      setMixedCard(0);
      setMixedSinpe(0);
      setShowReceiptView(false);
      setPaymentSynced(false);
      setPaymentServerClosedOrder(null);
      setIsProcessing(false);
      processingLockRef.current = false;
      setGeneratedXml('');

      if (isSimplified) {
        setEmitToHacienda(false);
      } else {
        try {
          const saved = localStorage.getItem('saborai_pos_emit_hacienda');
          if (saved !== null) setEmitToHacienda(saved === 'true');
        } catch {}
      }
      
      // Fetch daily exchange rate from Hacienda API
      fetch('https://api.hacienda.go.cr/indicadores/tc')
        .then(res => res.json())
        .then(data => {
          if (data && data.compra && data.compra.valor) {
            setExchangeRate(data.compra.valor);
          }
        })
        .catch(err => console.error("Error fetching TC", err));
    }
  }, [isOpen, total]);

  // Single cash calculations
  const singleCashGivenNum = parseFloat(cashReceived) || 0;
  const singleCashUsdGivenNum = parseFloat(usdReceived) || 0;
  const singleCashUsdInCrc = Math.round(singleCashUsdGivenNum * exchangeRate);
  
  const singleChangeDue = singleMethod === 'Efectivo USD' 
    ? Math.max(0, singleCashUsdInCrc - total) 
    : Math.max(0, singleCashGivenNum - total);

  // Mixed payment calculations
  const mixedTotalAssigned = mixedCash + mixedCard + mixedSinpe;
  const mixedRemaining = Math.max(0, total - mixedTotalAssigned);
  const mixedChangeDue = Math.max(0, mixedCashGiven - mixedCash);

  // Quick distribution helpers for Mixed payment
  const handleSetHalfAndHalf = () => {
    const half = Math.round(total / 2);
    setMixedCash(half);
    setMixedCashGiven(half);
    setMixedCard(total - half);
    setMixedSinpe(0);
  };

  const handleFillRemainingCard = () => {
    const need = total - (mixedCash + mixedSinpe);
    setMixedCard(Math.max(0, need));
  };

  const handleFillRemainingCash = () => {
    const need = total - (mixedCard + mixedSinpe);
    setMixedCash(Math.max(0, need));
    if (mixedCashGiven < need) {
      setMixedCashGiven(Math.max(0, need));
    }
  };

  const handleFillRemainingSinpe = () => {
    const need = total - (mixedCash + mixedCard);
    setMixedSinpe(Math.max(0, need));
  };

  const canSubmit = () => {
    if (paymentMode === 'single') {
      if (singleMethod === 'Efectivo') {
        return singleCashGivenNum >= total;
      }
      if (singleMethod === 'Efectivo USD') {
        return singleCashUsdInCrc >= total;
      }
      if (singleMethod === 'Crédito Funcionario') {
        return selectedEmployeeId !== '';
      }
      return true;
    } else {
      return Math.round(mixedTotalAssigned * 100) === Math.round(total * 100);
    }
  };

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (processingLockRef.current || isProcessing) return;
    if (!canSubmit()) return;

    const isOffline = !localDB.isOnline();
    if (isOffline) {
      onNotify?.({
        id: `offline_payment_blocked_${Date.now()}`,
        type: 'HACIENDA_UPDATE',
        title: 'Pago requiere validación en línea',
        message: 'Conecta el POS para verificar el saldo en el servidor antes de registrar el pago o cerrar la orden.',
        timestamp: new Date()
      });
      return;
    }

    processingLockRef.current = true;
    setIsProcessing(true);

    const emissionDate = new Date();
    const docType = 'TE' as const; // Consumidor final sin identificar => Tiquete Electrónico
    
    // Obtener la cédula del emisor más fresca (de la configuración guardada o del tenant)
    let savedLocalHc: any = null;
    try {
      const saved = getTenantItem<any>('hacienda_config', tenant.id);
      if (saved) savedLocalHc = saved;
    } catch {}
    const effectiveCedula = savedLocalHc?.cedulaEmisor || tenant.haciendaConfig?.cedulaEmisor || tenant.cedulaJuridica;

    let reservedNumber: number;
    if (emitToHacienda && !isSimplified) {
      try {
        reservedNumber = await haciendaService.reserveConsecutiveNumber(branchCode, terminalCode, docType);
      } catch (error) {
        processingLockRef.current = false;
        setIsProcessing(false);
        onNotify?.({
          id: `quick_sequence_${Date.now()}`,
          type: 'HACIENDA_UPDATE',
          title: 'No se pudo reservar el consecutivo',
          message: error instanceof Error ? error.message : 'No se inicia el cobro sin un consecutivo seguro.',
          timestamp: new Date()
        });
        return;
      }
    } else {
      reservedNumber = reserveConsecutivoNumber(branchCode, terminalCode, docType);
    }

    const { clave: generatedClave, consecutivo: generatedConsecutivo } = buildClaveYConsecutivo({
      cedula: effectiveCedula,
      branchCode,
      terminalCode,
      tipo: docType,
      numero: reservedNumber,
      fecha: emissionDate
    });
    setClave50Digitos(generatedClave);
    setConsecutivo(generatedConsecutivo);

    // Prepare the local cash-shift breakdown; record it only after payment validation.
    let cashAmt = 0;
    let cardAmt = 0;
    let sinpeAmt = 0;
    
    // Si NO es crédito de funcionario, afecta la caja
    const isCreditoFuncionario = paymentMode === 'single' && singleMethod === 'Crédito Funcionario';
    
    if (!isCreditoFuncionario) {
      if (paymentMode === 'single') {
        if (singleMethod === 'Efectivo' || singleMethod === 'Efectivo USD') cashAmt = total;
        else if (singleMethod === 'Tarjeta') cardAmt = total;
        else sinpeAmt = total;
      } else {
        cashAmt = mixedCash;
        cardAmt = mixedCard;
        sinpeAmt = mixedSinpe;
      }

    }

    // Hacienda Simulation Integration
    const invoiceObj: any = {
      clave50Digitos: generatedClave,
      consecutivo: generatedConsecutivo,
      emisor: {
        nombre: tenant.name,
        cedulaJuridica: effectiveCedula,
        nombreComercial: "Saborai POS",
        correo: tenant.email,
        sucursal: branchCode,
        terminal: terminalCode
      },
      receptor: {
        nombre: isCreditoFuncionario 
          ? `[CRÉDITO FUNCIONARIO] ${staffList.find(s => s.id === selectedEmployeeId)?.name || 'Desconocido'}`
          : "Cliente General Contado",
        tipoIdentificacion: '01-Fisica',
        identificacion: '',
        correo: ''
      },
      tipoDocumento: docType,
      condicionVenta: isCreditoFuncionario ? '04-Credito' : '01-Efectivo',
      medioPago: paymentMode === 'single' ? (singleMethod === 'Efectivo USD' ? 'Efectivo' : singleMethod === 'Crédito Funcionario' ? 'Otros' : singleMethod) : 'Mixto',
      pagos: isCreditoFuncionario ? [] : [
        { tipo: 'efectivo', monto: cashAmt },
        { tipo: 'tarjeta', monto: cardAmt },
        { tipo: 'sinpe', monto: sinpeAmt }
      ],
      moneda: 'CRC',
      tipoCambio: 1.0,
      items,
      subtotal,
      iva13,
      iva4,
      iva2,
      iva1,
      ivaTotal,
      servicio10,
      totalComprobante: total,
      estadoHacienda: 'PROCESANDO',
      fechaEmision: emissionDate.toISOString()
    };

    const paymentRows = paymentMode === 'single'
      ? [{
          amount: total,
          method: singleMethod === 'Tarjeta' ? 'CARD' : singleMethod === 'SINPE Móvil' ? 'SINPE' : singleMethod === 'Crédito Funcionario' ? 'CREDIT' : 'CASH',
          reference: sinpeRef || undefined,
          provider: singleMethod === 'Crédito Funcionario' ? 'STAFF_CREDIT' : 'POS'
        }]
      : [
          { amount: mixedCash, method: 'CASH', provider: 'POS' },
          { amount: mixedCard, method: 'CARD', provider: 'POS' },
          { amount: mixedSinpe, method: 'SINPE', reference: sinpeRef || undefined, provider: 'POS' }
        ].filter(payment => payment.amount > 0);

    const shouldQueueInvoice = isOffline || isSimplified || !emitToHacienda;
    const paymentOperationId = buildOrderPaymentOperationId(
      tenant.id,
      table.activeOrder?.orderNumber || '',
      subAccountId
    );
    const tableOperationId = buildInvoiceEffectOperationId(tenant.id, generatedClave, 'UPDATE_TABLE');
    const inventoryItems = items.map(item => ({
      menuItemId: item.id,
      name: item.name,
      quantity: item.quantity
    }));

    // Persist first, then require the server's atomic balance check before any local close-side effects.
    try {
      await localDB.enqueueOfflineAction(
        'UPDATE_TABLE',
        table,
        `Mesa ${table.name}: preparar orden antes de registrar el pago`,
        tenant.id,
        tableOperationId
      );
      await localDB.enqueueOfflineAction(
        'PAYMENT',
        {
          orderNumber: table.activeOrder?.orderNumber,
          closeOrder: closesWholeOrder,
          accountId: subAccountId === 'ALL' ? 'ALL' : String(subAccountId),
          tableNumber: table.number,
          payments: paymentRows,
          total,
          currency: 'CRC',
          occurredAt: emissionDate.toISOString()
        },
        `Pago pendiente de confirmación para ${table.name || 'Mesa'}`,
        tenant.id,
        paymentOperationId,
        tableOperationId
      );
    } catch (error) {
      onNotify?.({
        id: `quick_payment_queue_error_${generatedClave}`,
        type: 'SYNC_ERROR',
        title: 'No se pudo respaldar el pago',
        message: error instanceof Error ? error.message : 'No se pudo guardar el pago. Verifica el estado antes de volver a cobrar.',
        timestamp: new Date()
      });
      setIsProcessing(false);
      processingLockRef.current = false;
      return;
    }

    let confirmedByServer = false;
    let serverClosedOrder: boolean | null = null;
    try {
      await localDB.syncAllPending(tenant.id);
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const queued = await localDB.getAllItems<any>('sync_queue');
        const paymentAction = queued.find(action => action.id === paymentOperationId);
        if (paymentAction?.status === 'SYNCED') {
          const serverResult = paymentAction.serverResult as { orderClosed?: unknown } | undefined;
          if (typeof serverResult?.orderClosed !== 'boolean') {
            throw new Error('El servidor no devolvió el estado confirmado de cierre de la orden.');
          }
          serverClosedOrder = serverResult.orderClosed;
          confirmedByServer = true;
          break;
        }
        if (paymentAction?.status === 'FAILED') {
          throw new Error(paymentAction.lastError || 'El servidor rechazó la validación del saldo.');
        }
        if (paymentAction?.status === 'PENDING' && paymentAction.lastError) {
          throw new Error(paymentAction.lastError);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!confirmedByServer) throw new Error('El servidor aún no confirmó el pago. No cierres ni vuelvas a cobrar esta cuenta; verifica la sincronización.');
    } catch (error) {
      onNotify?.({
        id: `quick_payment_server_rejected_${generatedClave}`,
        type: 'SYNC_ERROR',
        title: 'Pago no confirmado por el servidor',
        message: error instanceof Error ? error.message : 'No se confirmó el saldo. La vista de cobro permanece abierta.',
        timestamp: new Date()
      });
      setIsProcessing(false);
      processingLockRef.current = false;
      return;
    }

    setPaymentSynced(confirmedByServer);
    setPaymentServerClosedOrder(serverClosedOrder);
    if (!isCreditoFuncionario) {
      cashShiftService.recordSalePayment({
        cashAmount: cashAmt,
        cardAmount: cardAmt,
        sinpeAmount: sinpeAmt,
        subtotal,
        tax: ivaTotal,
        service10: servicio10,
        registerId: currentRegister.id,
        tenantId: tenant.id,
        actor: staffList.find(staff => staff.id === selectedEmployeeId) || staffList[0],
        reference: generatedClave
      });
    }

    try {
      await localDB.enqueueOfflineAction(
        'DEDUCT_INVENTORY',
        { orderNumber: table.activeOrder?.orderNumber, items: inventoryItems, occurredAt: emissionDate.toISOString() },
        `Inventario pendiente de descuento para ${table.name || 'Mesa'}`,
        tenant.id,
        buildInvoiceEffectOperationId(tenant.id, generatedClave, 'DEDUCT_INVENTORY')
      );
      if (shouldQueueInvoice) {
        await localDB.enqueueOfflineAction(
          'EMIT_INVOICE',
          {
            orderNumber: table.activeOrder?.orderNumber,
            clave: generatedClave,
            consecutivo: generatedConsecutivo,
            documentType: docType,
            total,
            invoiceData: invoiceObj,
            xmlContent: undefined,
            occurredAt: emissionDate.toISOString()
          },
          `Comprobante pendiente para ${table.name || 'Mesa'}`,
          tenant.id,
          buildInvoiceEffectOperationId(tenant.id, generatedClave, 'EMIT_INVOICE')
        );
      }
      if (localDB.isOnline()) await localDB.syncAllPending(tenant.id);
    } catch (error) {
      onNotify?.({
        id: `quick_payment_effects_queue_error_${generatedClave}`,
        type: 'SYNC_ERROR',
        title: 'Pago confirmado; quedan efectos pendientes',
        message: error instanceof Error ? error.message : 'No se pudieron guardar los efectos secundarios del pago.',
        timestamp: new Date()
      });
    }

    if (emitToHacienda && !isSimplified) {
      const xml = generateHaciendaXmlV44(invoiceObj, tenant);
      invoiceObj.xmlContent = xml;
      setGeneratedXml(xml);

      haciendaService.emitInvoice(invoiceObj, (status, detail) => {
        let msg = detail || '';
        if (status === 'RECHAZADO' && detail && detail.includes('-408')) {
          msg = 'Error -408 en Hacienda: El Código de Actividad no coincide con su registro en ATV. Vaya a Ajustes → Hacienda y seleccione su actividad inscrita en ATV.';
        } else if (status === 'ACEPTADO') {
          msg = `Hacienda aceptó la factura ${generatedClave.slice(-6)}`;
        }
        if (onNotify) {
          onNotify({
            id: `hacienda_${Date.now()}`,
            type: status === 'ACEPTADO' ? 'ORDER_READY' : status === 'RECHAZADO' ? 'NEW_ORDER' : 'HACIENDA_UPDATE',
            title: status === 'ACEPTADO' ? '✅ Factura Aceptada' : status === 'RECHAZADO' ? '❌ Factura Rechazada (DGT)' : '⏳ Procesando DGT...',
            message: msg || `Enviando XML a Hacienda...`,
            station: 'Bar',
            tableNumber: table.number,
            server: 'Sistema',
            timestamp: new Date()
          });
        }
      });
    } else {
      setGeneratedXml('');
    }

    // Deduct ingredients from inventory
    try {
      inventoryService.deductItemsStock(
        items.map(it => ({ name: it.name, quantity: it.quantity })),
        `VENTA-${generatedConsecutivo || 'POS'}`
      );
    } catch (e) {
      console.warn('Error al descontar inventario en pago rápido:', e);
    }

    // Cash drawer kick if cash was part of payment
    if (cashAmt > 0) {
      try {
        printerService.openCashDrawer();
      } catch (e) {
        console.warn('Error al abrir cajón de dinero:', e);
      }
    }

    setTimeout(() => {
      setIsProcessing(false);
      processingLockRef.current = false;
      setShowReceiptView(true);

      // Trigger automatic print
      setTimeout(() => {
        try {
          window.print();
        } catch {
          // ignore if print blocked
        }
      }, 500);
    }, 700);
  };

  const handleFinalizeAndClose = async () => {
    if (isFinalizing) return;
    let methodSummary = '';
    if (paymentMode === 'single') {
      methodSummary = singleMethod;
    } else {
      const parts = [];
      if (mixedCash > 0) parts.push(`Efectivo ₡${mixedCash.toLocaleString()}`);
      if (mixedCard > 0) parts.push(`Tarjeta ₡${mixedCard.toLocaleString()}`);
      if (mixedSinpe > 0) parts.push(`SINPE ₡${mixedSinpe.toLocaleString()}`);
      methodSummary = `Mixto (${parts.join(' + ')})`;
    }

    setIsFinalizing(true);
    setFinalizeError('');
    try {
      let serverClosedOrder = paymentServerClosedOrder;
      if (serverClosedOrder === null) {
        const operationId = buildOrderPaymentOperationId(tenant.id, table.activeOrder?.orderNumber || '', subAccountId);
        const queued = await localDB.getAllItems<any>('sync_queue');
        const paymentAction = queued.find(action => action.id === operationId);
        const serverResult = paymentAction?.serverResult as { orderClosed?: unknown } | undefined;
        if (paymentAction?.status !== 'SYNCED' || typeof serverResult?.orderClosed !== 'boolean') {
          throw new Error('La orden seguirá abierta hasta que el servidor confirme el pago y su saldo.');
        }
        serverClosedOrder = serverResult.orderClosed;
        setPaymentSynced(true);
        setPaymentServerClosedOrder(serverClosedOrder);
      }
      if (serverClosedOrder === null) throw new Error('El servidor no confirmó el estado de cierre de la orden.');
      await onPaymentComplete(methodSummary, total, serverClosedOrder);
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo guardar el cierre de la comanda.';
      setFinalizeError(message);
      onNotify?.({
        id: `payment_finalize_error_${Date.now()}`,
        type: 'HACIENDA_UPDATE',
        title: 'No se guardó el cierre',
        message: 'La vista de recibo permanece abierta. Revisa el estado de la mesa antes de cerrar.',
        timestamp: new Date()
      });
    } finally {
      setIsFinalizing(false);
    }
  };

  const handleDownloadXmlInvoice = () => {
    if (!generatedXml) return;
    downloadXmlFile(generatedXml, `Factura_${consecutivo}.xml`);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-white border border-stone-200 rounded-3xl p-6 sm:p-7 max-w-xl w-full shadow-2xl relative space-y-4 max-h-[95vh] overflow-y-auto">
        
        {/* Close button */}
        <button
          onClick={showReceiptView ? handleFinalizeAndClose : onClose}
          disabled={showReceiptView && isFinalizing}
          className="absolute top-5 right-5 p-1 rounded-xl text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-stone-900 text-[#a9b994] flex items-center justify-center font-bold">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-black text-stone-900 leading-tight">Cobrar Cuenta & Factura</h3>
            <p className="text-xs text-stone-500">
              {table.name} • {subAccountId === 'ALL' ? 'Cuenta Completa' : `Cuenta de ${dinerName || `Cuenta ${subAccountId}`}`}
            </p>
          </div>
        </div>

        {/* ===================== VIEW 1: RECEIPT & PRINT CONFIRMATION ===================== */}
        {showReceiptView ? (
          <div className="space-y-4 animate-in zoom-in-95 duration-200">
            
            {/* Success Alert */}
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between text-xs text-emerald-900">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>
                  <strong>{paymentSynced ? '¡Pago confirmado por el servidor!' : 'Pago guardado localmente.'}</strong>{' '}
                  {paymentSynced
                    ? emitToHacienda
                      ? 'La validación del saldo fue aceptada; el comprobante sigue su proceso de emisión.'
                      : 'La validación del saldo fue aceptada; se generó un ticket interno.'
                    : 'Queda pendiente de validación al recuperar la conexión; no uses otra terminal para cobrar esta cuenta.'}
                </span>
              </div>
            </div>

            {/* Printable Thermal Receipt Container */}
            <div className="printable-invoice bg-stone-50 border border-stone-300 rounded-2xl p-5 font-mono text-[11px] leading-tight text-black max-w-[340px] mx-auto shadow-sm">
              <div className="text-center space-y-1 pb-2 border-b border-dashed border-stone-400">
                <div className="font-black text-sm tracking-wider">SABORAI POS</div>
                <div className="font-bold uppercase text-[11px]">{tenant.name}</div>
                <div>Cédula Jurídica: {tenant.cedulaJuridica}</div>
                <div>{tenant.location}</div>
                <div>Tel: {tenant.phone}</div>
              </div>

              <div className="py-2 border-b border-dashed border-stone-400 space-y-0.5 text-[10px]">
                <div className="font-bold text-center uppercase">
                  {isSimplified 
                    ? 'COMPROBANTE RÉGIMEN SIMPLIFICADO' 
                    : emitToHacienda 
                      ? 'TIQUETE ELECTRÓNICO v4.4' 
                      : 'TICKET DE CAJA / RECIBO INTERNO'}
                </div>
                <div>Consecutivo: {consecutivo}</div>
                <div>Fecha: {new Date().toLocaleDateString('es-CR')} {new Date().toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}</div>
                <div>Mesa: {table.name}</div>
                <div>Cliente: Cliente General Contado</div>
              </div>

              {/* Items List */}
              <div className="py-2 border-b border-dashed border-stone-400 space-y-1">
                <div className="flex justify-between font-bold text-[9px] uppercase">
                  <span>Cant / Descrip</span>
                  <span>Total</span>
                </div>
                {items.map((it, idx) => (
                  <div key={idx} className="flex flex-col">
                    <div className="flex justify-between">
                      <span>{it.quantity}x {it.name.substring(0, 20)}</span>
                      <span>₡{(it.price * it.quantity).toLocaleString()}</span>
                    </div>
                    {it.selectedModifiers && it.selectedModifiers.length > 0 && (
                      <div className="text-[8px] text-stone-600 pl-3 leading-tight italic">
                        {it.selectedModifiers.map(m => m.choiceName).join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Totals Breakdown */}
              <div className="py-2 border-b border-dashed border-stone-400 space-y-0.5 text-right">
                <div className="flex justify-between">
                  <span>SUBTOTAL:</span>
                  <span>₡{subtotal.toLocaleString()}</span>
                </div>
                {!isSimplified ? (
                  <>
                    {Object.entries(calculatedTaxes.taxByRate)
                      .filter(([rate, amount]) => Number(rate) > 0 && amount > 0)
                      .map(([rate, amount]) => (
                        <div key={rate} className="flex justify-between">
                          <span>IVA {(Number(rate) * 100).toLocaleString('es-CR')}%:</span>
                          <span>₡{amount.toLocaleString()}</span>
                        </div>
                      ))}
                    <div className="flex justify-between font-semibold">
                      <span>IVA TOTAL:</span>
                      <span>₡{ivaTotal.toLocaleString()}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-[9px] text-stone-600">
                    <span>IVA (0%):</span>
                    <span>EXENTO / RÉGIMEN SIMPLIFICADO</span>
                  </div>
                )}
                <div className="flex justify-between font-bold">
                  <span>SERVICIO 10% (LEY 4946):</span>
                  <span>₡{servicio10.toLocaleString()}</span>
                </div>
                <div className="flex justify-between font-black text-sm pt-1 border-t border-dashed border-stone-400">
                  <span>TOTAL PAGADO:</span>
                  <span>₡{total.toLocaleString()}</span>
                </div>
              </div>

              {/* Payment Methods Applied (Single or Mixed breakdown) */}
              <div className="py-2 border-b border-dashed border-stone-400 space-y-0.5 text-[10px]">
                <div className="font-bold uppercase text-[9px] text-stone-600">DESGLOSE DE PAGO:</div>
                {paymentMode === 'single' ? (
                  <>
                    <div className="flex justify-between">
                      <span>{singleMethod}:</span>
                      <span>₡{total.toLocaleString()}</span>
                    </div>
                    {singleMethod === 'Efectivo' && (
                      <div className="flex justify-between text-stone-600">
                        <span>Recibido / Cambio:</span>
                        <span>₡{singleCashGivenNum.toLocaleString()} / ₡{singleChangeDue.toLocaleString()}</span>
                      </div>
                    )}
                    {singleMethod === 'Efectivo USD' && (
                      <div className="flex justify-between text-stone-600">
                        <span>Recibido (USD) / Cambio (CRC):</span>
                        <span>${singleCashUsdGivenNum.toLocaleString()} / ₡{singleChangeDue.toLocaleString()}</span>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {mixedCash > 0 && (
                      <div className="flex justify-between">
                        <span>Efectivo:</span>
                        <span>₡{mixedCash.toLocaleString()} (Vuelto: ₡{mixedChangeDue.toLocaleString()})</span>
                      </div>
                    )}
                    {mixedCard > 0 && (
                      <div className="flex justify-between">
                        <span>Tarjeta Crédito/Débito:</span>
                        <span>₡{mixedCard.toLocaleString()}</span>
                      </div>
                    )}
                    {mixedSinpe > 0 && (
                      <div className="flex justify-between">
                        <span>SINPE Móvil Bancario:</span>
                        <span>₡{mixedSinpe.toLocaleString()}</span>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Clave Hacienda / Nota Régimen */}
              <div className="pt-2 text-center text-[7px] text-stone-600 break-all space-y-1">
                {isSimplified ? (
                  <>
                    <div className="font-bold text-[8px] uppercase">Régimen de Tributación Simplificada DGT</div>
                    <div>Ley N° 4946: 10% de Servicio incluido para meseros</div>
                  </>
                ) : emitToHacienda ? (
                  <div>Clave Hacienda: {clave50Digitos}</div>
                ) : (
                  <div>* Comprobante para control interno de caja *</div>
                )}
                <div className="font-bold text-[8px] text-stone-800">¡Gracias por su visita a {tenant.name}!</div>
              </div>
            </div>

            {/* Print & Close Actions */}
            <div className={`grid grid-cols-1 ${generatedXml ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2 pt-2`}>
              <button
                type="button"
                onClick={() => window.print()}
                className="py-3 px-3 bg-white border border-stone-300 hover:bg-stone-50 text-stone-800 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-xs"
              >
                <Printer className="w-4 h-4 text-[#588157]" />
                <span>Re-imprimir</span>
              </button>

              {generatedXml ? (
                <button
                  type="button"
                  onClick={handleDownloadXmlInvoice}
                  className="py-3 px-3 bg-white border border-stone-300 hover:bg-stone-50 text-stone-800 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                >
                  <Download className="w-4 h-4 text-[#588157]" />
                  <span>Bajar XML</span>
                </button>
              ) : null}

              {finalizeError && <p className="col-span-full text-xs font-semibold text-red-700">{finalizeError}</p>}
              <button
                type="button"
                onClick={handleFinalizeAndClose}
                disabled={isFinalizing}
                className="py-3 px-3 bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs"
              >
                <CheckCircle2 className="w-4 h-4 text-[#a9b994]" />
                <span>{isFinalizing ? 'Guardando…' : 'Finalizar y Salir'}</span>
              </button>
            </div>

          </div>
        ) : (
          /* ===================== VIEW 2: PAYMENT CONFIGURATION ===================== */
          <form onSubmit={handleProcessPayment} className="space-y-4">
            
            {/* Total to pay banner */}
            <div className="p-4 rounded-2xl bg-stone-900 text-white flex items-center justify-between shadow-xs">
              <div>
                <span className="text-[10px] uppercase font-bold text-[#a9b994] block">
                  {isSimplified 
                    ? 'Total de la Cuenta (Régimen Simplificado • 10% Serv Ley 4946):' 
                    : 'Total de la Cuenta (IVA por tasa + 10% servicio):'}
                </span>
                <span className="text-2xl sm:text-3xl font-black tracking-tight">
                  ₡{total.toLocaleString()}
                </span>
              </div>
              <span className="text-xs text-stone-300 font-semibold px-2.5 py-1 rounded-lg bg-white/10 border border-white/10">
                {items.length} ítems
              </span>
            </div>

            {/* Selector Opción A: Emitir a Hacienda (v4.4) vs Solo Ticket de Caja Interno */}
            <div className="flex items-center justify-between p-3 sm:p-3.5 rounded-2xl bg-stone-50 border border-stone-200">
              <div className="flex items-center gap-3">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                  emitToHacienda ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-200 text-stone-600'
                }`}>
                  {emitToHacienda ? <ShieldCheck className="w-5 h-5" /> : <Receipt className="w-5 h-5" />}
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-stone-900 leading-tight">
                      {emitToHacienda ? 'Emitir a Hacienda DGT (v4.4)' : 'Solo Ticket de Caja Interno'}
                    </span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${
                      emitToHacienda ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-200 text-stone-700'
                    }`}>
                      {emitToHacienda ? 'Oficial DGT' : 'Control Interno'}
                    </span>
                  </div>
                  <span className="text-[11px] text-stone-500 block mt-0.5">
                    {emitToHacienda 
                      ? 'Firma y transmite el Tiquete Electrónico oficial a Hacienda CR.' 
                      : 'Cierre rápido local sin firma ni envío a Hacienda.'}
                  </span>
                </div>
              </div>

              {/* Interruptor Switch */}
              <button
                type="button"
                onClick={() => handleToggleHacienda(!emitToHacienda)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  emitToHacienda ? 'bg-emerald-600' : 'bg-stone-300'
                }`}
                title={emitToHacienda ? 'Desactivar emisión a Hacienda' : 'Activar emisión a Hacienda'}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                    emitToHacienda ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Mode Toggle: Pago Único vs Pago Mixto */}
            <div className="flex items-center gap-1.5 bg-stone-100 p-1 rounded-2xl border border-stone-200/80">
              <button
                type="button"
                onClick={() => setPaymentMode('single')}
                className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all ${
                  paymentMode === 'single'
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                Pago Único (1 Método)
              </button>

              <button
                type="button"
                onClick={() => {
                  setPaymentMode('mixed');
                  if (mixedTotalAssigned === 0) {
                    handleSetHalfAndHalf();
                  }
                }}
                className={`flex-1 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  paymentMode === 'mixed'
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                <SplitSquareVertical className="w-3.5 h-3.5 text-[#588157]" />
                <span>Pago Mixto (Efectivo + Tarjeta)</span>
              </button>
            </div>

            {/* ================= PAGO ÚNICO ================= */}
            {paymentMode === 'single' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <button
                    type="button"
                    onClick={() => setSingleMethod('Tarjeta')}
                    className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center justify-center gap-1 ${
                      singleMethod === 'Tarjeta'
                        ? 'bg-stone-900 border-stone-900 text-white shadow-xs'
                        : 'bg-white border-stone-200 text-stone-600 hover:border-stone-400'
                    }`}
                  >
                    <CreditCard className={`w-5 h-5 ${singleMethod === 'Tarjeta' ? 'text-[#a9b994]' : 'text-stone-500'}`} />
                    <span className="text-xs font-bold">Tarjeta</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSingleMethod('Efectivo')}
                    className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center justify-center gap-1 ${
                      singleMethod === 'Efectivo'
                        ? 'bg-stone-900 border-stone-900 text-white shadow-xs'
                        : 'bg-white border-stone-200 text-stone-600 hover:border-stone-400'
                    }`}
                  >
                    <Banknote className={`w-5 h-5 ${singleMethod === 'Efectivo' ? 'text-[#a9b994]' : 'text-stone-500'}`} />
                    <span className="text-xs font-bold">Efectivo ₡</span>
                  </button>
                  
                  <button
                    type="button"
                    onClick={() => setSingleMethod('Efectivo USD')}
                    className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center justify-center gap-1 ${
                      singleMethod === 'Efectivo USD'
                        ? 'bg-stone-900 border-stone-900 text-white shadow-xs'
                        : 'bg-white border-stone-200 text-stone-600 hover:border-stone-400'
                    }`}
                  >
                    <Banknote className={`w-5 h-5 ${singleMethod === 'Efectivo USD' ? 'text-[#a9b994]' : 'text-stone-500'}`} />
                    <span className="text-xs font-bold">Efectivo $</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSingleMethod('SINPE Móvil')}
                    className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center justify-center gap-1 ${
                      singleMethod === 'SINPE Móvil'
                        ? 'bg-stone-900 border-stone-900 text-white shadow-xs'
                        : 'bg-white border-stone-200 text-stone-600 hover:border-stone-400'
                    }`}
                  >
                    <Smartphone className={`w-5 h-5 ${singleMethod === 'SINPE Móvil' ? 'text-[#a9b994]' : 'text-stone-500'}`} />
                    <span className="text-xs font-bold">SINPE</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSingleMethod('Crédito Funcionario')}
                    className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center justify-center gap-1 ${
                      singleMethod === 'Crédito Funcionario'
                        ? 'bg-stone-900 border-stone-900 text-white shadow-xs'
                        : 'bg-white border-stone-200 text-stone-600 hover:border-stone-400'
                    }`}
                  >
                    <UserCheck className={`w-5 h-5 ${singleMethod === 'Crédito Funcionario' ? 'text-[#a9b994]' : 'text-stone-500'}`} />
                    <span className="text-[10px] sm:text-xs font-bold leading-tight">Crédito<br/>Funcionario</span>
                  </button>
                </div>

                {singleMethod === 'Crédito Funcionario' && (
                  <div className="p-4 bg-stone-50 rounded-2xl border border-stone-200 space-y-2.5">
                    <label className="block text-xs font-bold text-stone-600 mb-1">
                      Seleccionar Funcionario
                    </label>
                    <select
                      value={selectedEmployeeId}
                      onChange={(e) => setSelectedEmployeeId(e.target.value)}
                      className="w-full px-3.5 py-3 rounded-xl border border-stone-300 bg-white text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#588157]/40 text-sm font-medium"
                    >
                      <option value="">-- Seleccionar --</option>
                      {staffList.map(staff => (
                        <option key={staff.id} value={staff.id}>{staff.name} ({staff.role})</option>
                      ))}
                    </select>
                    <p className="text-[10px] text-stone-500 leading-tight">
                      * Este cobro NO se reflejará en el dinero de caja, pero la factura se guardará a nombre del funcionario.
                    </p>
                  </div>
                )}

                {singleMethod === 'Efectivo USD' && (
                  <div className="p-4 bg-stone-50 rounded-2xl border border-stone-200 space-y-2.5">
                    <div className="flex justify-between items-center text-xs font-bold text-stone-600 mb-2 border-b border-stone-200 pb-2">
                      <span>Tipo de Cambio Compra:</span>
                      <div className="flex items-center gap-1">
                        <span>₡</span>
                        <input 
                          type="number" 
                          value={exchangeRate}
                          onChange={e => setExchangeRate(Number(e.target.value))}
                          className="w-16 px-1.5 py-0.5 border border-stone-300 rounded text-stone-900 text-right"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-stone-600 uppercase mb-1">
                        Monto Recibido del Cliente (USD $)
                      </label>
                      <input
                        type="number"
                        placeholder={`$${(total / exchangeRate).toFixed(2)}`}
                        value={usdReceived}
                        onChange={(e) => setUsdReceived(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#588157]/40 bg-white"
                        autoFocus
                        required
                        step="0.01"
                      />
                    </div>

                    {singleCashUsdGivenNum > 0 && (
                      <div className="flex flex-col gap-1 text-xs pt-2 border-t border-stone-200">
                        <div className="flex justify-between items-center">
                          <span className="font-semibold text-stone-600">Equivalente en Colones:</span>
                          <span className="font-bold text-stone-800">₡{singleCashUsdInCrc.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between items-center">
                          <span className="font-semibold text-stone-600">Cambio / Vuelto en CRC:</span>
                          <span className={`text-base font-black ${singleChangeDue >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                            {singleCashUsdInCrc < total 
                              ? `Faltan ₡${(total - singleCashUsdInCrc).toLocaleString()}` 
                              : `₡${singleChangeDue.toLocaleString()}`}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {singleMethod === 'Efectivo' && (
                  <div className="p-4 bg-stone-50 rounded-2xl border border-stone-200 space-y-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-stone-600 uppercase mb-1">
                        Monto Recibido del Cliente (₡)
                      </label>
                      <input
                        type="number"
                        placeholder={`₡${total.toLocaleString()}`}
                        value={cashReceived}
                        onChange={(e) => setCashReceived(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#588157]/40 bg-white"
                        autoFocus
                        required
                      />
                    </div>

                    {singleCashGivenNum > 0 && (
                      <div className="flex justify-between items-center text-xs pt-1 border-t border-stone-200">
                        <span className="font-semibold text-stone-600">Cambio / Vuelto:</span>
                        <span className={`text-base font-black ${singleChangeDue >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                          {singleCashGivenNum < total 
                            ? `Faltan ₡${(total - singleCashGivenNum).toLocaleString()}` 
                            : `₡${singleChangeDue.toLocaleString()}`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {singleMethod === 'SINPE Móvil' && (
                  <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-emerald-950">Número SINPE Móvil Comercio:</span>
                      <span className="font-black text-emerald-900 text-sm">{tenant.phone}</span>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-emerald-900 uppercase mb-1">
                        Número de Comprobante / Referencia (Opcional)
                      </label>
                      <input
                        type="text"
                        placeholder="Ej. #REF-902834"
                        value={sinpeRef}
                        onChange={(e) => setSinpeRef(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-emerald-300 text-xs text-stone-900 bg-white focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {singleMethod === 'Tarjeta' && (
                  <div className="p-3 bg-stone-50 border border-stone-200 rounded-2xl text-xs text-stone-600 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#588157] shrink-0" />
                    <span>Cobro procesado mediante terminal datáfono bancario.</span>
                  </div>
                )}
              </div>
            )}

            {/* ================= PAGO MIXTO (COMBINADO) ================= */}
            {paymentMode === 'mixed' && (
              <div className="space-y-3.5 bg-stone-50 p-4 rounded-2xl border border-stone-200">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-stone-800 uppercase">
                    Distribuir Pago entre Métodos:
                  </span>
                  <button
                    type="button"
                    onClick={handleSetHalfAndHalf}
                    className="text-[11px] text-[#588157] font-bold hover:underline"
                  >
                    Dividir 50% / 50%
                  </button>
                </div>

                {/* 1. Efectivo in Mixed */}
                <div className="p-3 bg-white rounded-xl border border-stone-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <Banknote className="w-4 h-4 text-[#588157]" />
                      <span>1. Efectivo a Cobrar</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleFillRemainingCash}
                      className="text-[10px] font-bold text-stone-500 hover:text-stone-800 underline"
                    >
                      Poner restante
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] font-bold text-stone-400 block mb-0.5">Monto de la cuenta</span>
                      <input
                        type="number"
                        min={0}
                        value={mixedCash || ''}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value));
                          setMixedCash(val);
                          if (mixedCashGiven < val) setMixedCashGiven(val);
                        }}
                        placeholder="₡0"
                        className="w-full px-3 py-1.5 rounded-lg border border-stone-300 text-xs font-bold text-stone-900 focus:outline-none"
                      />
                    </div>

                    <div>
                      <span className="text-[10px] font-bold text-stone-400 block mb-0.5">Billete recibido</span>
                      <input
                        type="number"
                        min={0}
                        value={mixedCashGiven || ''}
                        onChange={(e) => setMixedCashGiven(Math.max(0, Number(e.target.value)))}
                        placeholder="₡0"
                        className="w-full px-3 py-1.5 rounded-lg border border-stone-300 text-xs font-bold text-stone-900 focus:outline-none"
                      />
                    </div>
                  </div>

                  {mixedCashGiven > mixedCash && mixedCash > 0 && (
                    <div className="text-[11px] text-emerald-800 font-bold text-right pt-0.5">
                      Vuelto en efectivo: ₡{mixedChangeDue.toLocaleString()}
                    </div>
                  )}
                </div>

                {/* 2. Tarjeta in Mixed */}
                <div className="p-3 bg-white rounded-xl border border-stone-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-[#588157]" />
                      <span>2. Tarjeta Crédito / Débito</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleFillRemainingCard}
                      className="text-[10px] font-bold text-stone-500 hover:text-stone-800 underline"
                    >
                      Poner restante
                    </button>
                  </div>

                  <input
                    type="number"
                    min={0}
                    value={mixedCard || ''}
                    onChange={(e) => setMixedCard(Math.max(0, Number(e.target.value)))}
                    placeholder="₡0"
                    className="w-full px-3 py-1.5 rounded-lg border border-stone-300 text-xs font-bold text-stone-900 focus:outline-none"
                  />
                </div>

                {/* 3. SINPE in Mixed */}
                <div className="p-3 bg-white rounded-xl border border-stone-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <Smartphone className="w-4 h-4 text-[#588157]" />
                      <span>3. SINPE Móvil</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleFillRemainingSinpe}
                      className="text-[10px] font-bold text-stone-500 hover:text-stone-800 underline"
                    >
                      Poner restante
                    </button>
                  </div>

                  <input
                    type="number"
                    min={0}
                    value={mixedSinpe || ''}
                    onChange={(e) => setMixedSinpe(Math.max(0, Number(e.target.value)))}
                    placeholder="₡0"
                    className="w-full px-3 py-1.5 rounded-lg border border-stone-300 text-xs font-bold text-stone-900 focus:outline-none"
                  />
                </div>

                {/* Mixed Balance Summary */}
                <div className="p-3 bg-white rounded-xl border border-stone-200 text-xs space-y-1">
                  <div className="flex justify-between font-semibold text-stone-600">
                    <span>Total Abonado:</span>
                    <span>₡{mixedTotalAssigned.toLocaleString()} de ₡{total.toLocaleString()}</span>
                  </div>

                  <div className="flex justify-between items-center font-bold pt-1 border-t border-stone-100">
                    <span>Faltante por cubrir:</span>
                    <span className={`text-sm ${mixedRemaining === 0 ? 'text-emerald-700' : 'text-amber-600 font-black'}`}>
                      {mixedRemaining === 0 ? '¡Completo ✓!' : `₡${mixedRemaining.toLocaleString()}`}
                    </span>
                  </div>
                </div>

              </div>
            )}

            {/* Action Submit & Print */}
            <button
              type="submit"
              disabled={isProcessing || !canSubmit()}
              className="w-full py-4 bg-stone-900 text-white rounded-2xl font-bold text-sm hover:bg-stone-800 disabled:opacity-40 transition-all flex items-center justify-center gap-2 shadow-xs"
            >
              {isProcessing ? (
                <span>{emitToHacienda ? 'Emitiendo Factura Hacienda CR...' : 'Registrando Pago en Caja...'}</span>
              ) : (
                <>
                  <Printer className="w-4 h-4 text-[#a9b994]" />
                  <span>
                    {emitToHacienda 
                      ? `Cobrar ₡${total.toLocaleString()} y Emitir a Hacienda` 
                      : `Cobrar ₡${total.toLocaleString()} e Imprimir Ticket`}
                  </span>
                </>
              )}
            </button>

          </form>
        )}

      </div>
    </div>
  );
};
