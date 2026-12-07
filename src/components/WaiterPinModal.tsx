import React, { useState, useEffect, useMemo } from 'react';
import { 
  X, 
  KeyRound, 
  ShieldCheck, 
  ChefHat, 
  Zap, 
  Delete, 
  Check, 
  AlertCircle,
  UtensilsCrossed
} from 'lucide-react';
import { UserProfile, Table, UserRole } from '../types';
import { isCloudTenantId } from '../services/employeeSessionService';
import { getTableServiceStaff, isTableServiceServerName, requiresWaiterPin } from '../services/tableWaiterAssignment';

interface WaiterPinModalProps {
  isOpen: boolean;
  onClose: () => void;
  table: Table | null;
  staffList: UserProfile[];
  currentUser?: UserProfile | null;
  tenantId: string;
  onConfirm: (staff: UserProfile, pin: string) => void | UserProfile | Promise<void | UserProfile>;
}

export const WaiterPinModal: React.FC<WaiterPinModalProps> = ({
  isOpen,
  onClose,
  table,
  staffList,
  currentUser,
  tenantId,
  onConfirm
}) => {
  const eligibleStaff = useMemo(() => {
    const roster = new Map(staffList.map(staff => [staff.id, staff]));
    if (currentUser?.id) roster.set(currentUser.id, currentUser);
    return getTableServiceStaff([...roster.values()]);
  }, [staffList, currentUser]);
  const currentUserId = currentUser?.id;
  const [selectedStaff, setSelectedStaff] = useState<UserProfile | null>(null);
  const [pin, setPin] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isErrorShake, setIsErrorShake] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const storedServer = table?.status === 'AVAILABLE' ? undefined : table?.activeOrder?.server;
  const assignedServer = isTableServiceServerName(storedServer, eligibleStaff) ? storedServer : undefined;
  const needsPin = table
    ? requiresWaiterPin(table.status, assignedServer, selectedStaff?.name)
    : false;

  useEffect(() => {
    if (isOpen) {
      setPin('');
      setErrorMessage(null);
      setIsErrorShake(false);
      const currentAssignee = assignedServer
        ? eligibleStaff.find(staff => staff.name.trim().toLocaleLowerCase('es') === assignedServer.trim().toLocaleLowerCase('es'))
        : undefined;
      const signedInStaff = currentUserId
        ? eligibleStaff.find(staff => staff.id === currentUserId)
        : undefined;
      setSelectedStaff(currentAssignee || signedInStaff || eligibleStaff[0] || null);
    }
  }, [isOpen, table?.id, assignedServer, eligibleStaff, currentUserId]);

  // Physical keyboard listener
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (needsPin && e.key >= '0' && e.key <= '9') {
        handleDigitClick(e.key);
      } else if (needsPin && e.key === 'Backspace') {
        handleBackspace();
      } else if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'Enter') {
        handleSubmit();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, pin, selectedStaff, isVerifying, needsPin]);

  if (!isOpen || !table) return null;

  const handleDigitClick = (digit: string) => {
    if (isVerifying || !needsPin) return;
    if (pin.length < 4) {
      const nextPin = pin + digit;
      setPin(nextPin);
      setErrorMessage(null);

      // Auto submit on 4th digit
      if (nextPin.length === 4) {
        validatePin(nextPin);
      }
    }
  };

  const handleBackspace = () => {
    if (isVerifying || !needsPin) return;
    setPin(prev => prev.slice(0, -1));
    setErrorMessage(null);
  };

  const handleClear = () => {
    if (isVerifying || !needsPin) return;
    setPin('');
    setErrorMessage(null);
  };

  const validatePin = async (inputPin: string) => {
    if (isVerifying) return;
    if (!selectedStaff) {
      setErrorMessage('Por favor selecciona un salonero');
      return;
    }

    if (!isCloudTenantId(tenantId) && inputPin !== (selectedStaff.pin || '1234')) {
      setErrorMessage('PIN incorrecto. Intenta de nuevo.');
      setIsErrorShake(true);
      setTimeout(() => setIsErrorShake(false), 500);
      setPin('');
      return;
    }

    setIsVerifying(true);
    try {
      await onConfirm(selectedStaff, inputPin);
      onClose();
    } catch (error: any) {
      setErrorMessage(error?.message || 'No se pudo validar el PIN. Intenta de nuevo.');
      setIsErrorShake(true);
      setTimeout(() => setIsErrorShake(false), 500);
      setPin('');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSubmit = () => {
    if (isVerifying) return;
    if (!selectedStaff) {
      setErrorMessage('No hay personal autorizado disponible para abrir mesas.');
      return;
    }
    if (needsPin && pin.length === 4) {
      validatePin(pin);
      return;
    }
    if (needsPin) {
      setErrorMessage('Ingresa los 4 dígitos del PIN.');
      return;
    }

    setIsVerifying(true);
    setErrorMessage(null);
    void (async () => {
      try {
        await onConfirm(selectedStaff, '');
        onClose();
      } catch (error: any) {
        setErrorMessage(error?.message || 'No se pudo asignar el salonero. Intenta de nuevo.');
      } finally {
        setIsVerifying(false);
      }
    })();
  };

  const getRoleBadge = (role: UserRole) => {
    switch (role) {
      case 'SALONERO':
      case 'WAITER':
        return { label: 'Salonero', color: 'bg-emerald-50 text-emerald-800 border-emerald-200', icon: ChefHat };
      case 'SALONERO_CAJA':
        return { label: 'Salonero c/ Caja', color: 'bg-purple-50 text-purple-800 border-purple-200', icon: Zap };
      case 'ADMIN':
      default:
        return { label: 'Administrador', color: 'bg-blue-50 text-blue-800 border-blue-200', icon: ShieldCheck };
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl border border-stone-200 w-full max-w-lg overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between bg-stone-50/70">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-stone-900 text-[#a9b994] flex items-center justify-center shadow-xs">
              <UtensilsCrossed className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5">
                <span>Asignar Salonero Encargado</span>
                <span className="text-xs px-2 py-0.5 rounded-lg bg-stone-200 text-stone-700 font-semibold">
                  {table.name}
                </span>
              </h3>
              <p className="text-[11px] text-stone-500">
                {needsPin
                  ? 'Para cambiar el salonero asignado, confirma con el PIN de la persona seleccionada.'
                  : 'Selecciona por nombre quién atenderá esta comanda. No se requiere PIN para la primera asignación.'}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5">
          <div>
            <label className="block text-[11px] font-bold text-stone-600 uppercase mb-2">
              Selecciona al responsable:
            </label>
            {eligibleStaff.length > 0 ? (
              <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                {eligibleStaff.map((staff) => {
                  const isSelected = selectedStaff?.id === staff.id;
                  const roleBadge = getRoleBadge(staff.role);
                  const Icon = roleBadge.icon;

                  return (
                    <button
                      key={staff.id}
                      type="button"
                      disabled={isVerifying}
                      onClick={() => {
                        setSelectedStaff(staff);
                        setPin('');
                        setErrorMessage(null);
                      }}
                      className={`p-2.5 rounded-2xl border text-left transition-all flex items-center gap-2.5 disabled:opacity-60 ${
                        isSelected
                          ? 'bg-white border-stone-900 ring-2 ring-stone-900/10 shadow-xs'
                          : 'bg-stone-50/80 border-stone-200 hover:bg-white hover:border-stone-300'
                      }`}
                    >
                      <div className="w-8 h-8 rounded-xl bg-stone-900 text-white flex items-center justify-center font-bold text-xs shrink-0">
                        {staff.name.substring(0, 2).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-stone-900 truncate">{staff.name}</div>
                        <span className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.2 rounded-md border mt-0.5 ${roleBadge.color}`}>
                          <Icon className="w-2.5 h-2.5" />
                          <span>{roleBadge.label}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-2xl border border-dashed border-stone-300 bg-stone-50 px-4 py-6 text-center text-xs text-stone-500">
                No hay saloneros, saloneros con caja ni administradores activos para asignar.
              </p>
            )}
          </div>

          {errorMessage && (
            <div role="alert" className="text-[11px] font-bold text-rose-600 flex items-center gap-1 animate-in fade-in">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {needsPin ? (
            <div className="bg-stone-50/80 rounded-2xl p-4 border border-stone-200/80 flex flex-col items-center space-y-3">
              <div className="text-center">
                <span className="text-[11px] font-bold text-stone-700 uppercase flex items-center justify-center gap-1">
                  <KeyRound className="w-3.5 h-3.5 text-stone-500" />
                  PIN de {selectedStaff?.name.split(' ')[0] || 'salonero'} para confirmar el cambio
                </span>
                <span className="text-[10px] text-stone-400 block mt-0.5">PIN de cuatro dígitos protegido en el servidor</span>
              </div>

              <div className={`flex items-center justify-center gap-3 my-1 transition-transform ${isErrorShake ? 'translate-x-[-8px]' : ''}`}>
                {[0, 1, 2, 3].map((index) => {
                  const isFilled = pin.length > index;
                  return (
                    <div
                      key={index}
                      className={`w-4 h-4 rounded-full border-2 transition-all ${
                        isFilled ? 'bg-stone-900 border-stone-900 scale-110 shadow-xs' : 'bg-white border-stone-300'
                      }`}
                    />
                  );
                })}
              </div>

              <div className="grid grid-cols-3 gap-2 w-full max-w-[240px] pt-1">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button key={digit} type="button" disabled={isVerifying} onClick={() => handleDigitClick(digit)} className="h-12 bg-white hover:bg-stone-200/70 active:bg-stone-300 rounded-xl font-bold text-base text-stone-900 border border-stone-200 shadow-2xs transition-colors flex items-center justify-center disabled:opacity-50">
                    {digit}
                  </button>
                ))}
                <button type="button" disabled={isVerifying} onClick={handleClear} className="h-12 bg-white hover:bg-rose-50 text-stone-500 hover:text-rose-600 rounded-xl font-bold text-xs border border-stone-200 transition-colors flex items-center justify-center disabled:opacity-50" title="Borrar todo">C</button>
                <button type="button" disabled={isVerifying} onClick={() => handleDigitClick('0')} className="h-12 bg-white hover:bg-stone-200/70 active:bg-stone-300 rounded-xl font-bold text-base text-stone-900 border border-stone-200 shadow-2xs transition-colors flex items-center justify-center disabled:opacity-50">0</button>
                <button type="button" disabled={isVerifying} onClick={handleBackspace} className="h-12 bg-white hover:bg-stone-200/70 text-stone-700 rounded-xl font-bold border border-stone-200 transition-colors flex items-center justify-center disabled:opacity-50" title="Borrar último dígito">
                  <Delete className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div role="status" className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-xs leading-relaxed text-emerald-900">
              Primera asignación: solo se elige el nombre. El PIN se solicitará únicamente si después se cambia a otra persona.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-stone-100 bg-stone-50 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white border border-stone-200 text-stone-700 rounded-xl text-xs font-semibold hover:bg-stone-100 transition-colors"
          >
            Cancelar
          </button>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={isVerifying || !selectedStaff || (needsPin && pin.length !== 4)}
            className="px-5 py-2 bg-stone-900 text-white rounded-xl text-xs font-bold hover:bg-stone-800 disabled:opacity-40 transition-colors shadow-xs flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5 text-[#a9b994]" />
            <span>{needsPin ? 'Confirmar cambio' : 'Asignar salonero'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
