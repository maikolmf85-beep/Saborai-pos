import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Receipt, 
  DollarSign, 
  ArrowDownRight, 
  ArrowUpRight, 
  Clock, 
  User, 
  ShieldCheck, 
  Calculator, 
  CheckCircle2, 
  AlertTriangle, 
  History, 
  Sparkles, 
  Printer, 
  FileText,
  CreditCard,
  Smartphone,
  Coins,
  Banknote,
  KeyRound,
  AlertCircle,
  Monitor,
  Building2,
  Layers,
  Store,
  Pencil,
  Plus,
  Check,
  Trash2,
  LockKeyhole
} from 'lucide-react';
import { 
  CashShift, 
  CashMovement, 
  CashMovementType, 
  CashDenominationBreakdown, 
  ZReportData,
  CashRegister,
  ConsolidatedZReportData,
  DataphoneClosingEntry
} from '../types/cashShift';
import { UserProfile, TenantInfo } from '../types';
import { cashShiftService } from '../services/cashShiftService';
import { dailyCashService, DailyCashStatus } from '../services/dailyCashService';
import { auditService, AuditEvent } from '../services/auditService';
import { soundService } from '../services/soundEffects';
import { ConfirmDialog } from './ConfirmDialog';
import { getInitialShiftZones, normalizeSalonOptions } from '../services/shiftOpeningZones';

interface CashShiftModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenant: TenantInfo;
  tables: import('../types').Table[];
  currentUser: UserProfile | null;
  staffList: UserProfile[];
  onOpenZReport: (report: ZReportData) => void;
  onOpenConsolidatedZReport?: (report: ConsolidatedZReportData) => void;
  initialTab?: 'status' | 'movements' | 'close' | 'history' | 'audit' | 'registers';
  initialZone?: string;
  returnToFloorAfterOpen?: boolean;
}

export const CashShiftModal: React.FC<CashShiftModalProps> = ({
  isOpen,
  onClose,
  tenant,
  tables,
  currentUser,
  staffList,
  onOpenZReport,
  onOpenConsolidatedZReport,
  initialTab,
  initialZone,
  returnToFloorAfterOpen = false
}) => {
  const [activeTab, setActiveTab] = useState<'status' | 'movements' | 'close' | 'history' | 'audit' | 'registers'>('status');
  const [activeShift, setActiveShift] = useState<CashShift | null>(null);
  const [shiftsHistory, setShiftsHistory] = useState<CashShift[]>([]);
  const [registers, setRegisters] = useState<CashRegister[]>([]);
  const [selectedRegisterId, setSelectedRegisterId] = useState<string>('');
  const [historyFilterRegisterId, setHistoryFilterRegisterId] = useState<string>('ALL');
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [dailyCashStatus, setDailyCashStatus] = useState<DailyCashStatus | null>(null);
  const [dailyCashLoading, setDailyCashLoading] = useState(false);
  const [dailyCashBusy, setDailyCashBusy] = useState(false);
  const [dailyCashError, setDailyCashError] = useState<string | null>(null);
  const [openingShiftBusy, setOpeningShiftBusy] = useState(false);
  const [closingShiftBusy, setClosingShiftBusy] = useState(false);
  const dailyCashRequestRef = useRef(0);
  const dailyCashActionLockRef = useRef(false);
  const shiftActionLockRef = useRef(false);

  // Opening form state
  const [initialFloatInput, setInitialFloatInput] = useState<number>(50000);
  const [openingNotes, setOpeningNotes] = useState<string>('');
  const [openingCashier, setOpeningCashier] = useState<UserProfile | null>(currentUser);
  const [openingPin, setOpeningPin] = useState<string>('');
  const [openingZones, setOpeningZones] = useState<string[]>([]);
  const [openingError, setOpeningError] = useState<string | null>(null);

  // Movement (Egreso/Ingreso) form state
  const [showMovementForm, setShowMovementForm] = useState<boolean>(false);
  const [movementType, setMovementType] = useState<CashMovementType>('OUTFLOW');
  const [movementAmount, setMovementAmount] = useState<number>(10000);
  const [movementReason, setMovementReason] = useState<string>('');
  const [movementAuthorizedBy, setMovementAuthorizedBy] = useState<string>(currentUser?.name || 'Administrador');

  // Arqueo Ciego Form state
  const [denominations, setDenominations] = useState<CashDenominationBreakdown>({
    bills20000: 0,
    bills10000: 0,
    bills5000: 0,
    bills2000: 0,
    bills1000: 0,
    coins500: 0,
    coins100: 0,
    coins50: 0,
    coins25: 0,
    coins10: 0,
    coins5: 0,
    usdCashTotal: 0,
    usdExchangeRate: 515
  });
  
  // 4 Espacios para Ventas en Tarjeta (Multi-Datáfono para Negocios con Múltiples Terminales POS)
  const [dataphones, setDataphones] = useState<DataphoneClosingEntry[]>(() => {
    try {
      const saved = localStorage.getItem('saborai_dataphones_labels');
      if (saved) {
        const labels: string[] = JSON.parse(saved);
        if (Array.isArray(labels) && labels.length === 4) {
          return [
            { id: 'df_1', name: labels[0] || 'Datáfono 1 - BAC Credomatic', amount: 0 },
            { id: 'df_2', name: labels[1] || 'Datáfono 2 - Banco Nacional (BN)', amount: 0 },
            { id: 'df_3', name: labels[2] || 'Datáfono 3 - BCR / Promerica', amount: 0 },
            { id: 'df_4', name: labels[3] || 'Datáfono 4 - Datáfono Móvil / Otro', amount: 0 }
          ];
        }
      }
    } catch {}
    return [
      { id: 'df_1', name: 'Datáfono 1 - BAC Credomatic', amount: 0 },
      { id: 'df_2', name: 'Datáfono 2 - Banco Nacional (BN)', amount: 0 },
      { id: 'df_3', name: 'Datáfono 3 - BCR / Promerica', amount: 0 },
      { id: 'df_4', name: 'Datáfono 4 - Datáfono Móvil / Otro', amount: 0 }
    ];
  });

  const totalDataphonesCounted = dataphones.reduce((sum, d) => sum + (Number(d.amount) || 0), 0);

  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    type?: 'danger' | 'warning' | 'info';
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  const handleUpdateDataphoneAmount = (index: number, amount: number) => {
    setDataphones(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], amount: Math.max(0, amount) };
      return updated;
    });
  };

  const handleUpdateDataphoneName = (index: number, newName: string) => {
    setDataphones(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], name: newName };
      try {
        const labels = updated.map(u => u.name);
        localStorage.setItem('saborai_dataphones_labels', JSON.stringify(labels));
      } catch {}
      return updated;
    });
  };

  const [countedCardsInput, setCountedCardsInput] = useState<number>(0);
  const [countedSinpeInput, setCountedSinpeInput] = useState<number>(0);
  const [differenceJustification, setDifferenceJustification] = useState<string>('');
  const [closeError, setCloseError] = useState<string | null>(null);

  // Multi-Caja Editing and Quick Creation state (must be before any early return)
  const [editingRegisterId, setEditingRegisterId] = useState<string | null>(null);
  const [editRegisterName, setEditRegisterName] = useState<string>('');
  const [editRegisterTerminalCode, setEditRegisterTerminalCode] = useState<string>('');
  const [editRegisterZones, setEditRegisterZones] = useState<string[]>([]);
  const [showAddRegister, setShowAddRegister] = useState<boolean>(false);
  const [newRegisterName, setNewRegisterName] = useState<string>('');
  const [newRegisterTerminalCode, setNewRegisterTerminalCode] = useState<string>('');
  const [newRegisterZones, setNewRegisterZones] = useState<string[]>([]);
  const [newRegisterError, setNewRegisterError] = useState<string | null>(null);

  // Sync active shift on open
  useEffect(() => {
    if (isOpen) {
      if (initialTab) {
        setActiveTab(initialTab);
      }
      const regList = cashShiftService.getCashRegisters();
      setRegisters(regList);
      const curRegId = cashShiftService.getCurrentRegisterId() || (regList[0]?.id || 'caja-01');
      setSelectedRegisterId(curRegId);
      setOpeningPin('');
      setOpeningError(null);
      const matchedReg = regList.find(r => r.id === curRegId);
      const registerZones = matchedReg?.linkedZones?.length
        ? matchedReg.linkedZones
        : (matchedReg?.linkedZone ? [matchedReg.linkedZone] : []);
      const initialZones = getInitialShiftZones(tenant.zones, registerZones, initialZone);
      setOpeningZones(initialZones);
      refreshData(curRegId);
      setAuditEvents(auditService.get(tenant.id, { limit: 250 }));
      if (currentUser && currentUser.active !== false) {
        setOpeningCashier(currentUser);
      } else {
        setOpeningCashier(staffList.find(staff => staff.active !== false) || null);
      }
    }
  }, [isOpen, currentUser, initialTab, staffList, tenant.zones, initialZone]);

  useEffect(() => {
    if (!isOpen || !dailyCashService.supportsRemoteTenant(tenant.id) || !selectedRegisterId) {
      setDailyCashStatus(null);
      setDailyCashLoading(false);
      setDailyCashError(null);
      return;
    }

    let cancelled = false;
    let inFlight = false;
    setDailyCashStatus(null);
    setDailyCashError(null);

    const refresh = async () => {
      if (cancelled || inFlight || dailyCashActionLockRef.current) return;
      const register = cashShiftService.getCashRegisters().find(item => item.id === selectedRegisterId);
      if (!register) {
        setDailyCashError('No se encontró la caja seleccionada para consultar la sesión diaria.');
        return;
      }
      const requestId = ++dailyCashRequestRef.current;
      inFlight = true;
      setDailyCashLoading(true);
      try {
        const status = await dailyCashService.getStatus(tenant.id, register.id, register.branchId);
        if (!cancelled && requestId === dailyCashRequestRef.current) {
          setDailyCashStatus(status);
          setDailyCashError(null);
        }
      } catch (error: any) {
        if (!cancelled && requestId === dailyCashRequestRef.current) {
          setDailyCashError(error?.message || 'No se pudo consultar la sesión diaria en el servidor.');
        }
      } finally {
        inFlight = false;
        if (!cancelled && requestId === dailyCashRequestRef.current) setDailyCashLoading(false);
      }
    };

    void refresh();
    const interval = window.setInterval(() => void refresh(), 30000);
    window.addEventListener('focus', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [isOpen, tenant.id, selectedRegisterId]);

  const refreshData = (regId?: string) => {
    const targetRegId = regId || selectedRegisterId || cashShiftService.getCurrentRegisterId();
    const shift = cashShiftService.getActiveShift(targetRegId);
    setActiveShift(shift);
    setShiftsHistory(cashShiftService.getShiftsHistory());
    const regList = cashShiftService.getCashRegisters();
    setRegisters(regList);
    const targetReg = regList.find(r => r.id === targetRegId);
    if (targetReg && !shift) {
      const regZones = targetReg.linkedZones && targetReg.linkedZones.length > 0
        ? targetReg.linkedZones
        : (targetReg.linkedZone ? [targetReg.linkedZone] : []);
      setOpeningZones(getInitialShiftZones(tenant.zones, regZones, initialZone));
    }
    if (shift) {
      setCountedCardsInput(shift.systemSummary.cardSales);
      setCountedSinpeInput(shift.systemSummary.sinpeSales);
      // Auto-assign to Datáfono 1 if all dataphones are currently 0
      setDataphones(prev => {
        const allZero = prev.every(d => Number(d.amount || 0) === 0);
        if (allZero && shift.systemSummary.cardSales > 0) {
          return prev.map((d, idx) => idx === 0 ? { ...d, amount: shift.systemSummary.cardSales } : d);
        }
        return prev;
      });
    } else {
      setCountedCardsInput(0);
      setCountedSinpeInput(0);
      setDataphones(prev => prev.map(d => ({ ...d, amount: 0 })));
    }
  };

  const handleSelectRegister = (regId: string) => {
    cashShiftService.setCurrentRegisterId(regId);
    setSelectedRegisterId(regId);
    const reg = registers.find(r => r.id === regId);
    if (reg) {
      const regZones = reg.linkedZones && reg.linkedZones.length > 0
        ? reg.linkedZones
        : (reg.linkedZone ? [reg.linkedZone] : []);
      setOpeningZones(getInitialShiftZones(tenant.zones, regZones, initialZone));
    }
    refreshData(regId);
  };

  if (!isOpen) return null;

  const availableCashiers = staffList.filter(staff =>
    staff.active !== false && !(staff.id === currentUser?.id && currentUser.active === false)
  );
  if (currentUser && currentUser.active !== false && !availableCashiers.some(staff => staff.id === currentUser.id)) {
    availableCashiers.unshift(currentUser);
  }
  const selectedOpeningCashier = availableCashiers.find(staff => staff.id === openingCashier?.id)
    || availableCashiers[0]
    || null;
  const openingZoneOptions = normalizeSalonOptions(tenant.zones);
  const targetOpeningZone = initialZone
    ? openingZoneOptions.find(zone => zone.toLocaleLowerCase() === initialZone.trim().toLocaleLowerCase())
    : undefined;
  const targetOpeningZoneIsSelected = Boolean(targetOpeningZone && (
    openingZones.length === 0 || openingZones.includes(targetOpeningZone)
  ));

  // Handlers
  const handleOpenShiftSubmit = async () => {
    setOpeningError(null);

    const cashierToUse = selectedOpeningCashier;
    if (!cashierToUse) {
      setOpeningError('No hay colaboradores activos para asignar como responsables. Activa o registra un colaborador antes de abrir el turno.');
      soundService.playErrorBuzz();
      return;
    }

    if (!/^\d{4}$/.test(openingPin)) {
      setOpeningError('Ingresa el PIN de seguridad de 4 dígitos para autorizar la apertura.');
      soundService.playErrorBuzz();
      return;
    }

    const expectedPin = cashierToUse.pin || '1234';
    if (openingPin !== expectedPin) {
      setOpeningError('PIN de autorización incorrecto.');
      soundService.playErrorBuzz();
      return;
    }

    if (!Number.isFinite(initialFloatInput) || !Number.isInteger(initialFloatInput) || initialFloatInput < 0) {
      setOpeningError('El fondo inicial debe ser un monto entero igual o mayor que ₡0.');
      soundService.playErrorBuzz();
      return;
    }

    const regIdToUse = selectedRegisterId || currentRegisterObj?.id || cashShiftService.getCurrentRegisterId();
    const registerToOpen = registers.find(register => register.id === regIdToUse);
    if (!registerToOpen) {
      setOpeningError('No se encontró la caja seleccionada. Actualiza la configuración de cajas e inténtalo de nuevo.');
      soundService.playErrorBuzz();
      return;
    }
    if (!registerToOpen.isActive) {
      setOpeningError('Esta caja está inactiva. Actívala desde la configuración de cajas antes de abrir un turno.');
      soundService.playErrorBuzz();
      return;
    }

    if (dailyCashService.supportsRemoteTenant(tenant.id) && dailyCashStatus?.session?.status !== 'OPEN') {
      setOpeningError('Primero abre la caja diaria con “Abrir caja”; el turno se mantiene como una operación separada.');
      soundService.playErrorBuzz();
      return;
    }
    if (shiftActionLockRef.current) return;

    shiftActionLockRef.current = true;
    setOpeningShiftBusy(true);
    try {
      const validOpeningZones = getInitialShiftZones(tenant.zones, openingZones);
      const newShift = await cashShiftService.openShift(
        tenant,
        cashierToUse,
        initialFloatInput,
        openingNotes,
        regIdToUse,
        undefined,
        validOpeningZones
      );
      soundService.playSuccessChime();
      setOpeningPin('');
      setActiveShift(newShift);
      setActiveTab('status');
      setAuditEvents(auditService.get(tenant.id, { limit: 250 }));
      refreshData(regIdToUse);
      if (returnToFloorAfterOpen) onClose();
    } catch (err: any) {
      setOpeningError(err.message || 'Error al abrir caja.');
    } finally {
      shiftActionLockRef.current = false;
      setOpeningShiftBusy(false);
    }
  };

  const handleOpenDailyCash = async () => {
    if (dailyCashActionLockRef.current || activeShift) return;
    const register = cashShiftService.getCashRegisters().find(item => item.id === selectedRegisterId);
    if (!register) {
      setDailyCashError('No se encontró la caja seleccionada para abrir la caja diaria.');
      return;
    }
    dailyCashActionLockRef.current = true;
    const requestId = ++dailyCashRequestRef.current;
    setDailyCashBusy(true);
    setDailyCashError(null);
    try {
      const status = await dailyCashService.open(tenant.id, register.id, register.branchId);
      if (requestId === dailyCashRequestRef.current) setDailyCashStatus(status);
      soundService.playSuccessChime();
    } catch (error: any) {
      setDailyCashError(error?.message || 'No se pudo abrir la caja diaria. La apertura no se aplicó localmente.');
      soundService.playErrorBuzz();
    } finally {
      dailyCashActionLockRef.current = false;
      setDailyCashBusy(false);
    }
  };

  const handleRequestCloseDailyCash = () => {
    const session = dailyCashStatus?.session;
    if (!session || session.status !== 'OPEN') return;
    if (!session.canClose) {
      setDailyCashError('Solo la persona que abrió esta sesión diaria puede cerrarla.');
      return;
    }
    if (activeShift) {
      setDailyCashError('Cierra primero el turno de esta caja; la sesión diaria permanece abierta hasta entonces.');
      return;
    }

    const register = cashShiftService.getCashRegisters().find(item => item.id === selectedRegisterId);
    if (!register) {
      setDailyCashError('No se encontró la caja seleccionada para cerrar la caja diaria.');
      return;
    }
    setDailyCashError(null);
    setConfirmConfig({
      isOpen: true,
      title: '¿Cerrar caja diaria?',
      message: `Se cerrará la sesión diaria de ${register.name} correspondiente al ${session.businessDate}. El turno ya está separado y no se cerrará con esta acción.`,
      confirmLabel: 'Cerrar caja',
      type: 'warning',
      onConfirm: async () => {
        if (dailyCashActionLockRef.current) return;
        dailyCashActionLockRef.current = true;
        const requestId = ++dailyCashRequestRef.current;
        setDailyCashBusy(true);
        setDailyCashError(null);
        setConfirmConfig(previous => ({ ...previous, isOpen: false }));
        try {
          const status = await dailyCashService.close(tenant.id, register.id, register.branchId || '', session.businessDate);
          if (status.session?.businessDate === session.businessDate && status.session.status !== 'CLOSED') {
            throw new Error('El servidor no confirmó el cierre diario; la caja sigue abierta.');
          }
          if (requestId === dailyCashRequestRef.current) setDailyCashStatus(status);
          soundService.playSuccessChime();
        } catch (error: any) {
          setDailyCashError(error?.message || 'No se pudo cerrar la caja diaria. La sesión permanece abierta.');
          soundService.playErrorBuzz();
        } finally {
          dailyCashActionLockRef.current = false;
          setDailyCashBusy(false);
        }
      }
    });
  };

  const handleAddMovementSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!movementAmount || movementAmount <= 0) return;
    if (!movementReason.trim()) return;

    try {
      cashShiftService.recordCashMovement(
        movementType,
        Number(movementAmount),
        movementReason.trim(),
        movementAuthorizedBy,
        currentUser?.name || 'Cajero en turno',
        selectedRegisterId
      );
      soundService.playSuccessChime();
      setShowMovementForm(false);
      setMovementReason('');
      setMovementAmount(10000);
      refreshData(selectedRegisterId);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const countedCashTotal = cashShiftService.calculateDenominationsTotal(denominations);

  const handleFinalizeShiftClosing = () => {
    setCloseError(null);

    // Validate that no tables are open globally
    const hasOpenTables = tables.some(t => t.status !== 'AVAILABLE');
    if (hasOpenTables) {
      setCloseError("No se puede hacer el cierre de caja porque hay mesas o cuentas abiertas. Cierra todas las mesas primero.");
      soundService.playErrorBuzz();
      return;
    }

    const closingUser: UserProfile = currentUser || {
      id: activeShift?.openedBy?.userId || 'usr_cajero',
      name: activeShift?.openedBy?.userName || 'Cajero en Turno',
      email: '',
      phone: '',
      restaurantName: tenant.name,
      role: (activeShift?.openedBy?.userRole as any) || 'CAJERO'
    };

    // El turno puede ser compartido por varios colaboradores. La apertura
    // conserva un responsable, pero un administrador/cajero autorizado puede
    // realizar el cierre sin crear ni cambiar de turno.
    const canCloseSharedShift = ['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(closingUser.role);
    if (activeShift && closingUser.id !== activeShift.openedBy.userId && !canCloseSharedShift) {
      setCloseError(`Este turno es compartido. El cierre requiere al responsable de apertura o un usuario autorizado (administrador/cajero).`);
      soundService.playErrorBuzz();
      return;
    }

    setConfirmConfig({
      isOpen: true,
      title: '¿Confirmar cierre de turno y arqueo?',
      message: `Estás a punto de cerrar el turno de ${currentRegisterObj?.name || 'la caja'} y generar el Reporte Z oficial. Se registrará un total en efectivo contado de ₡${countedCashTotal.toLocaleString()} y datáfonos de ₡${totalDataphonesCounted.toLocaleString()}. ¿Deseas proceder?`,
      confirmLabel: 'Sí, cerrar turno',
      type: 'warning',
      onConfirm: async () => {
        if (shiftActionLockRef.current) return;
        shiftActionLockRef.current = true;
        setClosingShiftBusy(true);
        setConfirmConfig(previous => ({ ...previous, isOpen: false }));
        try {
          const { closedShift, zReport } = await cashShiftService.closeShift(
            countedCashTotal,
            totalDataphonesCounted,
            Number(countedSinpeInput || 0),
            closingUser,
            denominations,
            differenceJustification,
            selectedRegisterId,
            dataphones
          );

          soundService.playSuccessChime();
          setActiveShift(null);
          refreshData(selectedRegisterId);
          onClose();

          if (zReport && onOpenZReport) {
            onOpenZReport(zReport);
          }
        } catch (err: any) {
          setCloseError(err.message || 'Error al cerrar caja.');
          soundService.playErrorBuzz();
        } finally {
          shiftActionLockRef.current = false;
          setClosingShiftBusy(false);
        }
      }
    });
  };

  const handleGenerateConsolidatedReport = () => {
    if (!onOpenConsolidatedZReport) return;
    const report = cashShiftService.generateConsolidatedZReport(tenant);
    onOpenConsolidatedZReport(report);
  };

  // Multi-Caja Editing and Quick Creation handlers
  const handleStartEditRegister = (reg: CashRegister) => {
    setEditingRegisterId(reg.id);
    setEditRegisterName(reg.name);
    setEditRegisterTerminalCode(reg.terminalCode);
    const zList = reg.linkedZones && reg.linkedZones.length > 0 
      ? reg.linkedZones 
      : (reg.linkedZone ? [reg.linkedZone] : []);
    setEditRegisterZones(zList);
  };

  const handleCancelEditRegister = () => {
    setEditingRegisterId(null);
    setEditRegisterName('');
    setEditRegisterTerminalCode('');
    setEditRegisterZones([]);
  };

  const handleSaveEditRegister = (regId: string) => {
    const trimmed = editRegisterName.trim();
    if (!trimmed) return;
    const cleanCode = editRegisterTerminalCode.replace(/[^0-9]/g, '').padStart(5, '0').slice(-5);
    cashShiftService.updateCashRegister(regId, {
      name: trimmed,
      terminalCode: cleanCode || undefined,
      linkedZone: editRegisterZones.length === 1 ? editRegisterZones[0] : undefined,
      linkedZones: editRegisterZones.length > 0 ? editRegisterZones : undefined
    });
    soundService.playSuccessChime();
    setEditingRegisterId(null);
    refreshData(selectedRegisterId);
  };

  const handleCreateQuickRegister = (e: React.FormEvent) => {
    e.preventDefault();
    setNewRegisterError(null);
    const trimmed = newRegisterName.trim();
    if (!trimmed) {
      setNewRegisterError('Indica el nombre deseado para la terminal.');
      return;
    }
    const nextNum = registers.length + 1;
    const cleanCode = newRegisterTerminalCode.replace(/[^0-9]/g, '') || String(nextNum);
    const paddedCode = cleanCode.padStart(5, '0').slice(-5);

    try {
      cashShiftService.createCashRegister({
        name: trimmed,
        terminalCode: paddedCode,
        branchCode: '001',
        allowsBilling: true,
        allowsOrdering: true,
        linkedZone: newRegisterZones.length === 1 ? newRegisterZones[0] : undefined,
        linkedZones: newRegisterZones.length > 0 ? newRegisterZones : undefined
      });
      soundService.playSuccessChime();
      setNewRegisterName('');
      setNewRegisterTerminalCode('');
      setNewRegisterZones([]);
      setShowAddRegister(false);
      refreshData(selectedRegisterId);
    } catch (err: any) {
      setNewRegisterError(err.message || 'Error al crear la terminal');
    }
  };

  const handleDeleteRegister = (regId: string, name: string) => {
    setConfirmConfig({
      isOpen: true,
      title: '¿Eliminar terminal de caja?',
      message: `¿Estás seguro de eliminar la terminal "${name}"? Esta acción no se puede deshacer y no debe realizarse si la caja tiene turnos en curso.`,
      confirmLabel: 'Eliminar terminal',
      type: 'danger',
      onConfirm: async () => {
        try {
          await cashShiftService.deleteCashRegister(regId);
          soundService.playSuccessChime();
          refreshData();
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        } catch (err: any) {
          alert(err.message || 'No se pudo eliminar la caja.');
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        }
      }
    });
  };

  const currentRegisterObj = registers.find(r => r.id === selectedRegisterId) || registers[0] || cashShiftService.getCurrentRegister();
  const dailyCashSupported = dailyCashService.supportsRemoteTenant(tenant.id);
  const dailySession = dailyCashStatus?.session || null;
  const canOpenDailyCash = Boolean(dailyCashStatus && (
    !dailySession || (dailySession.status === 'CLOSED' && dailySession.businessDate !== dailyCashStatus.currentBusinessDate)
  ));

  return (
    <div onClick={onClose} className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-stone-950/70 backdrop-blur-md animate-in fade-in duration-200">
      <div 
        className="bg-white rounded-3xl shadow-2xl border border-stone-200 w-full max-w-4xl max-h-[92vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        
        {/* Modal Top Header */}
        <div className="px-6 py-4 border-b border-stone-200 flex items-center justify-between bg-stone-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-stone-900 text-[#a9b994] flex items-center justify-center font-bold shadow-xs">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-stone-900">Control de Caja & Turno Multi-Terminal POS</h2>
                {activeShift ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                    <span>Turno #{activeShift.shiftNumber} Abierto</span>
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-200 text-stone-700 border border-stone-300">
                    Turno cerrado
                  </span>
                )}
              </div>
              <p className="text-xs text-stone-500">
                Apertura con fondo de caja, registro de egresos / ingresos y arqueo ciego con Reporte Z
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-600 flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Subheader: Active Terminal Selector & Consolidated Z-Report Button */}
        <div className="px-6 py-2.5 bg-stone-100/90 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-bold text-stone-600 flex items-center gap-1.5">
              <Monitor className="w-3.5 h-3.5 text-stone-500" />
              <span>Caja Asignada a esta PC:</span>
            </span>
            <div className="flex items-center gap-1.5">
              <select
                value={selectedRegisterId}
                onChange={(e) => handleSelectRegister(e.target.value)}
                className="px-2.5 py-1 bg-white border border-stone-300 rounded-xl font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#588157]/40 shadow-2xs text-xs"
              >
                {registers.length === 0 ? (
                  <option value="">Sin Cajas Creadas</option>
                ) : (
                  registers.map(r => {
                    const regShift = cashShiftService.getActiveShift(r.id);
                    return (
                      <option key={r.id} value={r.id}>
                        {r.name} (DGT: {r.terminalCode}) — {regShift ? `🟢 Turno #${regShift.shiftNumber}` : '⚪ Cerrada'}
                      </option>
                    );
                  })
                )}
              </select>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('registers');
                  const target = registers.find(r => r.id === selectedRegisterId);
                  if (target) handleStartEditRegister(target);
                }}
                className="p-1 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-200 transition-colors"
                title="Editar nombre de esta terminal"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {onOpenConsolidatedZReport && (
            <button
              type="button"
              onClick={handleGenerateConsolidatedReport}
              className="px-3 py-1 bg-stone-900 hover:bg-stone-800 text-white rounded-xl font-bold text-[11px] flex items-center gap-1.5 shadow-xs transition-colors"
              title="Generar reporte Z consolidado sumando todas las cajas del día"
            >
              <FileText className="w-3.5 h-3.5 text-[#a9b994]" />
              <span>Reporte Z Consolidado Multi-Cajas</span>
            </button>
          )}
        </div>

        {/* Modal Navigation Tabs */}
        <div className="px-6 border-b border-stone-200 bg-white flex items-center gap-2 overflow-x-auto scrollbar-none">
          <button
            type="button"
            onClick={() => setActiveTab('status')}
            className={`flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-all shrink-0 ${
              activeTab === 'status'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <Clock className="w-4 h-4 text-[#588157]" />
            <span>{activeShift ? 'Resumen del Turno' : 'Apertura de Turno'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeShift) setActiveTab('movements');
            }}
            disabled={!activeShift}
            className={`flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-all shrink-0 ${
              activeTab === 'movements'
                ? 'border-stone-900 text-stone-900'
                : activeShift
                ? 'border-transparent text-stone-500 hover:text-stone-800'
                : 'border-transparent text-stone-300 cursor-not-allowed'
            }`}
          >
            <ArrowDownRight className="w-4 h-4 text-[#588157]" />
            <span>Egresos e Ingresos {activeShift ? `(${activeShift.movements.length})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeShift) setActiveTab('close');
            }}
            disabled={!activeShift}
            className={`flex items-center gap-2 px-3 sm:px-4 py-2 my-1 rounded-xl text-xs font-black transition-all shrink-0 ${
              activeTab === 'close'
                ? 'bg-amber-500 text-stone-950 shadow-xs ring-2 ring-amber-400'
                : activeShift
                ? 'bg-amber-50 text-amber-900 hover:bg-amber-100 border border-amber-300 shadow-2xs'
                : 'text-stone-300 border border-transparent cursor-not-allowed opacity-50'
            }`}
          >
            <LockKeyhole className="w-3.5 h-3.5" />
            <span>Cerrar turno</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-all shrink-0 ${
              activeTab === 'history'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <History className="w-4 h-4 text-stone-500" />
            <span>Historial de Turnos</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-all shrink-0 ${
              activeTab === 'audit'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <ShieldCheck className="w-4 h-4 text-amber-600" />
            <span>Auditoría ({auditEvents.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('registers')}
            className={`flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-all shrink-0 ml-auto ${
              activeTab === 'registers'
                ? 'border-stone-900 text-stone-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <Layers className="w-4 h-4 text-emerald-600" />
            <span className="font-bold">Panel Multi-Cajas</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1">

          {activeTab === 'status' && dailyCashSupported && (
            <section className="max-w-xl mx-auto mb-6 p-4 sm:p-5 rounded-2xl border border-emerald-200 bg-emerald-50/60 space-y-3" aria-label="Control de caja diaria">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-stone-900">Caja diaria · {currentRegisterObj?.name || 'Caja'}</h3>
                  <p className="text-[11px] text-stone-600 mt-1">Se abre y se cierra por separado del turno. Si cruza medianoche, la sesión sigue abierta.</p>
                </div>
                <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${dailySession?.status === 'OPEN' ? 'bg-emerald-100 text-emerald-800 border-emerald-300' : 'bg-white text-stone-600 border-stone-200'}`}>
                  {dailyCashLoading && !dailyCashStatus ? 'Consultando…' : dailySession?.status === 'OPEN' ? 'Abierta' : dailySession?.status === 'CLOSED' ? 'Cerrada' : 'Sin abrir'}
                </span>
              </div>

              {dailySession?.status === 'OPEN' && (
                <p className="text-xs text-stone-700">
                  Abierta para la fecha comercial <strong>{dailySession.businessDate}</strong> desde{' '}
                  {new Date(dailySession.openedAt).toLocaleString('es-CR', { timeZone: dailySession.timezone, dateStyle: 'short', timeStyle: 'short' })}.
                  {!dailySession.canClose && <span className="block mt-1 text-amber-800">Solo la persona que abrió esta sesión puede cerrarla.</span>}
                  {activeShift && <span className="block mt-1 text-amber-800">Cierra primero el turno activo; la caja diaria permanece abierta.</span>}
                </p>
              )}
              {dailySession?.status === 'CLOSED' && dailyCashStatus && (
                <p className="text-xs text-stone-700">
                  La última sesión corresponde al {dailySession.businessDate} y se cerró a las{' '}
                  {dailySession.closedAt ? new Date(dailySession.closedAt).toLocaleTimeString('es-CR', { timeZone: dailySession.timezone, hour: '2-digit', minute: '2-digit' }) : 'hora confirmada por el servidor'}.
                  {dailySession.businessDate === dailyCashStatus.currentBusinessDate
                    ? ' La fecha comercial de hoy ya tiene cierre.'
                    : ' Puedes abrir una nueva sesión para la fecha comercial actual.'}
                </p>
              )}
              {!dailySession && dailyCashStatus && (
                <p className="text-xs text-stone-700">No hay una sesión diaria abierta para esta caja en la fecha comercial {dailyCashStatus.currentBusinessDate}.</p>
              )}
              {dailyCashError && <p role="alert" className="text-xs font-semibold text-rose-700">{dailyCashError}</p>}

              <div className="flex flex-wrap items-center gap-2">
                {dailySession?.status === 'OPEN' ? (
                  <button
                    type="button"
                    onClick={handleRequestCloseDailyCash}
                    disabled={dailyCashBusy || dailyCashLoading || !dailySession.canClose || Boolean(activeShift)}
                    className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold disabled:bg-stone-300 disabled:text-stone-600 disabled:cursor-not-allowed"
                  >
                    {dailyCashBusy ? 'Cerrando…' : 'Cerrar caja'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenDailyCash}
                    disabled={dailyCashBusy || dailyCashLoading || !canOpenDailyCash || Boolean(activeShift)}
                    className="px-4 py-2 rounded-xl bg-[#588157] hover:bg-[#476946] text-white text-xs font-bold disabled:bg-stone-300 disabled:text-stone-600 disabled:cursor-not-allowed"
                  >
                    {dailyCashBusy ? 'Abriendo…' : 'Abrir caja'}
                  </button>
                )}
                {dailyCashLoading && <span className="text-[11px] text-stone-500">Sincronizando estado con el servidor…</span>}
              </div>
            </section>
          )}

          {/* ======================================================== */}
          {/* STATE A: TAB STATUS WITH NO SHIFT OPEN -> APERTURA FORM  */}
          {/* ======================================================== */}
          {activeTab === 'status' && !activeShift && (
            <div className="max-w-xl mx-auto space-y-6">
              <div className="text-center space-y-1">
                <div className="w-12 h-12 rounded-3xl bg-[#588157]/15 text-[#588157] flex items-center justify-center mx-auto mb-2">
                  <DollarSign className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-black text-stone-900">
                  Apertura de Turno: {currentRegisterObj?.name || 'Caja'}
                </h3>
                <div className="flex items-center justify-center gap-2 text-xs text-stone-500">
                  <span className="font-mono bg-stone-200 px-2 py-0.5 rounded text-stone-800 font-bold">
                    Terminal DGT: {currentRegisterObj?.terminalCode || '00001'}
                  </span>
                  <span>•</span>
                  <span>Sucursal: {currentRegisterObj?.branchCode || '001'}</span>
                </div>
                <p className="text-xs text-stone-500 pt-1">
                  Ingresa el fondo inicial en efectivo (base para dar vuelto) para iniciar la operación en esta caja.
                </p>
              </div>

              {targetOpeningZone && (
                <div role="status" className={`mb-4 rounded-xl border px-3 py-2.5 text-xs ${targetOpeningZoneIsSelected ? 'border-sky-200 bg-sky-50 text-sky-950' : 'border-amber-200 bg-amber-50 text-amber-950'}`}>
                  Este flujo fue solicitado para <strong>{targetOpeningZone}</strong>.{' '}
                  {targetOpeningZoneIsSelected
                    ? 'El turno incluirá este salón al confirmar la apertura.'
                    : 'Vuelve a seleccionar este salón si quieres que quede cubierto por el turno.'}
                </div>
              )}

              <form onSubmit={(event) => event.preventDefault()} className="space-y-4">
                
                {/* 1. Responsable */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1.5">
                    1. Colaborador Responsable de la Caja:
                  </label>
                  <select
                    value={selectedOpeningCashier?.id || ''}
                    disabled={availableCashiers.length === 0}
                    onChange={(e) => {
                      const found = availableCashiers.find(s => s.id === e.target.value) || null;
                      setOpeningCashier(found || null);
                    }}
                    className="w-full px-3.5 py-2.5 bg-stone-50 border border-stone-200 rounded-2xl text-xs font-bold text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900"
                  >
                    {availableCashiers.length === 0 ? (
                      <option value="">Sin colaboradores activos</option>
                    ) : (
                      availableCashiers.map((staff) => (
                        <option key={staff.id} value={staff.id}>
                          {staff.name} — ({staff.role})
                        </option>
                      ))
                    )}
                  </select>
                  {availableCashiers.length === 0 && (
                    <p role="alert" className="mt-1.5 text-[11px] text-rose-700">
                      Activa o registra un colaborador para poder abrir el turno.
                    </p>
                  )}
                </div>

                {/* 2. PIN de Autorización */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1.5 flex items-center gap-1">
                    <KeyRound className="w-3.5 h-3.5 text-stone-400" />
                    <span>2. PIN de Seguridad (4 dígitos):</span>
                  </label>
                  <input
                    type="password"
                    maxLength={4}
                    inputMode="numeric"
                    autoComplete="off"
                    pattern="[0-9]{4}"
                    required
                    value={openingPin}
                    onChange={(e) => setOpeningPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="Ingresa el PIN de 4 dígitos"
                    className="w-full px-3.5 py-2.5 bg-stone-50 border border-stone-200 rounded-2xl text-sm font-mono text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900"
                  />
                  <p className="mt-1 text-[11px] text-stone-400">El PIN es obligatorio para autorizar esta apertura.</p>
                </div>

                {/* 3. Fondo Inicial de Caja */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1.5">
                    3. Fondo de Caja Inicial (Base de Efectivo en Colones):
                  </label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-black text-stone-400">₡</span>
                    <input
                      type="number"
                      min={0}
                      step={1000}
                      value={initialFloatInput}
                      onChange={(e) => setInitialFloatInput(e.target.value === '' ? 0 : Number(e.target.value))}
                      className="w-full pl-9 pr-4 py-3 bg-stone-50 border border-stone-200 rounded-2xl text-lg font-black text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900"
                    />
                  </div>

                  {/* Preset Float Chips */}
                  <div className="flex items-center gap-2 mt-2">
                    <span className="text-[10px] text-stone-400 font-bold uppercase">Preajustes:</span>
                    {[30000, 50000, 75000, 100000].map((amount) => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => setInitialFloatInput(amount)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition-colors ${
                          initialFloatInput === amount
                            ? 'bg-stone-900 text-white border-stone-900'
                            : 'bg-stone-100 text-stone-700 border-stone-200 hover:bg-stone-200'
                        }`}
                      >
                        ₡{(amount / 1000).toFixed(0)}k
                      </button>
                    ))}
                  </div>
                </div>

                {/* 4. Salón(es) / Áreas Asignadas a esta Caja */}
                <div>
                  <div className="block text-xs font-bold text-stone-700 uppercase mb-1.5 flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5 text-emerald-600" />
                      <span>4. Salones / Áreas Asignadas a este Turno:</span>
                    </span>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setOpeningZones([]);
                      }}
                      className="text-[11px] font-bold text-emerald-700 hover:text-emerald-900 cursor-pointer"
                    >
                      {openingZones.length === 0 ? '✓ Todos activos' : 'Marcar todos'}
                    </button>
                  </div>
                  
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 bg-stone-50 border border-stone-200 rounded-2xl">
                    {openingZoneOptions.length > 0 ? openingZoneOptions.map((z) => {
                      const isSelected = openingZones.includes(z);
                      return (
                        <button
                          key={z}
                          type="button"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            if (isSelected) {
                              setOpeningZones(openingZones.filter(item => item !== z));
                            } else {
                              setOpeningZones([...openingZones, z]);
                            }
                          }}
                          className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-between border transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                              : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-100'
                          }`}
                        >
                          <span className="truncate">📍 {z}</span>
                          {isSelected ? (
                            <Check className="w-3.5 h-3.5 text-white shrink-0" />
                          ) : (
                            <span className="w-3.5 h-3.5 rounded-full border border-stone-300 shrink-0" />
                          )}
                        </button>
                      );
                    }) : (
                      <p className="col-span-full text-xs text-stone-500">
                        No hay salones configurados para este restaurante. La caja atenderá todos los salones.
                      </p>
                    )}
                  </div>
                  <p className="text-[11px] text-stone-400 mt-1.5">
                    {openingZones.length === 0 
                      ? '🌐 Sin restricción: Esta caja atenderá todos los salones.' 
                      : `✅ Habilitada solo en: ${openingZones.join(', ')}`}
                  </p>
                </div>

                {/* 5. Notas Opcionales */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1.5">
                    5. Observaciones de Apertura (Opcional):
                  </label>
                  <input
                    type="text"
                    value={openingNotes}
                    onChange={(e) => setOpeningNotes(e.target.value)}
                    placeholder="Ej. Turno de Almuerzo, gaveta 1 limpia con ₡50k en billetes..."
                    className="w-full px-3.5 py-2.5 bg-stone-50 border border-stone-200 rounded-2xl text-xs text-stone-800 focus:outline-none focus:ring-2 focus:ring-stone-900"
                  />
                </div>

                {openingError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-700 font-bold flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{openingError}</span>
                  </div>
                )}

                {dailyCashSupported && dailySession?.status !== 'OPEN' && (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    Abre primero la caja diaria; luego podrás iniciar el turno de esta caja.
                  </p>
                )}

                <button
                  type="button"
                  onClick={handleOpenShiftSubmit}
                  disabled={openingShiftBusy || (dailyCashSupported && dailySession?.status !== 'OPEN')}
                  className="w-full py-3.5 bg-stone-900 hover:bg-stone-800 text-white font-bold rounded-2xl shadow-md transition-all flex items-center justify-center gap-2 text-sm disabled:bg-stone-400 disabled:cursor-not-allowed"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#a9b994]" />
                  <span>{openingShiftBusy ? 'Abriendo turno…' : 'Abrir turno'}</span>
                </button>

              </form>
            </div>
          )}

          {/* ======================================================== */}
          {/* STATE B1: TAB "STATUS" - RESUMEN EN TIEMPO REAL          */}
          {/* ======================================================== */}
          {activeShift && activeTab === 'status' && (
            <div className="space-y-6">
              
              {/* Top Shift Card */}
              <div className="bg-stone-900 text-white p-5 rounded-3xl flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-md">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs uppercase font-bold text-[#a9b994] tracking-wider">
                      Turno Activo #{activeShift.shiftNumber}
                    </span>
                    <span className="text-xs text-stone-400">•</span>
                    <span className="text-xs text-stone-300 font-mono">{activeShift.terminalId}</span>
                  </div>
                  <h3 className="text-xl font-black">Turno abierto por: {activeShift.openedBy.userName}</h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {activeShift.participants && activeShift.participants.length > 1
                      ? `${activeShift.participants.length} colaboradores trabajando en este mismo turno`
                      : 'Los cambios de usuario no cambian este turno'}
                  </p>
                  <p className="text-xs text-stone-400">
                    Abierto hoy a las {new Date(activeShift.openedAt).toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowMovementForm(true)}
                    className="px-4 py-2.5 bg-stone-800 hover:bg-stone-700 text-white text-xs font-bold rounded-xl transition-all border border-stone-700 flex items-center gap-1.5 shadow-xs"
                  >
                    <ArrowDownRight className="w-3.5 h-3.5 text-amber-400" />
                    <span>Registrar Egreso / Ingreso</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('close')}
                    className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-black rounded-xl transition-all shadow-md flex items-center gap-1.5 cursor-pointer ring-2 ring-amber-300/80"
                  >
                    <LockKeyhole className="w-3.5 h-3.5 text-stone-950" />
                    <span>Cerrar turno</span>
                  </button>
                </div>
              </div>

              {/* Financial Metrics Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="p-4 bg-stone-50 border border-stone-200 rounded-2xl space-y-1">
                  <span className="text-[11px] font-bold text-stone-400 uppercase">Fondo Inicial</span>
                  <div className="text-lg font-black text-stone-900">
                    ₡{activeShift.initialCashFloat.toLocaleString()}
                  </div>
                  <span className="text-[10px] text-stone-500">Base para dar cambio</span>
                </div>

                <div className="p-4 bg-emerald-50/60 border border-emerald-200 rounded-2xl space-y-1">
                  <span className="text-[11px] font-bold text-emerald-800 uppercase flex items-center gap-1">
                    <span>Ventas Efectivo</span>
                  </span>
                  <div className="text-lg font-black text-emerald-950">
                    ₡{activeShift.systemSummary.cashSales.toLocaleString()}
                  </div>
                  <span className="text-[10px] text-emerald-700">Entrado a gaveta</span>
                </div>

                <div className="p-4 bg-blue-50/60 border border-blue-200 rounded-2xl space-y-1">
                  <span className="text-[11px] font-bold text-blue-800 uppercase">Tarjetas & Datáfono</span>
                  <div className="text-lg font-black text-blue-950">
                    ₡{activeShift.systemSummary.cardSales.toLocaleString()}
                  </div>
                  <span className="text-[10px] text-blue-700">Lote de datáfono</span>
                </div>

                <div className="p-4 bg-purple-50/60 border border-purple-200 rounded-2xl space-y-1">
                  <span className="text-[11px] font-bold text-purple-800 uppercase">SINPE Móvil</span>
                  <div className="text-lg font-black text-purple-950">
                    ₡{activeShift.systemSummary.sinpeSales.toLocaleString()}
                  </div>
                  <span className="text-[10px] text-purple-700">Transferencias recibidas</span>
                </div>
              </div>

              {/* Cash Drawer Expected Balance Banner */}
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-200 text-amber-900 flex items-center justify-center font-bold">
                    <DollarSign className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-amber-900 uppercase">
                      Efectivo Teórico Esperado en Gaveta:
                    </span>
                    <div className="text-xl font-black text-stone-900">
                      ₡{activeShift.systemSummary.expectedCashInDrawer.toLocaleString()}
                    </div>
                  </div>
                </div>

                <div className="text-right text-xs text-amber-800 space-y-0.5">
                  <div>(+) Fondo: ₡{activeShift.initialCashFloat.toLocaleString()}</div>
                  <div>(+) Ventas: ₡{activeShift.systemSummary.cashSales.toLocaleString()}</div>
                  {activeShift.systemSummary.totalOutflows > 0 && (
                    <div className="text-rose-700 font-bold">
                      (-) Egresos: -₡{activeShift.systemSummary.totalOutflows.toLocaleString()}
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Movements List in Status */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-stone-800 uppercase tracking-wider">
                    Últimos Egresos e Ingresos del Turno:
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowMovementForm(true)}
                    className="text-xs text-[#588157] font-bold hover:underline"
                  >
                    + Nuevo Movimiento
                  </button>
                </div>

                {activeShift.movements.length === 0 ? (
                  <div className="p-4 text-center text-xs text-stone-400 bg-stone-50 rounded-2xl border border-stone-200">
                    No se han registrado egresos ni ingresos de efectivo en este turno.
                  </div>
                ) : (
                  <div className="border border-stone-200 rounded-2xl divide-y divide-stone-100 overflow-hidden text-xs">
                    {activeShift.movements.slice(-3).reverse().map((m) => (
                      <div key={m.id} className="p-3 flex items-center justify-between hover:bg-stone-50">
                        <div className="flex items-center gap-2.5">
                          <div className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs ${
                            m.type === 'OUTFLOW' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                          }`}>
                            {m.type === 'OUTFLOW' ? <ArrowDownRight className="w-4 h-4" /> : <ArrowUpRight className="w-4 h-4" />}
                          </div>
                          <div>
                            <div className="font-bold text-stone-900">{m.reason}</div>
                            <div className="text-[10px] text-stone-400">
                              Autorizado por: {m.authorizedBy} • {new Date(m.timestamp).toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </div>
                        </div>

                        <div className={`font-black ${m.type === 'OUTFLOW' ? 'text-rose-700' : 'text-emerald-700'}`}>
                          {m.type === 'OUTFLOW' ? '-' : '+'}₡{m.amount.toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Prominent Shift Finalization Banner */}
              <div className="p-4 rounded-2xl bg-gradient-to-r from-stone-900 via-stone-850 to-stone-900 text-white flex flex-col sm:flex-row items-center justify-between gap-4 shadow-lg border border-stone-700/80">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0">
                    <LockKeyhole className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-white flex items-center gap-2">
                      <span>Cierre de Turno y Caja</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500 text-stone-950 font-black uppercase tracking-wider">
                        {currentRegisterObj?.name || 'Caja 01 - Principal'}
                      </span>
                    </h4>
                    <p className="text-xs text-stone-300 mt-0.5">
                      Ingresa el efectivo contado en gaveta (Arqueo Ciego), concilia datáfonos y emite el Reporte Z oficial.
                    </p>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => {
                      const tempZ = cashShiftService.generateZReport(activeShift, tenant);
                      onOpenZReport(tempZ);
                    }}
                    className="w-full sm:w-auto px-4 py-2.5 bg-stone-850 hover:bg-stone-800 text-white text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer border border-stone-700 shadow-xs"
                    title="Imprimir comprobante preliminar de arqueo en la impresora térmica"
                  >
                    <Printer className="w-4 h-4 text-[#a9b994]" />
                    <span>Imprimir Corte</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('close')}
                    className="w-full sm:w-auto px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-black rounded-xl transition-all shadow-md flex items-center justify-center gap-2 shrink-0 cursor-pointer ring-2 ring-amber-300/60"
                  >
                    <LockKeyhole className="w-4 h-4" />
                    <span>Realizar Cierre de Caja</span>
                  </button>
                </div>
              </div>

            </div>
          )}

          {/* ======================================================== */}
          {/* STATE B2: TAB "MOVEMENTS" - EGRESOS E INGRESOS COMPLETOS */}
          {/* ======================================================== */}
          {activeShift && activeTab === 'movements' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-stone-900">Registro de Egresos e Ingresos</h3>
                  <p className="text-xs text-stone-500">
                    Egresos para caja fuerte, compras de emergencia de cocina o ingresos para inyecciones de cambio.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowMovementForm(true)}
                  className="px-4 py-2 bg-stone-900 hover:bg-stone-800 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5"
                >
                  <ArrowDownRight className="w-3.5 h-3.5 text-amber-400" />
                  <span>Registrar Movimiento</span>
                </button>
              </div>

              {activeShift.movements.length === 0 ? (
                <div className="p-8 text-center text-xs text-stone-400 bg-stone-50 rounded-2xl border border-stone-200">
                  Aún no se registran movimientos de egresos ni ingresos en este turno.
                </div>
              ) : (
                <div className="border border-stone-200 rounded-2xl overflow-hidden shadow-2xs">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-100 text-stone-600 font-bold border-b border-stone-200">
                      <tr>
                        <th className="px-4 py-2.5">Hora</th>
                        <th className="px-4 py-2.5">Tipo</th>
                        <th className="px-4 py-2.5">Motivo / Justificación</th>
                        <th className="px-4 py-2.5">Autorizado Por</th>
                        <th className="px-4 py-2.5 text-right">Monto</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 bg-white">
                      {activeShift.movements.map((mov) => (
                        <tr key={mov.id} className="hover:bg-stone-50">
                          <td className="px-4 py-2.5 text-stone-500">
                            {new Date(mov.timestamp).toLocaleTimeString('es-CR')}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              mov.type === 'OUTFLOW' 
                                ? 'bg-rose-100 text-rose-800 border border-rose-200' 
                                : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            }`}>
                              {mov.type === 'OUTFLOW' ? 'Egreso (Salida)' : 'Ingreso (Entrada)'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-bold text-stone-900">{mov.reason}</td>
                          <td className="px-4 py-2.5 text-stone-600">{mov.authorizedBy}</td>
                          <td className={`px-4 py-2.5 text-right font-black ${
                            mov.type === 'OUTFLOW' ? 'text-rose-700' : 'text-emerald-700'
                          }`}>
                            {mov.type === 'OUTFLOW' ? '-' : '+'}₡{mov.amount.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* STATE B2b: TAB "MOVEMENTS" WITHOUT ACTIVE SHIFT */}
          {activeTab === 'movements' && !activeShift && (
            <div className="py-12 px-4 max-w-md mx-auto text-center space-y-4 animate-in fade-in">
              <div className="w-16 h-16 bg-stone-100 text-stone-600 rounded-3xl flex items-center justify-center mx-auto shadow-xs">
                <ArrowDownRight className="w-8 h-8 text-stone-400" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-stone-900">Sin Turno Activo para Movimientos</h3>
                <p className="text-xs text-stone-500">
                  Para registrar entradas o salidas de efectivo en {currentRegisterObj?.name || 'esta caja'}, primero debes abrir el turno.
                </p>
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('status')}
                  className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition-all inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Abrir Turno Ahora</span>
                </button>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* STATE B3: TAB "CLOSE" - ARQUEO CIEGO & CIERRE DE CAJA    */}
          {/* ======================================================== */}
          {activeShift && activeTab === 'close' && (
            <div className="space-y-5 max-w-2xl mx-auto">
              
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="block font-bold">Protocolo de Arqueo Ciego:</strong>
                  Cuenta y digita los billetes y monedas físicos en la gaveta. Al confirmar, el sistema comparará automáticamente contra las ventas registradas y emitirá el <strong>Reporte Z</strong>.
                </div>
              </div>

              {/* Billetes de Costa Rica */}
              <div className="bg-stone-50 p-4 rounded-2xl border border-stone-200 space-y-3">
                <h4 className="text-xs font-bold text-stone-800 uppercase flex items-center gap-1.5">
                  <Banknote className="w-4 h-4 text-[#588157]" />
                  <span>Billetes en Colones (CRC):</span>
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  {[
                    { key: 'bills20000', label: '₡20,000', val: 20000 },
                    { key: 'bills10000', label: '₡10,000', val: 10000 },
                    { key: 'bills5000',  label: '₡5,000',  val: 5000 },
                    { key: 'bills2000',  label: '₡2,000',  val: 2000 },
                    { key: 'bills1000',  label: '₡1,000',  val: 1000 }
                  ].map((bill) => (
                    <div key={bill.key} className="bg-white p-2 rounded-xl border border-stone-200 flex items-center justify-between">
                      <span className="font-bold text-stone-700">{bill.label}</span>
                      <input
                        type="number"
                        min={0}
                        value={(denominations as any)[bill.key] || ''}
                        onChange={(e) => {
                          const count = Math.max(0, parseInt(e.target.value) || 0);
                          setDenominations(prev => ({ ...prev, [bill.key]: count }));
                        }}
                        placeholder="0"
                        className="w-14 px-2 py-1 text-right font-bold bg-stone-50 border border-stone-200 rounded-lg text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Monedas de Costa Rica */}
              <div className="bg-stone-50 p-4 rounded-2xl border border-stone-200 space-y-3">
                <h4 className="text-xs font-bold text-stone-800 uppercase flex items-center gap-1.5">
                  <Coins className="w-4 h-4 text-amber-600" />
                  <span>Monedas en Colones (CRC):</span>
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  {[
                    { key: 'coins500', label: '₡500', val: 500 },
                    { key: 'coins100', label: '₡100', val: 100 },
                    { key: 'coins50',  label: '₡50',  val: 50 },
                    { key: 'coins25',  label: '₡25',  val: 25 },
                    { key: 'coins10',  label: '₡10',  val: 10 },
                    { key: 'coins5',   label: '₡5',   val: 5 }
                  ].map((coin) => (
                    <div key={coin.key} className="bg-white p-2 rounded-xl border border-stone-200 flex items-center justify-between">
                      <span className="font-bold text-stone-700">{coin.label}</span>
                      <input
                        type="number"
                        min={0}
                        value={(denominations as any)[coin.key] || ''}
                        onChange={(e) => {
                          const count = Math.max(0, parseInt(e.target.value) || 0);
                          setDenominations(prev => ({ ...prev, [coin.key]: count }));
                        }}
                        placeholder="0"
                        className="w-14 px-2 py-1 text-right font-bold bg-stone-50 border border-stone-200 rounded-lg text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* ======================================================== */}
              {/* ARQUEO DE TARJETAS: 4 ESPACIOS PARA MÚLTIPLES DATÁFONOS  */}
              {/* ======================================================== */}
              <div className="bg-stone-50 p-4 rounded-2xl border border-stone-200 space-y-3.5 shadow-2xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-stone-200 pb-2.5">
                  <div>
                    <h4 className="text-xs font-bold text-stone-900 uppercase flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-blue-600" />
                      <span>Cierre de Lotes Multi-Datáfono (4 Terminales):</span>
                    </h4>
                    <p className="text-[11px] text-stone-500">
                      Digita el total de voucher/lote de cada datáfono. Haz clic en el nombre para personalizarlo a tu banco.
                    </p>
                  </div>

                  {activeShift?.systemSummary?.cardSales ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDataphones(prev => prev.map((d, i) => i === 0 ? { ...d, amount: activeShift.systemSummary.cardSales } : { ...d, amount: 0 }));
                      }}
                      className="text-[10px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1 shrink-0 self-start sm:self-auto cursor-pointer"
                      title="Asignar el total de ventas de tarjeta del sistema al Datáfono 1"
                    >
                      <Sparkles className="w-3 h-3 text-blue-600" />
                      <span>Auto-llenar D1 (₡{activeShift.systemSummary.cardSales.toLocaleString()})</span>
                    </button>
                  ) : null}
                </div>

                {/* Grid con los 4 Espacios de Datáfono */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {dataphones.map((df, idx) => {
                    const styles = [
                      { border: 'border-blue-200 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-400', badge: 'bg-blue-100 text-blue-800', dot: 'bg-blue-500', label: 'D1' },
                      { border: 'border-emerald-200 focus-within:border-emerald-500 focus-within:ring-1 focus-within:ring-emerald-400', badge: 'bg-emerald-100 text-emerald-800', dot: 'bg-emerald-500', label: 'D2' },
                      { border: 'border-amber-200 focus-within:border-amber-500 focus-within:ring-1 focus-within:ring-amber-400', badge: 'bg-amber-100 text-amber-800', dot: 'bg-amber-500', label: 'D3' },
                      { border: 'border-purple-200 focus-within:border-purple-500 focus-within:ring-1 focus-within:ring-purple-400', badge: 'bg-purple-100 text-purple-800', dot: 'bg-purple-500', label: 'D4' }
                    ];
                    const st = styles[idx % styles.length];

                    return (
                      <div key={df.id} className={`bg-white p-3 rounded-xl border ${st.border} shadow-2xs space-y-2 transition-all`}>
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 flex-1 min-w-0">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${st.dot}`} />
                            <input
                              type="text"
                              value={df.name}
                              onChange={(e) => handleUpdateDataphoneName(idx, e.target.value)}
                              className="text-[11px] font-bold text-stone-800 bg-transparent hover:bg-stone-50 focus:bg-stone-50 rounded px-1.5 py-0.5 border border-transparent focus:border-stone-300 w-full truncate cursor-pointer focus:cursor-text"
                              title="Haz clic para personalizar el nombre de este datáfono (ej. BAC Barra, BN Salón)"
                            />
                          </div>
                          <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-md ${st.badge} shrink-0`}>
                            {st.label}
                          </span>
                        </div>

                        <div className="relative flex items-center">
                          <span className="absolute left-3 text-xs font-black text-stone-400 select-none">₡</span>
                          <input
                            type="number"
                            min={0}
                            value={df.amount === 0 ? '' : df.amount}
                            onChange={(e) => handleUpdateDataphoneAmount(idx, Math.max(0, parseFloat(e.target.value) || 0))}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 bg-stone-50 border border-stone-200 rounded-lg text-xs font-black text-stone-900 text-right focus:bg-white outline-none"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Resumen Comparativo de Tarjetas y Cuadre de Lotes */}
                <div className="p-3 bg-white rounded-xl border border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="text-[10px] font-bold text-stone-500 uppercase block">Total Tarjetas Declarado (Suma de los 4 Datáfonos):</span>
                    <div className="text-base font-black text-blue-700">
                      ₡{totalDataphonesCounted.toLocaleString()}
                    </div>
                  </div>

                  <div className="text-left sm:text-right">
                    <span className="text-[10px] text-stone-500 block">
                      Ventas Tarjetas en Sistema: <strong className="text-stone-800">₡{(activeShift?.systemSummary?.cardSales ?? 0).toLocaleString()}</strong>
                    </span>
                    {(() => {
                      const expectedCard = activeShift?.systemSummary?.cardSales ?? 0;
                      const cardDiff = totalDataphonesCounted - expectedCard;
                      if (cardDiff === 0) {
                        return <span className="text-[11px] font-bold text-emerald-700">✓ Lotes de Datáfonos Cuadrados (Exacto ₡0)</span>;
                      } else if (cardDiff < 0) {
                        return <span className="text-[11px] font-bold text-rose-700">⚠ Faltante en Lotes: -₡{Math.abs(cardDiff).toLocaleString()}</span>;
                      } else {
                        return <span className="text-[11px] font-bold text-amber-700">ℹ Sobrante en Lotes: +₡{cardDiff.toLocaleString()}</span>;
                      }
                    })()}
                  </div>
                </div>
              </div>

              {/* ======================================================== */}
              {/* CONTEO DE TRANSFERENCIAS SINPE MÓVIL                     */}
              {/* ======================================================== */}
              <div className="p-3.5 bg-stone-50 rounded-2xl border border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-2xs">
                <div className="space-y-0.5">
                  <label className="font-bold text-stone-800 flex items-center gap-1.5">
                    <Smartphone className="w-4 h-4 text-purple-600" />
                    <span>Total SINPE Móvil (Comprobantes Bancarios):</span>
                  </label>
                  <p className="text-[11px] text-stone-500">
                    Suma total de comprobantes de SINPE recibidos en caja durante el turno.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-black text-stone-400 select-none">₡</span>
                  <input
                    type="number"
                    min={0}
                    value={countedSinpeInput === 0 ? '' : countedSinpeInput}
                    onChange={(e) => setCountedSinpeInput(Math.max(0, parseFloat(e.target.value) || 0))}
                    placeholder="0"
                    className="w-36 px-3 py-1.5 bg-white border border-stone-200 rounded-xl text-xs font-black text-stone-900 text-right focus:ring-1 focus:ring-purple-500 outline-none"
                  />
                </div>
              </div>

              {/* Resumen de Efectivo Declarado */}
              <div className="p-4 bg-stone-900 text-white rounded-2xl flex items-center justify-between">
                <div>
                  <span className="text-xs text-stone-400 uppercase font-bold">Total Efectivo Declarado:</span>
                  <div className="text-2xl font-black text-[#a9b994]">
                    ₡{countedCashTotal.toLocaleString()}
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-[10px] text-stone-400 block">Cierre por:</span>
                  <strong className="text-xs text-white">{currentUser?.name}</strong>
                </div>
              </div>

              {/* Justificación opcional en caso de descuadre */}
              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase mb-1">
                  Observación o Justificación de Cierre (Opcional):
                </label>
                <input
                  type="text"
                  value={differenceJustification}
                  onChange={(e) => setDifferenceJustification(e.target.value)}
                  placeholder="Ej. Cierre exacto sin incidentes / Error de vuelto reportado..."
                  className="w-full px-3.5 py-2.5 bg-stone-50 border border-stone-200 rounded-2xl text-xs"
                />
              </div>

              {closeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl text-xs font-bold">
                  {closeError}
                </div>
              )}

              <button
                type="button"
                onClick={handleFinalizeShiftClosing}
                disabled={closingShiftBusy}
                className="w-full py-4 bg-stone-900 hover:bg-stone-800 text-white font-black rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2 text-sm disabled:bg-stone-400 disabled:cursor-not-allowed"
              >
                <CheckCircle2 className="w-5 h-5 text-[#a9b994]" />
                <span>{closingShiftBusy ? 'Confirmando cierre en servidor…' : 'Finalizar turno y generar Reporte Z'}</span>
              </button>

            </div>
          )}

          {/* STATE B3b: TAB "CLOSE" WITHOUT ACTIVE SHIFT */}
          {activeTab === 'close' && !activeShift && (
            <div className="py-12 px-4 max-w-md mx-auto text-center space-y-4 animate-in fade-in">
              <div className="w-16 h-16 bg-amber-100 text-amber-800 rounded-3xl flex items-center justify-center mx-auto shadow-xs">
                <Store className="w-8 h-8 text-amber-700" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-stone-900">Esta Caja se Encuentra Cerrada</h3>
                <p className="text-xs text-stone-500">
                  No hay ningún turno abierto actualmente en {currentRegisterObj?.name || 'esta terminal'}. Para registrar ventas o arqueos, primero debes abrir el turno.
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('status')}
                  className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Abrir Turno en esta Caja</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('registers')}
                  className="px-4 py-2.5 bg-stone-100 hover:bg-stone-200 text-stone-800 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <Monitor className="w-4 h-4" />
                  <span>Ver Panel Multi-Cajas</span>
                </button>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* STATE B4: TAB "HISTORY" - TURNOS ANTERIORES              */}
          {/* ======================================================== */}
          {activeTab === 'audit' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-stone-900">Libro de auditoría</h3>
                  <p className="text-xs text-stone-500">Registro de acciones sensibles del restaurante. Los eventos se conservan por tenant.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAuditEvents(auditService.get(tenant.id, { limit: 250 }))}
                  className="px-3 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold"
                >Actualizar
                </button>
              </div>
              {auditEvents.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-stone-300 p-10 text-center text-sm text-stone-500">
                  No hay acciones auditadas todavía.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-stone-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-50 text-stone-500 uppercase tracking-wider">
                      <tr>
                        <th className="px-3 py-3">Fecha</th>
                        <th className="px-3 py-3">Acción</th>
                        <th className="px-3 py-3">Usuario</th>
                        <th className="px-3 py-3">Monto</th>
                        <th className="px-3 py-3">Motivo / referencia</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 bg-white">
                      {auditEvents.map(event => (
                        <tr key={event.id} className="hover:bg-stone-50">
                          <td className="px-3 py-3 whitespace-nowrap text-stone-500">{new Date(event.timestamp).toLocaleString('es-CR')}</td>
                          <td className="px-3 py-3 font-bold text-stone-800">{event.action.replaceAll('_', ' ')}</td>
                          <td className="px-3 py-3 text-stone-700">{event.actor.userName}<br /><span className="text-[10px] text-stone-400">{event.actor.role || 'Sistema'}</span></td>
                          <td className="px-3 py-3 font-semibold text-stone-800">{event.amount !== undefined ? `₡${event.amount.toLocaleString('es-CR')}` : '—'}</td>
                          <td className="px-3 py-3 text-stone-600">{event.reason || '—'}{event.reference ? <><br /><span className="font-mono text-[10px]">Ref: {event.reference}</span></> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'history' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-bold text-stone-900">Historial de Turnos Cerrados</h3>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-bold text-stone-500">Filtrar por Caja:</span>
                  <select
                    value={historyFilterRegisterId}
                    onChange={(e) => setHistoryFilterRegisterId(e.target.value)}
                    className="px-2.5 py-1 bg-stone-50 border border-stone-200 rounded-xl font-bold text-stone-800 text-xs"
                  >
                    <option value="ALL">Todas las Cajas ({shiftsHistory.length})</option>
                    {registers.map(r => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.terminalCode})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="border border-stone-200 rounded-2xl overflow-hidden shadow-2xs">
                <table className="w-full text-left text-xs">
                  <thead className="bg-stone-100 text-stone-600 font-bold border-b border-stone-200">
                    <tr>
                      <th className="px-4 py-2.5">Turno #</th>
                      <th className="px-4 py-2.5">Caja / Terminal</th>
                      <th className="px-4 py-2.5">Cajero</th>
                      <th className="px-4 py-2.5">Apertura / Cierre</th>
                      <th className="px-4 py-2.5">Total Ventas</th>
                      <th className="px-4 py-2.5">Estado Cuadre</th>
                      <th className="px-4 py-2.5 text-right">Reporte Z</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 bg-white">
                    {(historyFilterRegisterId === 'ALL'
                      ? shiftsHistory
                      : shiftsHistory.filter(s => s.cashRegisterId === historyFilterRegisterId)
                    ).map((s) => {
                      const diff = s.cashDifference ?? 0;
                      return (
                        <tr key={s.id} className="hover:bg-stone-50">
                          <td className="px-4 py-3 font-bold text-stone-900">#{s.shiftNumber}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-stone-800">{s.cashRegisterName || 'Caja 1'}</span>
                            <span className="text-[10px] text-stone-400 font-mono block">DGT: {s.terminalCode || s.terminalId}</span>
                          </td>
                          <td className="px-4 py-3 font-medium">{s.openedBy.userName}</td>
                          <td className="px-4 py-3 text-[11px] text-stone-500">
                            <div>{new Date(s.openedAt).toLocaleDateString('es-CR')}</div>
                            <div>{new Date(s.openedAt).toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}</div>
                          </td>
                          <td className="px-4 py-3 font-bold text-stone-900">
                            ₡{s.systemSummary.totalSales.toLocaleString()}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              diff === 0 
                                ? 'bg-emerald-100 text-emerald-800' 
                                : diff < 0 
                                ? 'bg-rose-100 text-rose-800' 
                                : 'bg-amber-100 text-amber-800'
                            }`}>
                              {diff === 0 ? 'Exacto (₡0)' : diff < 0 ? `Faltante -₡${Math.abs(diff)}` : `Sobrante +₡${diff}`}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                const z = cashShiftService.generateZReport(s, tenant);
                                onOpenZReport(z);
                              }}
                              className="px-2.5 py-1 bg-stone-100 hover:bg-stone-900 hover:text-white text-stone-800 rounded-lg text-[11px] font-bold transition-colors inline-flex items-center gap-1"
                            >
                              <Printer className="w-3 h-3" />
                              <span>Ver Z</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* STATE B5: TAB "REGISTERS" - VISTA MULTI-CAJAS GENERAL    */}
          {/* ======================================================== */}
          {activeTab === 'registers' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-stone-900">Terminales y Cajas del Restaurante</h3>
                  <p className="text-xs text-stone-500">
                    Nombra tus terminales a tu gusto y monitorea turnos en tiempo real por cada punto de venta
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddRegister(!showAddRegister);
                      setNewRegisterName('');
                      setNewRegisterTerminalCode(String(registers.length + 1).padStart(5, '0'));
                      setNewRegisterError(null);
                    }}
                    className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>+ Nueva Terminal</span>
                  </button>

                  {onOpenConsolidatedZReport && (
                    <button
                      type="button"
                      onClick={handleGenerateConsolidatedReport}
                      className="px-3.5 py-2 bg-stone-900 hover:bg-stone-800 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-xs transition-all"
                    >
                      <FileText className="w-4 h-4 text-[#a9b994]" />
                      <span>Reporte Z Consolidado</span>
                    </button>
                  )}
                </div>
              </div>

              {/* QUICK CREATION BANNER */}
              {showAddRegister && (
                <form 
                  onSubmit={handleCreateQuickRegister} 
                  className="bg-emerald-50/90 border border-emerald-300/90 rounded-2xl p-4 shadow-sm animate-in fade-in slide-in-from-top-2 duration-150"
                >
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-emerald-800" />
                      <h4 className="text-xs font-bold text-emerald-950">Nueva Terminal o Punto de Venta Personalizado</h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddRegister(false)}
                      className="text-stone-400 hover:text-stone-700 p-1 rounded-lg"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {newRegisterError && (
                    <div className="mb-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{newRegisterError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-stone-700 mb-1">
                        Nombre de la Terminal (Ej: Barra Terraza, Caja Salón 2, Segundo Piso...)
                      </label>
                      <input
                        type="text"
                        value={newRegisterName}
                        onChange={(e) => setNewRegisterName(e.target.value)}
                        placeholder="Ej: Barra Principal, Caja Rápida, Terraza VIP..."
                        required
                        autoFocus
                        className="w-full px-3 py-2 text-xs border border-stone-300 rounded-xl bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 font-semibold text-stone-900 placeholder:text-stone-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-stone-700 mb-1">
                        Código DGT (5 dígitos)
                      </label>
                      <input
                        type="text"
                        maxLength={5}
                        value={newRegisterTerminalCode}
                        onChange={(e) => setNewRegisterTerminalCode(e.target.value.replace(/[^0-9]/g, ''))}
                        placeholder="00003"
                        className="w-full px-3 py-2 text-xs border border-stone-300 rounded-xl bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 font-mono font-bold text-stone-900"
                      />
                    </div>
                  </div>

                  <div className="mt-2.5">
                    <label className="block text-[11px] font-bold text-stone-700 mb-1 flex items-center justify-between">
                      <span>Salones / Áreas Ligadas por Defecto:</span>
                      <button
                        type="button"
                        onClick={() => setNewRegisterZones([])}
                        className="text-[10px] text-emerald-800 font-bold hover:underline cursor-pointer"
                      >
                        {newRegisterZones.length === 0 ? '✓ Todos los salones' : 'Limpiar (Todos)'}
                      </button>
                    </label>
                    <div className="flex flex-wrap gap-1.5 p-2 bg-white border border-stone-200 rounded-xl">
                      {(tenant.zones && tenant.zones.length > 0 ? tenant.zones : ['Salón Principal', 'Patio', 'Terraza', 'Barra', 'VIP']).map((z) => {
                        const isChecked = newRegisterZones.includes(z);
                        return (
                          <button
                            key={z}
                            type="button"
                            onClick={() => {
                              if (isChecked) {
                                setNewRegisterZones(newRegisterZones.filter(item => item !== z));
                              } else {
                                setNewRegisterZones([...newRegisterZones, z]);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                              isChecked
                                ? 'bg-emerald-700 text-white border-emerald-800 shadow-2xs'
                                : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                            }`}
                          >
                            <span>📍 {z}</span>
                            {isChecked && <Check className="w-3 h-3 text-white" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddRegister(false)}
                      className="px-3 py-1.5 text-xs text-stone-600 hover:text-stone-800 font-semibold"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Guardar Terminal</span>
                    </button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {registers.length === 0 ? (
                  <div className="col-span-full py-12 text-center bg-stone-50 border border-dashed border-stone-200 rounded-3xl p-6">
                    <Layers className="w-10 h-10 text-stone-300 mx-auto mb-2" />
                    <h4 className="font-bold text-stone-700 text-sm">No tienes terminales ni cajas registradas</h4>
                    <p className="text-xs text-stone-400 mt-1 max-w-sm mx-auto">
                      Configura tus cajas de cobro (por ejemplo: Barra Principal, Caja Mostrador o Salón 1) con su código de terminal Hacienda.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowAddRegister(true)}
                      className="mt-4 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-xl transition-all cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Registrar Primera Caja</span>
                    </button>
                  </div>
                ) : (
                  registers.map((reg) => {
                  const regShift = cashShiftService.getActiveShift(reg.id);
                  const isCurrentPcRegister = reg.id === selectedRegisterId;
                  const isEditing = editingRegisterId === reg.id;
                  const canDelete = !regShift;

                  return (
                    <div 
                      key={reg.id} 
                      className={`rounded-2xl p-4 border transition-all ${
                        isCurrentPcRegister 
                          ? 'border-emerald-500/80 bg-emerald-50/20 shadow-sm' 
                          : 'border-stone-200 bg-white hover:border-stone-300'
                      }`}
                    >
                      {/* CARD HEADER: Normal vs Inline Edit */}
                      {isEditing ? (
                        <div className="space-y-2 mb-3 bg-stone-50 p-2.5 rounded-xl border border-stone-200 animate-in fade-in">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold text-stone-700 uppercase tracking-wide">
                              Editar Terminal
                            </span>
                            <button 
                              type="button" 
                              onClick={handleCancelEditRegister}
                              className="text-stone-400 hover:text-stone-700 p-0.5 rounded"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="space-y-2">
                            <div>
                              <label className="block text-[10px] font-semibold text-stone-500 mb-0.5">Nombre:</label>
                              <input
                                type="text"
                                value={editRegisterName}
                                onChange={(e) => setEditRegisterName(e.target.value)}
                                placeholder="Ej: Barra Terraza, Caja Salón..."
                                className="w-full px-2.5 py-1 text-xs border border-stone-300 rounded-lg bg-white font-bold text-stone-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                autoFocus
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-semibold text-stone-500 mb-1 flex items-center justify-between">
                                <span>Salones Asociados:</span>
                                <button
                                  type="button"
                                  onClick={() => setEditRegisterZones([])}
                                  className="text-[9px] text-emerald-800 font-bold hover:underline"
                                >
                                  {editRegisterZones.length === 0 ? '✓ Todos' : 'Todos'}
                                </button>
                              </label>
                              <div className="flex flex-wrap gap-1 p-1.5 bg-white border border-stone-300 rounded-lg">
                                {(tenant.zones && tenant.zones.length > 0 ? tenant.zones : ['Salón Principal', 'Patio', 'Terraza', 'Barra', 'VIP']).map((z) => {
                                  const isChecked = editRegisterZones.includes(z);
                                  return (
                                    <button
                                      key={z}
                                      type="button"
                                      onClick={() => {
                                        if (isChecked) {
                                          setEditRegisterZones(editRegisterZones.filter(item => item !== z));
                                        } else {
                                          setEditRegisterZones([...editRegisterZones, z]);
                                        }
                                      }}
                                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                                        isChecked
                                          ? 'bg-emerald-700 text-white border-emerald-800'
                                          : 'bg-stone-50 text-stone-600 border-stone-200'
                                      }`}
                                    >
                                      <span>📍 {z}</span>
                                      {isChecked && <Check className="w-2.5 h-2.5 text-white" />}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-stone-200">
                              <div className="flex items-center gap-1 text-[10px] text-stone-500 font-mono">
                                <span>DGT:</span>
                                <input
                                  type="text"
                                  maxLength={5}
                                  value={editRegisterTerminalCode}
                                  onChange={(e) => setEditRegisterTerminalCode(e.target.value.replace(/[^0-9]/g, ''))}
                                  className="w-16 px-1.5 py-0.5 text-[10px] border border-stone-300 rounded-md bg-white font-mono font-bold text-stone-800"
                                />
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={handleCancelEditRegister}
                                  className="px-2 py-1 text-[11px] text-stone-500 hover:text-stone-800 font-semibold"
                                >
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditRegister(reg.id)}
                                  className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 shadow-2xs cursor-pointer"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Guardar</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2 mb-2 pb-2 border-b border-stone-100">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <h4 className="text-xs font-bold text-stone-900 truncate" title={reg.name}>
                                {reg.name}
                              </h4>
                              <button
                                type="button"
                                onClick={() => handleStartEditRegister(reg)}
                                title="Cambiar nombre a esta terminal"
                                className="p-1 rounded-md text-stone-400 hover:text-stone-900 hover:bg-stone-100 transition-colors cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              {canDelete && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRegister(reg.id, reg.name)}
                                  title="Eliminar esta terminal"
                                  className="p-1 rounded-md text-stone-300 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                              {isCurrentPcRegister && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-black bg-stone-900 text-[#a9b994]">
                                  Esta PC
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-stone-400 font-mono block">
                              DGT: {reg.terminalCode} • Sucursal {reg.branchCode}
                            </span>
                            {reg.linkedZones && reg.linkedZones.length > 0 ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded-md mt-1 border border-emerald-200" title={reg.linkedZones.join(', ')}>
                                📍 Salones: {reg.linkedZones.join(', ')}
                              </span>
                            ) : reg.linkedZone ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded-md mt-1 border border-emerald-200">
                                📍 Salón: {reg.linkedZone}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-stone-400 mt-1">
                                🌐 Salones: Todos (General)
                              </span>
                            )}
                          </div>

                          <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 ${
                            regShift
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : 'bg-stone-100 text-stone-600 border border-stone-200'
                          }`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${regShift ? 'bg-emerald-500 animate-pulse' : 'bg-stone-400'}`} />
                            <span>{regShift ? `Turno #${regShift.shiftNumber}` : 'Cerrada'}</span>
                          </span>
                        </div>
                      )}

                      {regShift ? (
                        <div className="space-y-1.5 text-xs text-stone-600 my-3">
                          <div className="flex justify-between">
                            <span className="text-stone-400">Cajero en turno:</span>
                            <span className="font-bold text-stone-900">{regShift.openedBy.userName}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-stone-400">Apertura:</span>
                            <span className="font-semibold">{new Date(regShift.openedAt).toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-stone-400">Fondo inicial:</span>
                            <span className="font-bold text-stone-900">₡{regShift.initialCashFloat.toLocaleString()}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-stone-400">Ventas totales:</span>
                            <span className="font-black text-emerald-700">₡{regShift.systemSummary.totalSales.toLocaleString()}</span>
                          </div>
                          <div className="flex justify-between border-t border-dashed border-stone-200 pt-1.5">
                            <span className="text-stone-500 font-semibold">Efectivo en gaveta:</span>
                            <span className="font-black text-stone-900">₡{regShift.systemSummary.expectedCashInDrawer.toLocaleString()}</span>
                          </div>
                        </div>
                      ) : (
                        <div className="py-6 text-center text-xs text-stone-400">
                          <Store className="w-6 h-6 mx-auto mb-1 text-stone-300" />
                          <span>Sin turno activo</span>
                        </div>
                      )}

                      <div className="pt-2 border-t border-stone-100 flex items-center gap-2">
                        {!isCurrentPcRegister ? (
                          <button
                            type="button"
                            onClick={() => handleSelectRegister(reg.id)}
                            className="flex-1 py-2 bg-stone-100 hover:bg-stone-900 hover:text-white text-stone-800 rounded-xl text-xs font-bold transition-all text-center cursor-pointer"
                          >
                            Asignar esta PC a esta Caja
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setActiveTab('status')}
                            className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all text-center cursor-pointer"
                          >
                            {regShift ? 'Gestionar Turno Activo' : 'Abrir Turno Aquí'}
                          </button>
                        )}
                        {regShift && (
                          <button
                            type="button"
                            onClick={() => {
                              handleSelectRegister(reg.id);
                              setActiveTab('close');
                            }}
                            className="py-2 px-3 bg-amber-500 hover:bg-amber-400 text-stone-950 rounded-xl text-xs font-black transition-all flex items-center gap-1 shadow-xs cursor-pointer shrink-0"
                            title="Cerrar turno de esta caja y realizar arqueo"
                          >
                            <LockKeyhole className="w-3.5 h-3.5" />
                            <span>Cerrar</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }))}
              </div>
            </div>
          )}

        </div>

        {/* ======================================================== */}
        {/* SUBMODAL: REGISTRAR EGRESO (SALIDA) O INGRESO (ENTRADA)  */}
        {/* ======================================================== */}
        {showMovementForm && (
          <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-stone-950/70 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl border border-stone-200 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-stone-900 flex items-center gap-2">
                  <ArrowDownRight className="w-5 h-5 text-amber-600" />
                  <span>Registrar Movimiento de Caja</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setShowMovementForm(false)}
                  className="p-1 rounded-full text-stone-400 hover:text-stone-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleAddMovementSubmit} className="space-y-3.5 text-xs">
                <div>
                  <label className="block font-bold text-stone-700 uppercase mb-1">Tipo de Movimiento:</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMovementType('OUTFLOW')}
                      className={`py-2 rounded-xl font-bold border transition-colors ${
                        movementType === 'OUTFLOW'
                          ? 'bg-rose-50 text-rose-800 border-rose-300 ring-2 ring-rose-200'
                          : 'bg-stone-50 text-stone-600 border-stone-200'
                      }`}
                    >
                      🔴 Egreso (Salida)
                    </button>
                    <button
                      type="button"
                      onClick={() => setMovementType('INFLOW')}
                      className={`py-2 rounded-xl font-bold border transition-colors ${
                        movementType === 'INFLOW'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300 ring-2 ring-emerald-200'
                          : 'bg-stone-50 text-stone-600 border-stone-200'
                      }`}
                    >
                      🟢 Ingreso (Entrada)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-stone-700 uppercase mb-1">Monto en Colones (CRC):</label>
                  <input
                    type="number"
                    step={500}
                    value={movementAmount}
                    onChange={(e) => setMovementAmount(Number(e.target.value))}
                    className="w-full px-3 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-base font-black text-stone-900"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-700 uppercase mb-1">Motivo / Justificación:</label>
                  <input
                    type="text"
                    value={movementReason}
                    onChange={(e) => setMovementReason(e.target.value)}
                    placeholder="Ej. Pago a proveedor de verduras, compra de gas, etc."
                    required
                    className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-xl font-medium"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-700 uppercase mb-1">Autorizado Por:</label>
                  <input
                    type="text"
                    value={movementAuthorizedBy}
                    onChange={(e) => setMovementAuthorizedBy(e.target.value)}
                    className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-xl font-bold text-stone-800"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowMovementForm(false)}
                    className="px-4 py-2 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded-xl font-bold"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-stone-900 text-white rounded-xl font-bold hover:bg-stone-800 shadow-xs"
                  >
                    Guardar Movimiento
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

      </div>

      {/* Modal de confirmación elegante */}
      <ConfirmDialog
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        confirmLabel={confirmConfig.confirmLabel}
        cancelLabel={confirmConfig.cancelLabel}
        type={confirmConfig.type}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
};
