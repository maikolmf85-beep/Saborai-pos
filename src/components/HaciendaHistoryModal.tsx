import React, { useState, useEffect } from 'react';
import { 
  FileText, 
  Search, 
  X, 
  Download, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  RefreshCw,
  Building2,
  Printer,
  Ban
} from 'lucide-react';
import { ElectronicInvoiceCR, TenantInfo } from '../types';
import { haciendaService } from '../services/haciendaService';
import { downloadXmlFile } from '../services/haciendaXml';
import { calculateHaciendaTotals } from '../services/haciendaRules';
import { ConfirmDialog } from './ConfirmDialog';

interface HaciendaHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenant: TenantInfo;
}

export const HaciendaHistoryModal: React.FC<HaciendaHistoryModalProps> = ({ isOpen, onClose, tenant }) => {
  const [invoices, setInvoices] = useState<ElectronicInvoiceCR[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [invoiceToPrint, setInvoiceToPrint] = useState<ElectronicInvoiceCR | null>(null);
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
  
  useEffect(() => {
    if (isOpen) {
      const unsubscribe = haciendaService.subscribe(setInvoices);
      void haciendaService.refreshFromServer();
      return unsubscribe;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const filteredInvoices = invoices.filter(inv => 
    inv.clave50Digitos.includes(searchTerm) || 
    (inv.receptor.nombre || '').toLowerCase().includes(searchTerm.toLowerCase())
  );
  const printedTaxByRate = invoiceToPrint
    ? invoiceToPrint.items.some(item => Number(item.taxRate) > 0)
      ? calculateHaciendaTotals(invoiceToPrint.items, { simplified: tenant.taxRegime === 'SIMPLIFIED' }).taxByRate
      : {
          '0.13': Number(invoiceToPrint.iva13) || 0,
          '0.04': Number(invoiceToPrint.iva4) || 0,
          '0.02': Number(invoiceToPrint.iva2) || 0,
          '0.01': Number(invoiceToPrint.iva1) || 0
        }
    : {};

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'ACEPTADO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
            <CheckCircle2 className="w-3 h-3" /> ACEPTADO
          </span>
        );
      case 'RECHAZADO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-100 text-red-800 border border-red-200">
            <XCircle className="w-3 h-3" /> RECHAZADO
          </span>
        );
      case 'ANULADO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-300">
            <Ban className="w-3 h-3" /> ANULADO
          </span>
        );
      case 'PROCESANDO':
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
            <Clock className="w-3 h-3 animate-spin" /> PROCESANDO
          </span>
        );
    }
  };

  const handleReplace = (clave: string) => {
    setConfirmConfig({
      isOpen: true,
      title: '¿Emitir comprobante sustitutivo?',
      message: 'El comprobante rechazado no tiene validez. Se conservará como rechazado y se emitirá un nuevo documento con otra clave, consecutivo y referencia oficial código 16 (sustituye comprobante electrónico rechazado). No se generará una nota de crédito. ¿Deseas continuar?',
      confirmLabel: 'Sí, emitir sustitutivo',
      type: 'warning',
      onConfirm: () => {
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        void haciendaService.replaceRejectedInvoice(clave, (status, message) => {
          if (status !== 'RECHAZADO' || !message?.startsWith('No se envió a Hacienda:')) return;
          setConfirmConfig({
            isOpen: true,
            title: 'No se envió a Hacienda',
            message,
            confirmLabel: 'Entendido',
            cancelLabel: 'Cerrar',
            type: 'danger',
            onConfirm: () => setConfirmConfig(prev => ({ ...prev, isOpen: false }))
          });
        }, tenant);
      }
    });
  };

  const handleAnular = (clave: string) => {
    setConfirmConfig({
      isOpen: true,
      title: '¿Anular documento y emitir Nota de Crédito?',
      message: 'Se generará y transmitirá inmediatamente una Nota de Crédito Electrónica v4.4 ante el Ministerio de Hacienda para anular fiscalmente esta factura. ¿Deseas continuar?',
      confirmLabel: 'Sí, anular documento',
      type: 'danger',
      onConfirm: () => {
        haciendaService.voidInvoice(clave, undefined, tenant);
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  const handleReimprimir = (invoice: ElectronicInvoiceCR) => {
    setInvoiceToPrint(invoice);
    setTimeout(() => {
      try {
        window.print();
      } catch (e) {}
    }, 500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-white border border-stone-200 rounded-3xl w-full max-w-5xl shadow-2xl relative flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="p-5 sm:p-6 border-b border-stone-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-stone-900 text-[#a9b994] flex items-center justify-center shadow-sm">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-stone-900 tracking-tight">Historial DGT Hacienda v4.4</h2>
              <p className="text-xs text-stone-500">Facturas, Tiquetes y Notas de Crédito Electrónicas oficiales</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* Search & Filters */}
        <div className="p-4 sm:px-6 bg-stone-50 border-b border-stone-200 flex flex-col sm:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
            <input
              type="text"
              placeholder="Buscar por Clave 50 dígitos o nombre del cliente..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2.5 bg-white border border-stone-300 rounded-xl text-sm focus:ring-2 focus:ring-[#588157] focus:border-[#588157] transition-all"
            />
          </div>
        </div>

        {/* Invoices List */}
        <div className="flex-1 overflow-auto p-4 sm:p-6">
          {invoices.length === 0 ? (
            <div className="text-center py-16 text-stone-500 flex flex-col items-center">
              <FileText className="w-12 h-12 text-stone-300 mb-3" />
              <p className="text-sm">No se han emitido documentos electrónicos aún.</p>
            </div>
          ) : filteredInvoices.length === 0 ? (
            <div className="text-center py-12 text-stone-500">
              <p className="text-sm">No hay resultados para tu búsqueda.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredInvoices.map(inv => (
                <div key={inv.clave50Digitos} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-white border border-stone-200 rounded-2xl hover:border-[#588157]/40 transition-colors gap-4">
                  <div className="space-y-1.5 flex-1 overflow-hidden">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-stone-900 truncate">
                        {inv.receptor.nombre || 'Cliente General'}
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md uppercase border ${
                        inv.tipoDocumento === 'NC'
                          ? 'bg-purple-100 text-purple-800 border-purple-200'
                          : inv.tipoDocumento === 'FE'
                          ? 'bg-blue-100 text-blue-800 border-blue-200'
                          : 'bg-stone-100 text-stone-700 border-stone-200'
                      }`}>
                        {inv.tipoDocumento === 'NC' ? 'Nota Crédito (03)' : inv.tipoDocumento === 'FE' ? 'Factura Electrónica (01)' : 'Tiquete Electrónico (04)'}
                      </span>
                      {getStatusBadge(inv.estadoHacienda)}
                    </div>
                    <div className="text-[10px] font-mono text-stone-500 truncate" title={inv.clave50Digitos}>
                      Clave: {inv.clave50Digitos}
                    </div>
                    <div className="flex items-center gap-4 text-[11px] text-stone-600 font-medium">
                      <span>₡{inv.totalComprobante.toLocaleString()}</span>
                      <span>•</span>
                      <span>{inv.fechaEmision.toLocaleString()}</span>
                    </div>
                    {inv.estadoHacienda === 'RECHAZADO' && inv.errorMensaje && (
                      <div className="text-[11px] text-red-700 bg-red-50 border border-red-100 rounded-lg px-2 py-1 break-words whitespace-normal">
                        Motivo DGT: {inv.errorMensaje}
                      </div>
                    )}
                    {inv.sustituyeClave && (
                      <div className="text-[11px] text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-2 py-1 break-all">
                        Sustituye comprobante rechazado: {inv.sustituyeClave}
                      </div>
                    )}
                    {inv.sustituidoPorClave && (
                      <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-2 py-1 break-all">
                        Sustituido por: {inv.sustituidoPorClave}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleReimprimir(inv)}
                      className="p-2 text-stone-600 bg-stone-100 hover:bg-stone-200 rounded-xl transition-colors flex items-center gap-1.5 text-xs font-bold"
                      title="Reimprimir Tiquete"
                    >
                      <Printer className="w-3.5 h-3.5" />
                    </button>
                    {inv.tipoDocumento !== 'NC' && inv.estadoHacienda === 'ACEPTADO' && (
                      <button
                        onClick={() => handleAnular(inv.clave50Digitos)}
                        className="p-2 text-red-600 bg-red-50 hover:bg-red-100 rounded-xl transition-colors flex items-center gap-1.5 text-xs font-bold"
                        title="Anular Factura"
                      >
                        <Ban className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {inv.xmlContent && (
                      <button
                        onClick={() => downloadXmlFile(inv.xmlContent!, `Factura_${inv.consecutivo}.xml`)}
                        className="p-2 text-stone-600 bg-stone-100 hover:bg-stone-200 rounded-xl transition-colors flex items-center gap-1.5 text-xs font-bold"
                        title="Descargar XML Original"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">XML</span>
                      </button>
                    )}
                    
                    {inv.estadoHacienda === 'RECHAZADO' && !inv.sustituidoPorClave && (
                      <button
                        onClick={() => handleReplace(inv.clave50Digitos)}
                        className="px-3 py-2 bg-stone-900 text-white hover:bg-stone-800 rounded-xl transition-colors flex items-center gap-1.5 text-xs font-bold shadow-xs"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Emitir sustitutivo</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

      </div>

      {/* Tiquete para impresión */}
      {invoiceToPrint && (
        <div className="print-only fixed inset-0 bg-white z-[9999] p-4 text-black w-[80mm] mx-auto text-sm font-mono">
          <div className="text-center mb-4">
            <h2 className="font-bold text-lg">{tenant.name}</h2>
            <p className="text-xs">Cédula: {tenant.cedulaJuridica}</p>
            <p className="text-xs">{tenant.email}</p>
            <p className="text-xs mt-2 font-bold">{invoiceToPrint.estadoHacienda === 'ANULADO' ? '*** FACTURA ANULADA ***' : 'FACTURA ELECTRÓNICA'}</p>
            <p className="text-xs break-all mt-1">Clave: {invoiceToPrint.clave50Digitos}</p>
            <p className="text-xs">Fecha: {invoiceToPrint.fechaEmision.toLocaleString()}</p>
          </div>

          <div className="border-t border-b border-black py-2 mb-2">
            <div className="flex justify-between font-bold text-xs">
              <span>Cant</span>
              <span>Desc</span>
              <span>Total</span>
            </div>
            {invoiceToPrint.items.map((item, idx) => (
              <div key={idx} className="flex justify-between text-xs mt-1">
                <span className="w-8">{item.quantity}</span>
                <span className="flex-1 px-1 truncate">{item.name}</span>
                <span className="w-16 text-right">₡{(item.price * item.quantity).toLocaleString()}</span>
              </div>
            ))}
          </div>

          <div className="text-right text-xs space-y-1">
            <p>Subtotal: ₡{invoiceToPrint.subtotal.toLocaleString()}</p>
            {Object.entries(printedTaxByRate)
              .filter(([rate, amount]) => Number(rate) > 0 && amount > 0)
              .map(([rate, amount]) => (
                <p key={rate}>IVA {(Number(rate) * 100).toLocaleString('es-CR')}%: ₡{amount.toLocaleString()}</p>
              ))}
            <p>IVA TOTAL: ₡{(Number(invoiceToPrint.ivaTotal) || 0).toLocaleString()}</p>
            {invoiceToPrint.servicio10 > 0 && <p>Servicio 10%: ₡{invoiceToPrint.servicio10.toLocaleString()}</p>}
            <p className="font-bold text-sm mt-2 border-t border-black pt-1">Total: ₡{invoiceToPrint.totalComprobante.toLocaleString()}</p>
          </div>

          <div className="text-center mt-6 text-xs text-gray-500">
            <p>¡Gracias por su visita!</p>
            <p>Emitido por Saborai POS</p>
          </div>
        </div>
      )}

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
