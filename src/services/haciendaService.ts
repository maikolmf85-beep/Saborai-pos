import type { ElectronicInvoiceCR, HaciendaConfig, TenantInfo } from '../types';
import { 
  formatHaciendaDate, 
  validateInvoiceForHacienda, 
  buildClaveYConsecutivo, 
  generateHaciendaXmlV44
} from './haciendaXml';
import { getTenantItem, setTenantItem } from './tenantStorage';
import { canTransitionHaciendaStatus, normalizeHaciendaStatus } from './haciendaStatus';

type HaciendaStatusChange = (status: string, message?: string, completed?: boolean) => void;

class HaciendaService {
  private invoices: ElectronicInvoiceCR[] = [];
  private listeners: ((invoices: ElectronicInvoiceCR[]) => void)[] = [];
  private config: HaciendaConfig | null = null;

  private getAuthHeaders(): Record<string, string> {
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_token') : null;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  constructor() {
    // Load invoices from local storage if available
    const saved = getTenantItem<ElectronicInvoiceCR[]>('hacienda_invoices');
    if (saved) {
      try {
        this.invoices = saved.map((inv: any) => ({
          ...inv,
          fechaEmision: new Date(inv.fechaEmision)
        }));
      } catch (e) {
        console.error('Failed to load hacienda invoices', e);
      }
    }

    // Load config from local storage if available
    const savedConfig = getTenantItem<HaciendaConfig>('hacienda_config');
    if (savedConfig) {
      try {
        this.config = savedConfig;
      } catch (e) {
        console.error('Failed to load hacienda config', e);
      }
    }
  }

  public getConfig(): HaciendaConfig | null {
    if (!this.config) {
      const savedConfig = getTenantItem<HaciendaConfig>('hacienda_config');
      if (savedConfig) {
        try {
          this.config = savedConfig;
        } catch (e) {
          console.error('Failed to load hacienda config', e);
        }
      }
    }
    return this.config;
  }

  public saveConfig(config: HaciendaConfig) {
    this.config = config;
    setTenantItem('hacienda_config', config);
    // Also notify any custom event listeners
    window.dispatchEvent(new CustomEvent('saborai_hacienda_config_updated', { detail: config }));
  }

  private persist() {
    setTenantItem('hacienda_invoices', this.invoices);
    this.notifyListeners();
  }

  public subscribe(listener: (invoices: ElectronicInvoiceCR[]) => void) {
    this.listeners.push(listener);
    listener(this.invoices);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notifyListeners() {
    this.listeners.forEach(listener => listener([...this.invoices]));
  }

  public getInvoices(): ElectronicInvoiceCR[] {
    return [...this.invoices];
  }

  public async reserveConsecutiveNumber(branchCode: string, terminalCode: string, documentType: 'FE' | 'TE' | 'NC' | 'ND'): Promise<number> {
    const response = await fetch('/api/hacienda', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.getAuthHeaders() },
      body: JSON.stringify({ action: 'reservar-consecutivo', branchCode, terminalCode, documentType })
    });
    const data = await response.json().catch(() => null);
    const number = Number(data?.consecutivoNumber);
    if (!response.ok || !data?.success || !Number.isSafeInteger(number) || number < 1 || number > 9999999999) {
      throw new Error(data?.error || 'No se pudo reservar el consecutivo de forma segura.');
    }
    return number;
  }

  public async refreshFromServer(): Promise<void> {
    try {
      const response = await fetch('/api/hacienda-history?limit=250', {
        headers: this.getAuthHeaders()
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.invoices)) return;

      const remoteInvoices: ElectronicInvoiceCR[] = data.invoices.map((row: any) => {
        const source = row.invoiceData || {};
        const persistedStatus = normalizeHaciendaStatus(row.status);
        const previousStatus = this.invoices.find(invoice => invoice.clave50Digitos === row.clave)?.estadoHacienda;
        const status = persistedStatus === 'ACCEPTED'
          ? 'ACEPTADO'
          : persistedStatus === 'REJECTED'
            ? 'RECHAZADO'
            : persistedStatus === 'VOIDED'
              ? 'ANULADO'
              : persistedStatus === 'PROCESSING' || row.status === 'PENDING'
                ? 'PROCESANDO'
                : previousStatus || 'PROCESANDO';
        return {
          ...source,
          clave50Digitos: row.clave,
          consecutivo: row.consecutivo,
          tipoDocumento: source.documentType || row.documentType || 'TE',
          emisor: source.emisor || { nombre: '', cedulaJuridica: '', nombreComercial: '', correo: '', sucursal: '', terminal: '' },
          receptor: source.receptor || { nombre: 'Cliente General Contado', tipoIdentificacion: '01-Fisica', identificacion: '', correo: '' },
          fechaEmision: source.fechaEmision || row.createdAt,
          moneda: source.moneda || 'CRC',
          tipoCambio: Number(source.tipoCambio || 1),
          plazoCredito: source.plazoCredito ? Number(source.plazoCredito) : undefined,
          referencia: source.referencia,
          sustituyeClave: row.sustituyeClave || source.sustituyeClave,
          sustituidoPorClave: row.sustituidoPorClave || source.sustituidoPorClave,
          items: Array.isArray(source.items) ? source.items : [],
          subtotal: Number(source.subtotal || row.total || 0),
          iva13: Number(source.iva13 || 0),
          iva4: Number(source.iva4 || 0),
          iva2: Number(source.iva2 || 0),
          iva1: Number(source.iva1 || 0),
          ivaTotal: Number(source.ivaTotal ?? (Number(source.iva13 || 0) + Number(source.iva4 || 0) + Number(source.iva2 || 0) + Number(source.iva1 || 0))),
          servicio10: Number(source.servicio10 || 0),
          totalComprobante: Number(source.total || row.total || 0),
          estadoHacienda: status,
          xmlContent: row.xmlContent || source.xmlContent,
          signedXmlContent: row.signedXmlContent || source.signedXmlContent,
          errorMensaje: row.errorMessage
        } as ElectronicInvoiceCR;
      });

      const remoteKeys = new Set(remoteInvoices.map(invoice => invoice.clave50Digitos));
      this.invoices = [...remoteInvoices, ...this.invoices.filter(invoice => !remoteKeys.has(invoice.clave50Digitos))];
      this.persist();
    } catch (error) {
      console.warn('[Hacienda] No se pudo actualizar el historial remoto:', error);
    }
  }

  public async testConnection(configToTest?: HaciendaConfig): Promise<{ success: boolean; message: string; details?: any }> {
    const config = configToTest || this.getConfig();
    if (!config?.atvUsername || !config?.atvPassword) {
      return { success: false, message: 'Faltan credenciales ATV (usuario o contraseña).' };
    }

    try {
      const res = await fetch('/api/hacienda', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.getAuthHeaders() },
        body: JSON.stringify({
          action: 'test-connection',
          atvUsername: config.atvUsername,
          atvPassword: config.atvPassword,
          p12Base64: config.p12Base64,
          p12Pin: config.pinP12,
          environment: config.environment || 'sandbox'
        })
      });

      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        // Guardar configuración completa actualizada
        const updatedConfig: HaciendaConfig = {
          ...config,
          isValidated: true,
          certExpiresOn: data.expiresOn || config.certExpiresOn,
          lastTestedAt: new Date().toISOString()
        };
        this.saveConfig(updatedConfig);
        return { success: true, message: data.message || 'Conexión exitosa con Hacienda ATV.', details: data };
      } else {
        return { 
          success: false, 
          message: data?.error || data?.message || 'Error al conectar con Hacienda ATV.', 
          details: data 
        };
      }
    } catch (err: any) {
      return { success: false, message: `Error de red: ${err.message}` };
    }
  }

  public consultInvoiceStatus(
    clave: string,
    onStatusChange?: HaciendaStatusChange,
    overrideConfig?: HaciendaConfig
  ): void {
    const invoice = this.invoices.find(existing => existing.clave50Digitos === clave);
    if (!invoice) {
      onStatusChange?.('PROCESANDO', 'No se encontró el comprobante local; no se realizó ningún reenvío.', true);
      return;
    }
    const config = overrideConfig || this.getConfig();
    const credentials = {
      atvUsername: config?.atvUsername,
      atvPassword: config?.atvPassword,
      environment: config?.environment || 'sandbox'
    };
    this.pollStatus(clave, credentials, onStatusChange);
  }

  public emitInvoice(
    invoice: ElectronicInvoiceCR, 
    onStatusChange?: HaciendaStatusChange,
    overrideConfig?: HaciendaConfig
  ) {
    const activeConfig = overrideConfig || this.getConfig();
    const priorInvoice = this.invoices.find(existing => existing.clave50Digitos === invoice.clave50Digitos);
    if (priorInvoice) {
      const priorStatus = normalizeHaciendaStatus(priorInvoice.estadoHacienda);
      if (priorStatus === 'PROCESSING') {
        onStatusChange?.('PROCESANDO', 'La clave ya fue intentada; se consultará su estado, sin reenviar el XML.');
        this.consultInvoiceStatus(invoice.clave50Digitos, onStatusChange, activeConfig || undefined);
      } else {
        const displayStatus = priorStatus === 'ACCEPTED' ? 'ACEPTADO' : priorStatus === 'VOIDED' ? 'ANULADO' : 'RECHAZADO';
        const message = priorStatus === 'REJECTED'
          ? 'La clave ya tiene un intento registrado; no se reenvía. Para corregir un rechazo, emita un comprobante sustitutivo con clave nueva.'
          : 'Este comprobante ya tiene un estado final; no se reenvía.';
        onStatusChange?.(displayStatus, message, true);
      }
      return;
    }

    // Save invoice as processing initially
    const newInvoice: ElectronicInvoiceCR = {
      ...invoice,
      estadoHacienda: 'PROCESANDO',
      errorMensaje: undefined
    };
    
    this.invoices = [newInvoice, ...this.invoices.filter(i => i.clave50Digitos !== invoice.clave50Digitos)];
    this.persist();

    if (!activeConfig?.codigoActividad || !/^\d{6}$/.test(activeConfig.codigoActividad.trim())) {
      const message = 'Configure en Hacienda el código de actividad económica de seis dígitos antes de emitir.';
      this.updateInvoiceStatus(invoice.clave50Digitos, 'RECHAZADO', undefined, message);
      if (onStatusChange) onStatusChange('RECHAZADO', message, true);
      return;
    }

    // Validación previa: evita enviar comprobantes que Hacienda rechazará seguro
    const preflightError = validateInvoiceForHacienda(invoice);
    if (preflightError) {
      this.updateInvoiceStatus(invoice.clave50Digitos, 'RECHAZADO', undefined, preflightError);
      if (onStatusChange) onStatusChange('RECHAZADO', preflightError, true);
      return;
    }

    if (onStatusChange) onStatusChange('PROCESANDO', 'Firmando XML con XAdES-EPES y transmitiendo a Hacienda CR...');

    const credentials = {
      atvUsername: activeConfig?.atvUsername,
      atvPassword: activeConfig?.atvPassword,
      p12Base64: activeConfig?.p12Base64,
      p12Pin: activeConfig?.pinP12,
      environment: activeConfig?.environment || 'sandbox'
    };

    const fechaIso = formatHaciendaDate(new Date(invoice.fechaEmision as any));

    // Call backend API
    fetch('/api/hacienda', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.getAuthHeaders() },
      body: JSON.stringify({
        action: 'emit',
        xmlString: invoice.xmlContent || '',
        clave: invoice.clave50Digitos,
        consecutivo: invoice.consecutivo,
        documentType: invoice.tipoDocumento || 'TE',
        total: invoice.totalComprobante,
        fecha: isNaN(new Date(invoice.fechaEmision as any).getTime()) ? undefined : fechaIso,
        emisor: { ...invoice.emisor, tipoIdentificacion: activeConfig?.tipoIdentificacion || '02' },
        receptor: invoice.tipoDocumento === 'TE' ? undefined : invoice.receptor,
        codigoActividadReceptor: invoice.codigoActividadReceptor,
        condicionVenta: invoice.condicionVenta,
        plazoCredito: invoice.plazoCredito,
        medioPago: invoice.medioPago,
        referencia: invoice.referencia,
        moneda: invoice.moneda,
        tipoCambio: invoice.tipoCambio,
        pagos: invoice.pagos,
        items: invoice.items,
        subtotal: invoice.subtotal,
        iva13: invoice.iva13,
        iva4: invoice.iva4,
        iva2: invoice.iva2,
        iva1: invoice.iva1,
        ivaTotal: invoice.ivaTotal,
        servicio10: invoice.servicio10,
        ...credentials
      })
    })
    .then(async res => {
      const data = await res.json().catch(() => null);
      return data ? { ...data, httpStatus: res.status } : { success: false, error: `Respuesta inválida del servidor (HTTP ${res.status})`, httpStatus: res.status };
    })
    .then(data => {
      if (data.success) {
        if (normalizeHaciendaStatus(data.estado) === 'ACCEPTED') {
          this.updateInvoiceStatus(invoice.clave50Digitos, 'ACEPTADO', data.signedXmlBase64);
          onStatusChange?.('ACEPTADO', data.mensaje || 'El comprobante ya fue aceptado por Hacienda.', true);
          return;
        }
        // 202: Hacienda recibió el comprobante; la validación es asíncrona. Consultamos el resultado real.
        this.updateInvoiceStatus(invoice.clave50Digitos, 'PROCESANDO', data.signedXmlBase64);
        if (invoice.sustituyeClave) {
          this.invoices = this.invoices.map(inv => inv.clave50Digitos === invoice.sustituyeClave
            ? { ...inv, sustituidoPorClave: invoice.clave50Digitos }
            : inv);
          this.persist();
        }
        if (onStatusChange) onStatusChange('PROCESANDO', 'Recibido por Hacienda. Esperando validación...');
        this.pollStatus(invoice.clave50Digitos, credentials, onStatusChange);
      } else if (data.resultadoIncierto || normalizeHaciendaStatus(data.estado) === 'PROCESSING') {
        const reason = data.error || 'El envío pudo haber llegado a Hacienda; se conserva en proceso y no se reenvía.';
        this.updateInvoiceStatus(invoice.clave50Digitos, 'PROCESANDO', data.signedXmlBase64, reason);
        onStatusChange?.('PROCESANDO', reason);
        this.pollStatus(invoice.clave50Digitos, credentials, onStatusChange);
      } else {
        const reason = data.error || data.message || 'Rechazado por Hacienda.';
        this.updateInvoiceStatus(invoice.clave50Digitos, 'RECHAZADO', data.signedXmlBase64, reason);
        if (onStatusChange) onStatusChange('RECHAZADO', reason, true);
        console.error('Hacienda API Error:', data);
      }
    })
    .catch(err => {
      console.error('Hacienda Network Error:', err);
      const reason = `Resultado incierto por conexión: ${err.message}. No se reenvía esta clave; consulte su estado.`;
      this.updateInvoiceStatus(invoice.clave50Digitos, 'PROCESANDO', undefined, reason);
      onStatusChange?.('PROCESANDO', reason);
      this.pollStatus(invoice.clave50Digitos, credentials, onStatusChange);
    });
  }

  private pollStatus(
    clave: string,
    credentials: Record<string, any>,
    onStatusChange?: HaciendaStatusChange,
    attempt = 1
  ) {
    const MAX_ATTEMPTS = 12;
    setTimeout(async () => {
      try {
        const res = await fetch('/api/hacienda', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...this.getAuthHeaders() },
          body: JSON.stringify({ action: 'consultar-estado', clave, ...credentials })
        });
        const data = await res.json().catch(() => null);
        const estado: string | undefined = data?.estado;

        if (estado === 'aceptado') {
          this.updateInvoiceStatus(clave, 'ACEPTADO');
          if (onStatusChange) onStatusChange('ACEPTADO', data?.detalle || 'Comprobante aceptado por Hacienda.', true);
          return;
        }
        if (estado === 'rechazado') {
          const reason = data?.detalle || 'Comprobante rechazado por Hacienda (sin detalle).';
          this.updateInvoiceStatus(clave, 'RECHAZADO', undefined, reason);
          if (onStatusChange) onStatusChange('RECHAZADO', reason, true);
          console.error('Hacienda rechazó el comprobante:', data);
          return;
        }
      } catch (err) {
        console.warn('Consulta de estado falló, reintentando...', err);
      }

      if (attempt < MAX_ATTEMPTS) {
        this.pollStatus(clave, credentials, onStatusChange, attempt + 1);
      } else if (onStatusChange) {
        onStatusChange('PROCESANDO', 'Hacienda aún está procesando el comprobante. Revise el historial más tarde.', true);
      }
    }, attempt === 1 ? 2500 : 5000);
  }

  public async resendInvoice(clave: string, onStatusChange?: HaciendaStatusChange) {
    // Compatibilidad con llamadas antiguas: nunca se reenvía una clave rechazada,
    // porque Hacienda exige un comprobante nuevo que indique la sustitución.
    return this.replaceRejectedInvoice(clave, onStatusChange);
  }

  /**
   * Sustituye un comprobante rechazado por Hacienda.
   * El original permanece inalterado como RECHAZADO y el nuevo documento recibe
   * una clave/consecutivo propios y referencia TipoDocIR con código 16.
   */
  public async replaceRejectedInvoice(
    clave: string,
    onStatusChange?: HaciendaStatusChange,
    tenant?: TenantInfo
  ): Promise<ElectronicInvoiceCR | null> {
    const original = this.invoices.find(i => i.clave50Digitos === clave);
    if (!original) {
      onStatusChange?.('RECHAZADO', 'No se encontró el comprobante original para sustituir.', true);
      return null;
    }
    if (original.estadoHacienda !== 'RECHAZADO') {
      onStatusChange?.(original.estadoHacienda, 'Solo se pueden sustituir comprobantes con rechazo definitivo de Hacienda.', true);
      return null;
    }
    if (original.sustituidoPorClave) {
      onStatusChange?.('PROCESANDO', `Este comprobante ya tiene un sustituto: ${original.sustituidoPorClave}.`, true);
      return null;
    }

    const cfg = this.getConfig();
    const activeTenant: TenantInfo = tenant || {
      id: 'current',
      name: original.emisor.nombre,
      cedulaJuridica: original.emisor.cedulaJuridica,
      email: original.emisor.correo,
      phone: '50622222222',
      location: 'Costa Rica',
      plan: 'pro',
      status: 'ACTIVE',
      currency: original.moneda,
      monthlyFee: 0,
      haciendaConfig: cfg || undefined
    };
    if (!cfg && !activeTenant.haciendaConfig) {
      onStatusChange?.('RECHAZADO', 'No se envió a Hacienda: configure Hacienda antes de emitir el comprobante sustitutivo.', true);
      return null;
    }

    const tipoDocumento: 'FE' | 'TE' = original.tipoDocumento === 'FE' ? 'FE' : 'TE';
    const branch = original.emisor.sucursal || cfg?.sucursal || activeTenant.haciendaConfig?.sucursal || '001';
    const terminal = original.emisor.terminal || cfg?.terminal || activeTenant.haciendaConfig?.terminal || '00001';
    const fechaEmision = new Date();
    let numero: number;
    try {
      numero = await this.reserveConsecutiveNumber(branch, terminal, tipoDocumento);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'No se pudo reservar un consecutivo seguro.';
      onStatusChange?.('RECHAZADO', `No se envió a Hacienda: no se pudo reservar un consecutivo seguro. ${detail}`, true);
      return null;
    }
    const built = buildClaveYConsecutivo({
      cedula: original.emisor.cedulaJuridica,
      branchCode: branch,
      terminalCode: terminal,
      tipo: tipoDocumento,
      numero,
      fecha: fechaEmision
    });

    const sustituto: ElectronicInvoiceCR = {
      ...original,
      clave50Digitos: built.clave,
      consecutivo: built.consecutivo,
      tipoDocumento,
      fechaEmision: fechaEmision.toISOString(),
      estadoHacienda: 'PROCESANDO',
      errorMensaje: undefined,
      sustituyeClave: original.clave50Digitos,
      sustituidoPorClave: undefined,
      referencia: {
        clave: original.clave50Digitos,
        fechaEmision: formatHaciendaDate(new Date(original.fechaEmision as any)),
        tipoDoc: tipoDocumento,
        codigo: '16',
        razon: `Sustitución de comprobante rechazado por el Ministerio de Hacienda${original.errorMensaje ? `: ${original.errorMensaje.slice(0, 220)}` : ''}`
      }
    };
    try {
      sustituto.xmlContent = generateHaciendaXmlV44(sustituto, activeTenant);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Error desconocido al generar el XML.';
      onStatusChange?.('RECHAZADO', `No se envió a Hacienda: falló la generación del XML sustitutivo. El consecutivo ${sustituto.consecutivo} quedó consumido y no se reutilizará. ${detail}`, true);
      return null;
    }

    onStatusChange?.('PROCESANDO', `Emitiendo comprobante sustitutivo ${sustituto.clave50Digitos}.`);
    this.emitInvoice(sustituto, onStatusChange, activeTenant.haciendaConfig || cfg || undefined);
    return sustituto;
  }

  public async voidInvoice(
    clave: string, 
    onStatusChange?: HaciendaStatusChange,
    tenant?: TenantInfo
  ) {
    const inv = this.invoices.find(i => i.clave50Digitos === clave);
    if (!inv) {
      onStatusChange?.('RECHAZADO', 'No se encontró el comprobante para anular.', true);
      return;
    }
    if (inv.estadoHacienda !== 'ACEPTADO') {
      if (onStatusChange) onStatusChange(inv.estadoHacienda, 'Solo un comprobante aceptado puede anularse mediante Nota de Crédito. Un comprobante rechazado debe sustituirse.', true);
      return;
    }
    // Emisión oficial de Nota de Crédito Electrónica v4.4 a Hacienda
    const cfg = this.getConfig();
    if (cfg && (cfg.atvUsername || tenant?.haciendaConfig?.atvUsername)) {
      const activeTenant: TenantInfo = tenant || {
        id: 'current',
        name: inv.emisor.nombre,
        cedulaJuridica: inv.emisor.cedulaJuridica,
        email: inv.emisor.correo,
        phone: '50622222222',
        location: 'Costa Rica',
        plan: 'pro',
        status: 'ACTIVE',
        currency: inv.moneda,
        monthlyFee: 0,
        haciendaConfig: cfg
      };

      const branch = inv.emisor.sucursal || cfg.sucursal || '001';
      const terminal = inv.emisor.terminal || cfg.terminal || '00001';
      let ncNumero: number;
      try {
        ncNumero = await this.reserveConsecutiveNumber(branch, terminal, 'NC');
      } catch (error) {
        onStatusChange?.('ACEPTADO', error instanceof Error ? error.message : 'No se pudo reservar un consecutivo seguro; la factura continúa aceptada.', true);
        return;
      }
      const now = new Date();
      const { clave: ncClave, consecutivo: ncConsecutivo } = buildClaveYConsecutivo({
        cedula: inv.emisor.cedulaJuridica,
        branchCode: branch,
        terminalCode: terminal,
        tipo: 'NC',
        numero: ncNumero,
        fecha: now
      });

      const notaCredito: ElectronicInvoiceCR = {
        ...inv,
        clave50Digitos: ncClave,
        consecutivo: ncConsecutivo,
        tipoDocumento: 'NC',
        fechaEmision: now.toISOString(),
        estadoHacienda: 'PROCESANDO',
        referencia: {
          clave: inv.clave50Digitos,
          fechaEmision: formatHaciendaDate(new Date(inv.fechaEmision as any)),
          tipoDoc: inv.tipoDocumento === 'FE' ? 'FE' : 'TE',
          codigo: '01',
          razon: 'Anulación de comprobante por Nota de Crédito'
        }
      };

      const ncXml = generateHaciendaXmlV44(notaCredito, activeTenant);
      notaCredito.xmlContent = ncXml;

      if (onStatusChange) onStatusChange('PROCESANDO', 'Emitiendo Nota de Crédito v4.4 a Hacienda...');
      this.emitInvoice(notaCredito, (status, message, completed) => {
        if (status === 'ACEPTADO') this.updateInvoiceStatus(clave, 'ANULADO');
        onStatusChange?.(status, message, completed);
      }, activeTenant.haciendaConfig || cfg);
      return;
    }

    this.updateInvoiceStatus(clave, 'ANULADO');
    if (onStatusChange) onStatusChange('ANULADO', 'Factura marcada como anulada localmente.', true);
  }

  private updateInvoiceStatus(
    clave: string, 
    status: 'ACEPTADO' | 'PROCESANDO' | 'RECHAZADO' | 'ANULADO',
    signedXmlBase64?: string,
    errorMensaje?: string
  ) {
    const currentInvoice = this.invoices.find(inv => inv.clave50Digitos === clave);
    const currentStatus = normalizeHaciendaStatus(currentInvoice?.estadoHacienda);
    const nextStatus = normalizeHaciendaStatus(status);
    if (currentStatus && nextStatus && !canTransitionHaciendaStatus(currentStatus, nextStatus)) return;

    this.invoices = this.invoices.map(inv => {
      if (inv.clave50Digitos === clave) {
        let signedXmlContent = inv.signedXmlContent;
        if (signedXmlBase64) {
          try { signedXmlContent = decodeURIComponent(escape(atob(signedXmlBase64))); } catch { /* keep previous */ }
        }
        return { 
          ...inv, 
          estadoHacienda: status,
          signedXmlContent,
          errorMensaje: status === 'RECHAZADO' ? (errorMensaje || inv.errorMensaje) : undefined
        };
      }
      return inv;
    });
    if (status === 'RECHAZADO') {
      const rejectedReplacement = this.invoices.find(inv => inv.clave50Digitos === clave);
      if (rejectedReplacement?.sustituyeClave) {
        this.invoices = this.invoices.map(inv => inv.clave50Digitos === rejectedReplacement.sustituyeClave
          && inv.sustituidoPorClave === clave
          ? { ...inv, sustituidoPorClave: undefined }
          : inv);
      }
    }
    this.persist();

    // Envío automático del comprobante y XML al correo del cliente mediante Resend
    if (status === 'ACEPTADO') {
      this.sendEmailNotification(clave).catch(() => {});
    }
  }

  private async sendEmailNotification(clave: string): Promise<void> {
    const inv = this.invoices.find(i => i.clave50Digitos === clave);
    if (!inv || !inv.receptor?.correo) return;

    try {
      await fetch('/api/email/send-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.getAuthHeaders() },
        body: JSON.stringify({
          to: inv.receptor.correo,
          customerName: inv.receptor.nombre,
          restaurantName: inv.emisor.nombre,
          clave: inv.clave50Digitos,
          consecutivo: inv.consecutivo,
          total: inv.totalComprobante,
          docType: inv.tipoDocumento,
          xmlContent: inv.signedXmlContent || inv.xmlContent
        })
      });
      console.log(`[HaciendaService] Comprobante enviado por correo a ${inv.receptor.correo} con éxito.`);
    } catch (e) {
      console.warn('[HaciendaService] Error al enviar comprobante por correo:', e);
    }
  }
}

export const haciendaService = new HaciendaService();
