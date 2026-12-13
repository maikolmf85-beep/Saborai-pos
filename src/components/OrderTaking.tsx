import React, { useState, useRef, useEffect } from 'react';
import { MenuItem, Table, TableItem, SubAccount, TenantInfo, UserRole, UserProfile } from '../types';
import { 
  Sparkles, 
  Plus, 
  Minus, 
  ChevronDown,
  Trash2, 
  Send, 
  Search, 
  ChevronLeft, 
  UserPlus, 
  Edit2, 
  Check, 
  User, 
  Wallet, 
  ArrowRightLeft, 
  ReceiptText,
  Printer,
  X,
  Mic,
  MicOff
} from 'lucide-react';
import { QuickPaymentModal } from './QuickPaymentModal';
import { soundService } from '../services/soundEffects';
import { PosNotification } from './NotificationToast';
import { printerService } from '../services/printerService';
import { runBeforeOrderExit } from '../services/orderPrintProgress';
import { inventoryService } from '../services/inventoryService';
import { getConfiguredOrRecommendedModifiers } from '../services/modifierRecommendationService';
import { getDefaultTableServerName, isGenericTableServer } from '../services/tableWaiterAssignment';
import { VoiceFinalResultCollector } from '../services/voiceFinalResultCollector';

interface OrderTakingProps {
  table: Table;
  tenant: TenantInfo;
  menuItems: MenuItem[];
  onSaveOrder: (updatedTable: Table) => void | Table | Promise<void | Table>;
  onBackToTables: () => void;
  onDirectInvoice?: (table: Table) => void;
  onNotify?: (notif: PosNotification) => void;
  userRole?: UserRole;
  currentUser?: UserProfile | null;
  onOpenQuickSwitch?: () => void;
  staffList?: UserProfile[];
}

export const OrderTaking: React.FC<OrderTakingProps> = ({
  table,
  tenant,
  menuItems,
  onSaveOrder,
  onBackToTables,
  onDirectInvoice,
  onNotify,
  userRole,
  currentUser,
  onOpenQuickSwitch,
  staffList = []
}) => {
  const assignedServerName = table?.activeOrder?.server && !isGenericTableServer(table.activeOrder.server)
    ? table.activeOrder.server
    : getDefaultTableServerName(currentUser, staffList, 'Salonero Encargado');

  const [activeCategory, setActiveCategory] = useState<string>('Todas');
  const [searchTerm, setSearchTerm] = useState('');
  
  // Subaccounts / Named Diners state
  const initialSubAccounts: SubAccount[] = table?.activeOrder?.subAccounts?.length
    ? table.activeOrder.subAccounts
    : [
        { id: 1, name: 'Cuenta 1' }
      ];

  const [subAccounts, setSubAccounts] = useState<SubAccount[]>(initialSubAccounts);
  const [selectedSubAccount, setSelectedSubAccount] = useState<number>(initialSubAccounts[0]?.id || 1);
  const [editingDinerId, setEditingDinerId] = useState<number | null>(null);
  const [editingDinerName, setEditingDinerName] = useState('');

  const [currentOrderItems, setCurrentOrderItems] = useState<TableItem[]>(
    table?.activeOrder?.items || []
  );
  
  const [selectedItemForNotes, setSelectedItemForNotes] = useState<string | null>(null);
  const [itemNoteText, setItemNoteText] = useState('');
  const [expandedOrderItemId, setExpandedOrderItemId] = useState<string | null>(null);

  // Transfer item state
  const [transferringItem, setTransferringItem] = useState<TableItem | null>(null);
  const [transferQty, setTransferQty] = useState<number>(1);
  const [targetDinerId, setTargetDinerId] = useState<number>(initialSubAccounts[1]?.id || initialSubAccounts[0].id);

  // Payment modal state
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paymentTargetDiner, setPaymentTargetDiner] = useState<{ id: number | 'ALL'; name?: string }>({ id: 'ALL' });
  const [orderSentBanner, setOrderSentBanner] = useState(false);
  const [isSendingOrder, setIsSendingOrder] = useState(false);
  const [isReprintingOrder, setIsReprintingOrder] = useState(false);
  const orderPrintLockRef = useRef(false);
  const manualReprintLockRef = useRef(false);
  const generatedOrderNumberRef = useRef<string | null>(null);
  const [confirmClearOrder, setConfirmClearOrder] = useState(false);

  // Modifiers state
  const [selectedProductForMods, setSelectedProductForMods] = useState<import('../types').MenuItem | null>(null);
  const [currentModSelections, setCurrentModSelections] = useState<{ modifierName: string; choiceName: string; extraPrice: number }[]>([]);

  const [activeSubcategory, setActiveSubcategory] = useState<string>('Todas');
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const voiceRecognitionRef = useRef<any>(null);

  useEffect(() => () => {
    const recognition = voiceRecognitionRef.current;
    voiceRecognitionRef.current = null;
    if (recognition) {
      try { recognition.abort(); } catch {}
    }
  }, []);

  const stockPredictions = inventoryService.getStockPredictions(menuItems);
  const stockPredictionsMap = new Map(stockPredictions.map(p => [p.itemId, p]));

  const currentDiner = subAccounts.find(s => s.id === selectedSubAccount) || subAccounts[0];

  const selectedOrderItems = currentOrderItems.filter(i => i.subAccountId === selectedSubAccount);

  const categories = ['Todas', ...Array.from(new Set(menuItems.map(i => i.category)))];

  const currentCategoryItems = menuItems.filter(i => activeCategory === 'Todas' || i.category === activeCategory);
  const availableSubcategories = activeCategory === 'Todas' 
    ? [] 
    : ['Todas', ...Array.from(new Set(currentCategoryItems.map(i => i.subcategory).filter(Boolean))) as string[]];

  const filteredMenuItems = currentCategoryItems.filter(item => {
    const matchesSubcategory = activeSubcategory === 'Todas' || item.subcategory === activeSubcategory;
    const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                          item.description.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesSubcategory && matchesSearch;
  });

  const handleCategoryClick = (cat: string) => {
    setActiveCategory(cat);
    setActiveSubcategory('Todas');
  };

  const handleAddDiner = () => {
    const nextId = Math.max(...subAccounts.map(s => s.id), 0) + 1;
    const newDiner: SubAccount = {
      id: nextId,
      name: `Cuenta ${nextId}`
    };
    const updated = [...subAccounts, newDiner];
    setSubAccounts(updated);
    setSelectedSubAccount(nextId);
  };

  const handleSaveDinerName = (id: number) => {
    if (!editingDinerName.trim()) {
      setEditingDinerId(null);
      return;
    }
    const updatedSubs = subAccounts.map(s => s.id === id ? { ...s, name: editingDinerName.trim() } : s);
    setSubAccounts(updatedSubs);

    const updatedItems = currentOrderItems.map(i => 
      i.subAccountId === id ? { ...i, dinerName: editingDinerName.trim() } : i
    );
    setCurrentOrderItems(updatedItems);
    setEditingDinerId(null);
    setEditingDinerName('');
  };

  const handleToggleQuickModifier = (itemId: string, modifierText: string) => {
    setCurrentOrderItems(prev => prev.map(item => {
      if (item.id !== itemId) return item;
      const currentNotes = item.notes || '';
      let newNotes = '';
      if (currentNotes.includes(modifierText)) {
        newNotes = currentNotes
          .split(',')
          .map(s => s.trim())
          .filter(s => s && s !== modifierText)
          .join(', ');
      } else {
        newNotes = currentNotes ? `${currentNotes}, ${modifierText}` : modifierText;
      }
      return { ...item, notes: newNotes };
    }));
  };

  const handleAddItem = (product: MenuItem) => {
    const isOutOfStock = product.available === false || (product.ingredients && product.ingredients.length > 0 && product.ingredients.some(ing => ing.currentStock <= 0));
    if (isOutOfStock) {
      if (onNotify) {
        onNotify({
          id: `stock_${Date.now()}`,
          type: 'INVENTORY_LOW',
          title: 'Platillo Agotado',
          message: `${product.name} no se puede ordenar porque sus insumos están agotados.`,
          timestamp: new Date()
        });
      } else {
        alert(`El platillo "${product.name}" está agotado por falta de insumos.`);
      }
      return;
    }

    if (product.modifiers && product.modifiers.length > 0) {
      setSelectedProductForMods(product);
      setCurrentModSelections([]);
      return;
    }
    _executeAddItem(product, []);
  };

  const _executeAddItem = (product: MenuItem, modifiers: { modifierName: string; choiceName: string; extraPrice: number }[]) => {
    // Buscar un ítem idéntico que AÚN NO se haya enviado al KDS
    const existingIndex = currentOrderItems.findIndex(
      i => i.name === product.name && 
           i.subAccountId === selectedSubAccount && 
           !i.kdsStatus &&
           JSON.stringify(i.selectedModifiers || []) === JSON.stringify(modifiers)
    );

    if (existingIndex > -1) {
      const updated = [...currentOrderItems];
      updated[existingIndex].quantity += 1;
      setCurrentOrderItems(updated);
    } else {
      const extraPrice = modifiers.reduce((sum, mod) => sum + (mod.extraPrice || 0), 0);
      const newItem: TableItem = {
        id: `item_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        name: product.name,
        price: product.price + extraPrice,
        quantity: 1,
        subAccountId: selectedSubAccount,
        dinerName: currentDiner.name,
        cabysCode: product.cabysCode,
        taxRate: product.taxRate,
        category: product.station === 'Bar' ? 'Bar' : 'Cocina',
        selectedModifiers: modifiers.length > 0 ? modifiers : undefined
      };
      setCurrentOrderItems([...currentOrderItems, newItem]);
    }
    
    if (selectedProductForMods) {
      setSelectedProductForMods(null);
      setCurrentModSelections([]);
    }
  };

  const startVoiceOrder = () => {
    if (voiceRecognitionRef.current) return;
    // @ts-ignore
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      if (onNotify) {
        onNotify({
          id: `voice_err_${Date.now()}`,
          type: 'HACIENDA_UPDATE',
          title: 'Voz no soportada',
          message: 'Tu navegador no soporta reconocimiento por voz. Te sugerimos usar Google Chrome o Edge.',
          timestamp: new Date()
        });
      }
      return;
    }

    let recognition: any = null;
    try {
      recognition = new SpeechRecognition();
      recognition.lang = 'es-CR';
      recognition.continuous = false;
      recognition.interimResults = false;

      const finalResults = new VoiceFinalResultCollector();
      let transcriptConsumed = false;
      const finishRecognition = () => {
        if (voiceRecognitionRef.current !== recognition) return;
        voiceRecognitionRef.current = null;
        setIsListeningVoice(false);
        if (transcriptConsumed) return;
        transcriptConsumed = true;
        const transcript = finalResults.getTranscript();
        if (transcript) parseAndExecuteVoiceCommand(transcript);
      };

      recognition.onstart = () => {
        if (voiceRecognitionRef.current === recognition) setIsListeningVoice(true);
      };
      recognition.onresult = (event: any) => {
        if (voiceRecognitionRef.current !== recognition) return;
        finalResults.add(event.results);
      };
      recognition.onerror = finishRecognition;
      recognition.onend = finishRecognition;

      voiceRecognitionRef.current = recognition;
      recognition.start();
    } catch {
      if (voiceRecognitionRef.current === recognition) voiceRecognitionRef.current = null;
      setIsListeningVoice(false);
    }
  };

  const stopVoiceOrder = () => {
    if (voiceRecognitionRef.current) {
      try { voiceRecognitionRef.current.stop(); } catch {}
    }
    setIsListeningVoice(false);
  };

  const parseAndExecuteVoiceCommand = (rawTranscript: string) => {
    const text = rawTranscript.trim().toLowerCase();
    if (!text) return;

    const numberWords: Record<string, number> = {
      'un': 1, 'una': 1, 'uno': 1, '1': 1,
      'dos': 2, '2': 2,
      'tres': 3, '3': 3,
      'cuatro': 4, '4': 4,
      'cinco': 5, '5': 5,
      'seis': 6, '6': 6,
      'siete': 7, '7': 7,
      'ocho': 8, '8': 8,
      'nueve': 9, '9': 9,
      'diez': 10, '10': 10
    };

    const itemsToAdd: { product: MenuItem; quantity: number }[] = [];

    for (const item of menuItems) {
      const itemNameLower = item.name.toLowerCase();
      if (text.includes(itemNameLower)) {
        const beforeIndex = text.indexOf(itemNameLower);
        const prefix = text.substring(Math.max(0, beforeIndex - 15), beforeIndex).trim();
        const prefixWords = prefix.split(/\s+/);
        const lastWord = prefixWords[prefixWords.length - 1];
        const qty = numberWords[lastWord] || 1;
        itemsToAdd.push({ product: item, quantity: qty });
      }
    }

    if (itemsToAdd.length > 0) {
      for (const { product, quantity } of itemsToAdd) {
        for (let q = 0; q < quantity; q++) {
          _executeAddItem(product, []);
        }
      }
      soundService.playSuccessChime();
      if (onNotify) {
        onNotify({
          id: `voice_${Date.now()}`,
          type: 'ORDER_READY',
          title: '🎤 Comanda por Voz',
          message: `Nyza agregó: ${itemsToAdd.map(i => `${i.quantity}x ${i.product.name}`).join(', ')}`,
          timestamp: new Date()
        });
      }
    } else {
      setSearchTerm(rawTranscript);
      if (onNotify) {
        onNotify({
          id: `voice_search_${Date.now()}`,
          type: 'NEW_ORDER',
          title: '🎤 Búsqueda por voz',
          message: `Filtrando platillos con: "${rawTranscript}"`,
          timestamp: new Date()
        });
      }
    }
  };

  const handleUpdateQuantity = (itemId: string, delta: number) => {
    const itemToUpdate = currentOrderItems.find(i => i.id === itemId);
    if (!itemToUpdate) return;

    // Si el ítem ya fue enviado al KDS y se intenta aumentar la cantidad, crear una nueva línea
    if (itemToUpdate.kdsStatus && delta > 0) {
      const unsentIndex = currentOrderItems.findIndex(
        i => i.name === itemToUpdate.name && i.subAccountId === itemToUpdate.subAccountId && !i.kdsStatus
      );
      if (unsentIndex > -1) {
        const updated = [...currentOrderItems];
        updated[unsentIndex].quantity += delta;
        setCurrentOrderItems(updated);
      } else {
        const newItem: TableItem = {
          ...itemToUpdate,
          id: `item_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          quantity: delta,
          kdsStatus: undefined,
          kdsOrderId: undefined
        };
        setCurrentOrderItems([...currentOrderItems, newItem]);
      }
      return;
    }

    const updated = currentOrderItems
      .map(item => {
        if (item.id === itemId) {
          const newQty = item.quantity + delta;
          return newQty > 0 ? { ...item, quantity: newQty } : null;
        }
        return item;
      })
      .filter((item): item is TableItem => item !== null);

    setCurrentOrderItems(updated);
  };

  const handleOpenNotes = (item: TableItem) => {
    setSelectedItemForNotes(item.id);
    setItemNoteText(item.notes || '');
  };

  const handleSaveNote = () => {
    if (!selectedItemForNotes) return;
    const updated = currentOrderItems.map(i => 
      i.id === selectedItemForNotes ? { ...i, notes: itemNoteText } : i
    );
    setCurrentOrderItems(updated);
    setSelectedItemForNotes(null);
    setItemNoteText('');
  };

  const handleExecuteTransfer = () => {
    if (!transferringItem) return;
    const targetDiner = subAccounts.find(s => s.id === targetDinerId);
    if (!targetDiner) return;

    if (transferQty >= transferringItem.quantity) {
      const updated = currentOrderItems.map(i => 
        i.id === transferringItem.id 
          ? { ...i, subAccountId: targetDiner.id, dinerName: targetDiner.name } 
          : i
      );
      setCurrentOrderItems(updated);
    } else {
      const remainingQty = transferringItem.quantity - transferQty;
      const updated = currentOrderItems.map(i => 
        i.id === transferringItem.id ? { ...i, quantity: remainingQty } : i
      );
      const splitItem: TableItem = {
        ...transferringItem,
        id: `item_${Date.now()}_split`,
        quantity: transferQty,
        subAccountId: targetDiner.id,
        dinerName: targetDiner.name
      };
      setCurrentOrderItems([...updated, splitItem]);
    }

    soundService.playSuccessChime();
    if (onNotify) {
      onNotify({
        id: `move_${Date.now()}`,
        type: 'ORDER_READY',
        title: 'Ítem Trasladado',
        message: `Se movió ${transferQty}x "${transferringItem.name}" a ${targetDiner.name}.`,
        timestamp: new Date()
      });
    }

    setTransferringItem(null);
  };

  const cloneCurrentOrderItems = (): TableItem[] => currentOrderItems.map(item => ({
    ...item,
    selectedModifiers: item.selectedModifiers?.map(modifier => ({ ...modifier }))
  }));

  const getOrderNumber = (): string => {
    const existing = table?.activeOrder?.orderNumber;
    if (existing) return existing;
    if (!generatedOrderNumberRef.current) {
      generatedOrderNumberRef.current = `ORD-${Math.floor(1000 + Math.random() * 9000)}`;
    }
    return generatedOrderNumberRef.current;
  };

  const buildUpdatedTable = (items: TableItem[]): Table => ({
    ...table,
    status: 'OCCUPIED',
    activeOrder: {
      ...(table?.activeOrder || {}),
      orderNumber: getOrderNumber(),
      server: assignedServerName,
      openedAt: table?.activeOrder?.openedAt || 'Ahora',
      subAccounts,
      items: items.map(item => ({ ...item, selectedModifiers: item.selectedModifiers?.map(modifier => ({ ...modifier })) }))
    }
  });

  const printOrderPayload = (items: TableItem[], orderNumber: string) => ({
    tableId: table.id,
    printTrackingKey: table?.activeOrder?.printTrackingKey,
    tableName: table.name,
    orderNumber,
    server: assignedServerName,
    items: items.map(item => {
      const printLine = {
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        notes: item.notes,
        modifiers: item.selectedModifiers?.map(modifier => modifier.choiceName),
        category: item.category,
        kdsStatus: item.kdsStatus
      };
      return {
        ...printLine,
        legacyBaseline: Boolean(item.kdsStatus)
      };
    })
  });

  const reportPrintResults = (results: import('../types/printer').PrintResult[], mode: 'incremental' | 'manual', notifyWhenEmpty = false, showSuccessBanner = true) => {
    if (results.length === 0) {
      if (notifyWhenEmpty) {
        onNotify?.({
          id: `print_no_change_${Date.now()}`,
          type: 'ORDER_READY',
          title: mode === 'manual' ? 'No hay productos para reimprimir' : 'Sin cambios para enviar',
          message: mode === 'manual' ? 'La comanda no tiene productos.' : 'No se generó otra impresión porque no hay líneas ni cantidades nuevas.',
          timestamp: new Date()
        });
      }
      return;
    }

    const accepted = results.filter(result => result.success);
    const failed = results.filter(result => !result.success);
    const warningText = results.map(result => result.warning).filter(Boolean).join(' ');
    const details = failed.map(result => result.error).filter(Boolean).join(' ');
    const hasBar = currentOrderItems.some(item => item.category === 'Bar');
    const hasKitchen = currentOrderItems.some(item => item.category === 'Cocina' || !item.category);
    const stationName = hasBar && hasKitchen ? 'Bar y Cocina' : hasBar ? 'Bar' : 'Cocina';
    const primaryStation = hasBar && !hasKitchen ? 'Bar' : 'Cocina';

    if (mode === 'incremental' && accepted.length > 0) {
      soundService.playNewOrderSound(primaryStation);
      if (failed.length === 0 && showSuccessBanner) {
        setOrderSentBanner(true);
        setTimeout(() => setOrderSentBanner(false), 2500);
      }
    }

    onNotify?.({
      id: `print_result_${Date.now()}_${Math.random()}`,
      type: failed.length > 0 ? 'HACIENDA_UPDATE' : 'NEW_ORDER',
      title: failed.length > 0
        ? (accepted.length > 0 ? 'Envío parcial de comanda' : 'Impresión pendiente')
        : (mode === 'manual' ? 'Reimpresión completa aceptada' : `Envío aceptado por ${stationName}`),
      message: failed.length > 0
        ? `${table.name}: ${accepted.length} destino(s) aceptaron el trabajo y ${failed.length} fallaron. Los trabajos fallidos siguen pendientes con la misma clave; vuelve a tocar «Enviar Comanda» para reintentarlos. ${details}`
        : `${table.name}: el transporte aceptó ${accepted.length} trabajo(s).${warningText ? ` ${warningText}` : ' Verifica el ticket físico.'}`,
      station: primaryStation,
      tableNumber: table.number,
      server: assignedServerName,
      timestamp: new Date()
    });
  };

  const handleSaveAndNotifyKitchen = async () => {
    if (orderPrintLockRef.current) return;
    orderPrintLockRef.current = true;
    setIsSendingOrder(true);
    setOrderSentBanner(false);
    const printItems = cloneCurrentOrderItems();
    const updatedTable = buildUpdatedTable(printItems);

    try {
      const savedTable = await onSaveOrder(updatedTable);
      const confirmedItems = savedTable?.activeOrder?.items || updatedTable.activeOrder?.items || printItems;
      setCurrentOrderItems(confirmedItems.map(item => ({
        ...item,
        selectedModifiers: item.selectedModifiers?.map(modifier => ({ ...modifier }))
      })));
      const results = await printerService.printPendingKitchenBarOrder(printOrderPayload(printItems, getOrderNumber()));
      reportPrintResults(results, 'incremental', true);
    } catch (error) {
      onNotify?.({
        id: `print_save_error_${Date.now()}`,
        type: 'HACIENDA_UPDATE',
        title: 'No se pudo enviar la comanda',
        message: error instanceof Error ? error.message : 'No se confirmó el guardado o el envío. La comanda permanece abierta para reintentar.',
        timestamp: new Date()
      });
    } finally {
      orderPrintLockRef.current = false;
      setIsSendingOrder(false);
    }
  };

  const handleLeaveOrder = async () => {
    if (orderPrintLockRef.current) return;
    orderPrintLockRef.current = true;
    setIsSendingOrder(true);
    const printItems = cloneCurrentOrderItems();
    const updatedTable = buildUpdatedTable(printItems);

    try {
      await runBeforeOrderExit({
        save: async () => {
          await onSaveOrder(updatedTable);
        },
        dispatch: async () => {
          const results = await printerService.printPendingKitchenBarOrder(printOrderPayload(printItems, getOrderNumber()));
          reportPrintResults(results, 'incremental', false, false);
          return results;
        },
        navigate: onBackToTables,
        onDispatchError: error => onNotify?.({
          id: `print_exit_error_${Date.now()}`,
          type: 'HACIENDA_UPDATE',
          title: 'La comanda quedó guardada; el relay no respondió',
          message: `Los productos nuevos siguen pendientes y no se marcaron como enviados. Abre de nuevo la mesa y toca «Enviar Comanda» para reintentar. ${error instanceof Error ? error.message : ''}`,
          timestamp: new Date()
        })
      });
    } catch (error) {
      onNotify?.({
        id: `print_exit_save_error_${Date.now()}`,
        type: 'HACIENDA_UPDATE',
        title: 'No se pudo guardar la comanda',
        message: 'No salí de la comanda para evitar perder los cambios. Revisa la conexión e intenta de nuevo.',
        timestamp: new Date()
      });
    } finally {
      orderPrintLockRef.current = false;
      setIsSendingOrder(false);
    }
  };

  const handleManualReprint = async () => {
    if (manualReprintLockRef.current) return;
    manualReprintLockRef.current = true;
    setIsReprintingOrder(true);
    try {
      const printItems = cloneCurrentOrderItems();
      const results = await printerService.printKitchenBarOrder({
        tableName: table.name,
        orderNumber: getOrderNumber(),
        server: assignedServerName,
        items: printOrderPayload(printItems, getOrderNumber()).items
      });
      reportPrintResults(results, 'manual', true);
    } catch (error) {
      onNotify?.({
        id: `manual_print_error_${Date.now()}`,
        type: 'HACIENDA_UPDATE',
        title: 'No se pudo reimprimir',
        message: error instanceof Error ? error.message : 'El trabajo de reimpresión no fue aceptado.',
        timestamp: new Date()
      });
    } finally {
      manualReprintLockRef.current = false;
      setIsReprintingOrder(false);
    }
  };

  const handleOpenPayment = (subAccountId: number | 'ALL', dinerName?: string) => {
    setPaymentTargetDiner({ id: subAccountId, name: dinerName });
    setPaymentModalOpen(true);
  };

  const handlePaymentComplete = async (_method: string, _amount: number, serverOrderClosed: boolean) => {
    const isAll = paymentTargetDiner.id === 'ALL';
    const remainingItems = isAll ? [] : currentOrderItems.filter(i => i.subAccountId !== paymentTargetDiner.id);

    if (serverOrderClosed) {
      const updatedTable: Table = {
        ...table,
        status: 'AVAILABLE',
        activeOrder: undefined
      };
      await onSaveOrder(updatedTable);
      onBackToTables();
    } else {
      const itemsToKeep = remainingItems.length > 0 ? remainingItems : currentOrderItems;
      if (remainingItems.length === 0 && onNotify) onNotify({
        id: `payment_balance_remaining_${table.id}_${Date.now()}`,
        type: 'SYNC_ERROR',
        title: 'Pago confirmado; orden abierta',
        message: 'El servidor indica que aún queda saldo. La mesa se mantiene abierta para revisar la cuenta.',
        timestamp: new Date()
      });
      const updatedTable: Table = {
        ...table,
        status: 'OCCUPIED',
        activeOrder: {
          ...(table?.activeOrder || {}),
          orderNumber: table?.activeOrder?.orderNumber || `ORD-${Math.floor(1000 + Math.random() * 9000)}`,
          server: assignedServerName,
          openedAt: table?.activeOrder?.openedAt || 'Ahora',
          subAccounts: subAccounts,
          items: itemsToKeep
        }
      };
      await onSaveOrder(updatedTable);
      setCurrentOrderItems(itemsToKeep);
    }
  };

  // Calculations
  const isSimplified = tenant.taxRegime === 'SIMPLIFIED';
  const activeOrderItems = currentOrderItems.filter(i => i.subAccountId === selectedSubAccount);
  const subtotal = activeOrderItems.reduce((acc, it) => acc + (it.price * it.quantity), 0);
  const iva13 = isSimplified ? 0 : subtotal * 0.13;
  const servicio10 = subtotal * 0.10; // Ley N° 4946 de Costa Rica: 10% obligatorio por servicio en salón/mesa
  const totalWithTaxes = subtotal + iva13 + servicio10;

  // AI Pairing Suggestion
  const lastOrdered = currentOrderItems[currentOrderItems.length - 1];
  const aiSuggestion = lastOrdered 
    ? menuItems.find(m => m.name === lastOrdered.name)?.aiSuggestedPairing 
    : 'Maridaje sugerido: Café Geisha o Copa de Tinto Malbec.';
  const smartModifierSuggestions = lastOrdered
    ? getConfiguredOrRecommendedModifiers(menuItems.find(m => m.name === lastOrdered.name) || {
        id: lastOrdered.id,
        name: lastOrdered.name,
        description: '',
        price: lastOrdered.price,
        category: lastOrdered.category,
        station: lastOrdered.category === 'Bar' ? 'Bar' : 'Cocina',
        cabysCode: lastOrdered.cabysCode,
        taxRate: lastOrdered.taxRate,
        available: true,
        imageIcon: '',
        ingredients: []
      })
    : [];

  const selectedNoteItem = selectedItemForNotes
    ? currentOrderItems.find(item => item.id === selectedItemForNotes)
    : undefined;
  const selectedNoteMenuItem = selectedNoteItem
    ? menuItems.find(menuItem => menuItem.name === selectedNoteItem.name)
    : undefined;
  const noteModifierSuggestions = selectedNoteMenuItem
    ? getConfiguredOrRecommendedModifiers(selectedNoteMenuItem)
    : [];

  return (
    <div className="p-4 sm:p-6 max-w-[1700px] mx-auto space-y-5 animate-in fade-in duration-150">
      
      {/* Top Breadcrumb & Table Summary Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-stone-200">
        <div className="flex items-center gap-3">
          <button
            onClick={handleLeaveOrder}
            disabled={isSendingOrder}
            className="flex items-center gap-1.5 px-3 py-2 bg-stone-100 hover:bg-stone-200 disabled:opacity-60 text-stone-700 rounded-xl text-xs font-bold transition-all border border-stone-200"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>{isSendingOrder ? 'Guardando comanda…' : 'Volver a Mesas'}</span>
          </button>

          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-stone-900">{table?.name || 'Mesa'}</h2>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-stone-100 text-stone-600 border border-stone-200">
                {table?.activeOrder?.orderNumber || 'Nueva Comanda'}
              </span>
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-xs text-stone-500">
                {table?.zone || 'General'} • {table?.seats || 2} sillas
              </span>
              <span className="text-stone-300">•</span>
              {onOpenQuickSwitch ? (
                <button
                  type="button"
                  onClick={onOpenQuickSwitch}
                  className="inline-flex items-center gap-1.5 text-[11px] font-bold text-stone-800 bg-stone-100 hover:bg-[#588157]/15 hover:border-[#588157]/40 px-2 py-0.5 rounded-md border border-stone-200 transition-colors group cursor-pointer"
                  title="Cambiar salonero encargado con PIN"
                >
                  <User className="w-3 h-3 text-[#588157]" />
                  <span>Salonero: {assignedServerName}</span>
                  <ArrowRightLeft className="w-2.5 h-2.5 text-stone-400 group-hover:text-stone-700" />
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-800 bg-stone-100 px-2 py-0.5 rounded-md border border-stone-200">
                  <User className="w-3 h-3 text-[#588157]" />
                  <span>Salonero: {assignedServerName}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Diners Selector (Subcuentas) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <span className="text-[11px] font-bold text-stone-400 uppercase mr-1">Cuentas:</span>
          {subAccounts.map((diner) => {
            const isSelected = selectedSubAccount === diner.id;
            const count = currentOrderItems.filter(i => i.subAccountId === diner.id).reduce((s, it) => s + it.quantity, 0);

            return (
              <div key={diner.id} className="flex items-center">
                {editingDinerId === diner.id ? (
                  <div className="flex items-center gap-1 bg-white border border-stone-300 rounded-xl px-2 py-1">
                    <input
                      type="text"
                      value={editingDinerName}
                      onChange={(e) => setEditingDinerName(e.target.value)}
                      className="text-xs font-bold text-stone-900 w-24 focus:outline-none"
                      autoFocus
                    />
                    <button
                      onClick={() => handleSaveDinerName(diner.id)}
                      className="text-[#588157] hover:text-emerald-700 p-0.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setSelectedSubAccount(diner.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                      isSelected
                        ? 'bg-stone-900 text-white shadow-xs'
                        : 'bg-white text-stone-600 border border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    <User className={`w-3 h-3 ${isSelected ? 'text-[#a9b994]' : 'text-stone-400'}`} />
                    <span>{diner.name}</span>
                    {count > 0 && (
                      <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                        isSelected ? 'bg-[#588157] text-white' : 'bg-stone-200 text-stone-700'
                      }`}>
                        {count}
                      </span>
                    )}
                    <span 
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingDinerId(diner.id);
                        setEditingDinerName(diner.name);
                      }}
                      className="text-stone-400 hover:text-stone-200 pl-1"
                      title="Editar nombre"
                    >
                      <Edit2 className="w-2.5 h-2.5" />
                    </span>
                  </button>
                )}
              </div>
            );
          })}

          <button
            onClick={handleAddDiner}
            className="px-2.5 py-1.5 bg-white border border-dashed border-stone-300 hover:border-stone-400 text-stone-600 rounded-xl text-xs font-bold flex items-center gap-1 transition-all"
            title="Añadir cuenta para separar la mesa"
          >
            <UserPlus className="w-3 h-3 text-[#588157]" />
            <span>+ Cuenta</span>
          </button>
        </div>
      </div>
      
      {/* Current Diner text right below accounts header */}
      <div className="flex items-center justify-between mt-3 px-4 py-2 bg-stone-100 rounded-xl border border-stone-200/80 text-xs">
        <span className="text-stone-600">
          Agregando ítems a: <strong className="text-stone-900">{currentDiner?.name || 'Mesa'}</strong>
        </span>
        <span className="text-[11px] text-stone-400 font-medium">
          Toca un producto para sumar
        </span>
      </div>

      {/* Confirmation notification banner */}
      {orderSentBanner && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl text-xs font-bold flex items-center justify-between animate-in slide-in-from-top duration-200">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-600" />
            <span>El transporte aceptó el envío. La confirmación física depende de la respuesta de la impresora.</span>
          </div>
        </div>
      )}

      {/* Main 3-Column POS Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 lg:h-[calc(100vh-140px)]">
        
        {/* Left Column: Categories Sidebar (2 cols) */}
        <div className="lg:col-span-2 space-y-2 lg:overflow-y-auto scrollbar-none pb-4">
          <div className="sticky top-0 bg-stone-50/95 backdrop-blur-sm pb-2 pt-1 z-10 hidden lg:block">
            <h3 className="text-xs font-bold text-stone-400 uppercase tracking-wider pl-1">Menú</h3>
          </div>
          <div className="flex flex-row lg:flex-col gap-1.5 overflow-x-auto lg:overflow-visible pb-2 lg:pb-0 scrollbar-none">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => handleCategoryClick(cat)}
                className={`px-3 py-2.5 rounded-xl text-left text-xs font-bold whitespace-nowrap transition-all ${
                  activeCategory === cat
                    ? 'bg-stone-900 text-white shadow-xs'
                    : 'bg-white text-stone-600 border border-stone-200 hover:bg-stone-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Middle Column: Products Grid (6 cols) */}
        <div className="lg:col-span-6 space-y-4 lg:overflow-y-auto pb-6 scrollbar-none">
          
          {/* Search Bar & Subcategory Navigation */}
          <div className="flex flex-col gap-3 sticky top-0 bg-stone-50/95 backdrop-blur-sm z-10 pt-1 pb-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  placeholder="Buscar platillo, café o bebida..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-white border border-stone-200 rounded-2xl text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#588157]/40 placeholder:text-stone-400"
                />
              </div>

              {/* Botón de Comanda por Voz con Nyza */}
              <button
                type="button"
                onClick={isListeningVoice ? stopVoiceOrder : startVoiceOrder}
                className={`px-3 py-2.5 rounded-2xl border transition-all cursor-pointer flex items-center gap-1.5 shrink-0 ${
                  isListeningVoice 
                    ? 'bg-red-500 border-red-600 text-white animate-pulse shadow-md' 
                    : 'bg-white border-stone-200 text-stone-700 hover:bg-stone-100 hover:text-stone-900 shadow-xs'
                }`}
                title={isListeningVoice ? "Detener dictado por voz" : "Comandar por voz con Nyza (Ej: 'Dos Hamburguesas y un Café')"}
              >
                {isListeningVoice ? <Mic className="w-4 h-4 text-white" /> : <Mic className="w-4 h-4 text-[#588157]" />}
                <span className="hidden sm:inline text-xs font-bold">
                  {isListeningVoice ? 'Escuchando...' : 'Comanda por Voz'}
                </span>
              </button>
            </div>

            {/* Banner de escucha activa de comanda por voz */}
            {isListeningVoice && (
              <div className="px-3.5 py-2 bg-red-50 border border-red-200 text-red-900 rounded-xl text-xs font-semibold flex items-center justify-between animate-in fade-in">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-ping" />
                  <span>Nyza escuchando: Di el nombre y cantidad del platillo (ej. <em>"Dos Casados y un Café"</em>)...</span>
                </div>
                <button type="button" onClick={stopVoiceOrder} className="text-[11px] font-bold text-red-700 underline cursor-pointer">
                  Detener
                </button>
              </div>
            )}

            {availableSubcategories.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {availableSubcategories.map((sub) => (
                  <button
                    key={sub}
                    onClick={() => setActiveSubcategory(sub)}
                    className={`px-3 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap transition-all ${
                      activeSubcategory === sub
                        ? 'bg-stone-700 text-white shadow-xs'
                        : 'bg-white text-stone-500 border border-stone-200 hover:bg-stone-100'
                    }`}
                  >
                    {sub}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Copilot AI Pairing Pill con botón de venta cruzada / upselling directo */}
          {aiSuggestion && (
            <div className="px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-2xl flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-stone-700 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[#588157] shrink-0" />
                <span className="font-semibold text-stone-900 shrink-0">Saborai Copilot:</span>
                <span className="text-stone-600 truncate">{aiSuggestion}</span>
              </div>
              {(() => {
                const suggestedItem = menuItems.find(m => 
                  aiSuggestion.toLowerCase().includes(m.name.toLowerCase()) && m.available !== false
                );
                if (!suggestedItem) return null;
                return (
                  <button
                    type="button"
                    onClick={() => handleAddItem(suggestedItem)}
                    className="shrink-0 px-2.5 py-1 bg-stone-900 hover:bg-stone-800 text-white rounded-xl font-bold text-[11px] flex items-center gap-1 transition-all shadow-2xs cursor-pointer"
                    title={`Agregar ${suggestedItem.name} a la cuenta`}
                  >
                    <Plus className="w-3 h-3 text-[#a9b994]" />
                    <span>+ {suggestedItem.name}</span>
                  </button>
                );
              })()}
            </div>
          )}

          {lastOrdered && smartModifierSuggestions.length > 0 && (
            <div className="px-4 py-2 bg-emerald-50/70 border border-emerald-200 rounded-2xl flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-emerald-900 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Sugerencias de Nyza para {lastOrdered.name}:
              </span>
              {smartModifierSuggestions.map(suggestion => {
                const label = suggestion.label;
                const active = (lastOrdered.notes || '').split(',').map(s => s.trim()).includes(label);
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => handleToggleQuickModifier(lastOrdered.id, label)}
                    className={`px-2.5 py-1 rounded-xl border font-semibold transition-colors ${active ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-100'}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Clean Menu Items Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {filteredMenuItems.length === 0 ? (
              <div className="col-span-full py-16 text-center bg-stone-50 border border-dashed border-stone-200 rounded-3xl p-6">
                <div className="w-10 h-1 rounded-full bg-stone-200 mx-auto mb-4" aria-hidden="true" />
                <p className="text-sm font-bold text-stone-700">No hay productos en esta categoría</p>
                <p className="text-xs text-stone-400 mt-1 max-w-xs mx-auto">
                  Agrega platillos desde el Catálogo o Menú para comenzar a tomar pedidos.
                </p>
              </div>
            ) : (
              filteredMenuItems.map((item) => {
                const isOutOfStock = item.available === false || (item.ingredients && item.ingredients.length > 0 && item.ingredients.some(ing => ing.currentStock <= 0));
                const qtyInOrder = currentOrderItems
                  .filter(oi => oi.name === item.name)
                  .reduce((sum, oi) => sum + oi.quantity, 0);
                const prediction = stockPredictionsMap.get(item.id);

                return (
                  <button
                    key={item.id}
                    onClick={() => handleAddItem(item)}
                    disabled={isOutOfStock}
                    className={`group relative p-4 bg-white border rounded-2xl text-left transition-all duration-150 flex flex-col justify-between ${
                      isOutOfStock
                        ? 'opacity-60 bg-stone-50 border-dashed border-red-200 cursor-not-allowed'
                        : qtyInOrder > 0
                        ? 'border-[#588157] ring-2 ring-[#588157]/15 shadow-xs hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 cursor-pointer'
                        : 'border-stone-200 hover:border-[#588157] hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {qtyInOrder > 0 && (
                            <span className="text-[11px] font-black px-2 py-0.5 rounded-full bg-[#588157] text-white shadow-xs">
                              {qtyInOrder}x
                            </span>
                          )}
                          {isOutOfStock ? (
                            <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200">
                              Agotado
                            </span>
                          ) : prediction && prediction.isCritical ? (
                            <span 
                              className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300"
                              title={`Insumo crítico: ${prediction.criticalIngredient}`}
                            >
                              Quedan ~{prediction.remainingPortions}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-stone-100 text-stone-500">
                              {item.station}
                            </span>
                          )}
                        </div>
                      </div>

                      <h4 className={`text-sm font-bold mt-2 line-clamp-1 ${isOutOfStock ? 'text-stone-400 line-through' : 'text-stone-900 group-hover:text-[#588157]'}`}>
                        {item.name}
                      </h4>
                      <p className="text-[11px] text-stone-500 line-clamp-1 mt-0.5">
                        {isOutOfStock ? 'Insumos agotados en cocina/bar' : item.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between pt-3 mt-2 border-t border-stone-100">
                      <span className={`text-sm font-black ${isOutOfStock ? 'text-stone-400' : 'text-stone-900'}`}>
                        ₡{item.price.toLocaleString()}
                      </span>
                      <span className={`w-7 h-7 rounded-xl flex items-center justify-center transition-colors ${
                        isOutOfStock 
                          ? 'bg-stone-200 text-stone-400' 
                          : qtyInOrder > 0
                          ? 'bg-[#588157] text-white'
                          : 'bg-stone-100 group-hover:bg-[#588157] group-hover:text-white text-stone-600'
                      }`}>
                        <Plus className="w-4 h-4" />
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

        </div>

        {/* Right Column: Live Order Ticket & Totals (4 cols) */}
        <div className="lg:col-span-4 bg-white border border-stone-200 rounded-3xl p-4 lg:p-5 shadow-sm flex flex-col justify-between h-[600px] lg:h-full lg:sticky lg:top-4 overflow-hidden">
          
          <div className="flex-1 flex flex-col min-h-0">
            {/* Ticket Header */}
            <div className="flex items-center justify-between pb-3 border-b border-stone-200">
              <div>
                <h3 className="text-base font-bold text-stone-900">Comanda en Vivo</h3>
                <p className="text-xs text-stone-400">
                  {selectedOrderItems.length} ítems en esta cuenta
                </p>
              </div>

              <div className="flex items-center gap-1">
                {currentOrderItems.length > 0 && (
                  confirmClearOrder ? (
                    <div className="flex items-center gap-1 bg-red-50 border border-red-200 px-2 py-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentOrderItems([]);
                          setConfirmClearOrder(false);
                        }}
                        className="text-[11px] font-black text-red-600 hover:underline px-1 cursor-pointer"
                      >
                        ¿Vaciar? Sí
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearOrder(false)}
                        className="text-[11px] font-bold text-stone-500 hover:text-stone-800 px-1 cursor-pointer"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearOrder(true)}
                      className="p-1.5 rounded-xl text-stone-400 hover:text-red-600 hover:bg-red-50 text-xs flex items-center gap-1 font-medium transition-colors cursor-pointer"
                      title="Vaciar comanda"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Limpiar</span>
                    </button>
                  )
                )}
              </div>
            </div>

            {/* Order Items List */}
            <div className="flex-1 min-h-0 divide-y divide-stone-100 overflow-y-auto pr-1 mt-1.5">
              {selectedOrderItems.length === 0 ? (
                <div className="py-10 text-center text-stone-400 space-y-2">
                  <p className="text-sm font-semibold">No hay platillos en esta cuenta</p>
                  <p className="text-xs">Toca cualquier platillo del menú para agregarlo.</p>
                </div>
              ) : (
                selectedOrderItems.map((item) => {
                  const isExpanded = expandedOrderItemId === item.id;
                  const itemDetails = [
                    item.notes ? `Nota: ${item.notes}` : '',
                    item.selectedModifiers?.map(modifier => modifier.choiceName).join(', ') || ''
                  ].filter(Boolean).join(' · ');
                  const menuItem = menuItems.find(menu => menu.name === item.name);
                  const modifierRecommendations = menuItem ? getConfiguredOrRecommendedModifiers(menuItem) : [];

                  return (
                    <div key={item.id} className="py-1.5 group">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1">
                            <span className="font-bold text-xs text-stone-900 truncate">{item.name}</span>
                            <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md bg-stone-100 text-stone-600 shrink-0">
                              {item.dinerName || 'Mesa'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setExpandedOrderItemId(isExpanded ? null : item.id)}
                              aria-label={`${isExpanded ? 'Ocultar' : 'Mostrar'} opciones de ${item.name}`}
                              aria-expanded={isExpanded}
                              aria-controls={`order-item-options-${item.id}`}
                              className="w-5 h-5 rounded-md text-stone-400 hover:text-stone-800 hover:bg-stone-100 flex items-center justify-center shrink-0"
                            >
                              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                            </button>
                          </div>
                          <div className="flex items-center gap-1 min-w-0 text-[10px] leading-tight">
                            <span className="text-stone-400 shrink-0">₡{item.price.toLocaleString()} c/u</span>
                            {itemDetails && !isExpanded && (
                              <span className="text-stone-500 truncate" title={itemDetails}>· {itemDetails}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <div className="flex items-center gap-0.5 bg-stone-100 rounded-lg p-0.5 border border-stone-200/80">
                            <button
                              type="button"
                              onClick={() => handleUpdateQuantity(item.id, -1)}
                              aria-label={`Restar una unidad de ${item.name}`}
                              className="w-6 h-6 rounded-md bg-white text-stone-700 hover:bg-stone-200 flex items-center justify-center transition-colors"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-4 text-center text-[11px] font-bold text-stone-900">{item.quantity}</span>
                            <button
                              type="button"
                              onClick={() => handleUpdateQuantity(item.id, 1)}
                              aria-label={`Agregar una unidad de ${item.name}`}
                              className="w-6 h-6 rounded-md bg-white text-stone-700 hover:bg-stone-200 flex items-center justify-center transition-colors"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                          <span className="min-w-[3.75rem] text-right text-xs font-black text-stone-900">
                            ₡{(item.price * item.quantity).toLocaleString()}
                          </span>
                        </div>
                      </div>
                      {isExpanded && (
                        <div id={`order-item-options-${item.id}`} className="mt-1.5 rounded-lg bg-stone-50 border border-stone-100 p-1.5">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <button
                              type="button"
                              onClick={() => handleOpenNotes(item)}
                              className="text-[10px] text-stone-600 hover:text-stone-900 underline"
                            >
                              {item.notes ? 'Editar nota' : '+ Nota'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTransferringItem(item);
                                setTransferQty(1);
                              }}
                              className="text-[10px] text-stone-600 hover:text-stone-900 underline flex items-center gap-0.5"
                            >
                              <ArrowRightLeft className="w-2.5 h-2.5" />
                              <span>Mover a otra cuenta</span>
                            </button>
                          </div>
                          {isExpanded && itemDetails && (
                            <p className="mt-1 text-[10px] leading-snug text-stone-600 whitespace-pre-wrap break-words">
                              {itemDetails}
                            </p>
                          )}
                          {modifierRecommendations.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {modifierRecommendations.map(recommendation => {
                                const mod = recommendation.label;
                                const isApplied = (item.notes || '').includes(mod);
                                return (
                                  <button
                                    key={mod}
                                    type="button"
                                    onClick={() => handleToggleQuickModifier(item.id, mod)}
                                    className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md border transition-all cursor-pointer ${
                                      isApplied
                                        ? 'bg-amber-100 border-amber-300 text-amber-900 shadow-2xs'
                                        : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900'
                                    }`}
                                    title={`${recommendation.reason}. Tocar para ${isApplied ? 'remover' : 'agregar'} "${mod}"`}
                                  >
                                    {mod}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Ticket Financial Totals & Primary Actions (Pinned to Bottom) */}
          <div className="pt-2 mt-2 border-t border-stone-200 shrink-0 space-y-2">
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-stone-500">
              {/* Regime Indicator Badge */}
              <div className="col-span-2 flex items-center justify-between pb-1 mb-0.5 border-b border-stone-100">
                <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">Régimen Fiscal</span>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  isSimplified 
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
                    : 'bg-stone-100 text-stone-700 border border-stone-200'
                }`}>
                  {isSimplified ? 'Simplificado (Sin IVA)' : 'Tradicional (IVA 13%)'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-1">
                <span>Subtotal Neto</span>
                <span className="font-semibold text-stone-800 shrink-0">₡{subtotal.toLocaleString()}</span>
              </div>
              {!isSimplified ? (
                <div className="flex items-center justify-between gap-1">
                  <span>IVA 13% (Hacienda CR)</span>
                  <span className="font-semibold text-stone-800 shrink-0">₡{Math.round(iva13).toLocaleString()}</span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-1 text-emerald-800">
                  <span className="text-[11px]">IVA 0% (Régimen Simplificado CR)</span>
                  <span className="font-semibold text-xs shrink-0">₡0</span>
                </div>
              )}
              <div className="col-span-2 flex items-center justify-between gap-1">
                <span className="flex items-center gap-1">
                  <span>Servicio 10% de Mesa</span>
                  <span className="text-[10px] font-semibold text-stone-400">(Ley 4946)</span>
                </span>
                <span className="font-semibold text-stone-800">₡{Math.round(servicio10).toLocaleString()}</span>
              </div>

              <div className="col-span-2 flex items-baseline justify-between pt-1.5 border-t border-stone-200">
                <span className="text-sm font-black text-stone-900">Total de esta Cuenta</span>
                <span className="text-xl font-black text-stone-900">
                  ₡{Math.round(totalWithTaxes).toLocaleString()}
                </span>
              </div>
            </div>

            {/* Action Buttons (2x2 Grid) */}
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              {/* Row 1 */}
              <button
                onClick={handleSaveAndNotifyKitchen}
                disabled={currentOrderItems.length === 0 || isSendingOrder}
                className="w-full py-1.5 bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-40 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs"
              >
                <Send className="w-3.5 h-3.5 text-[#a9b994]" />
                <span>{isSendingOrder ? 'Enviando…' : 'Enviar Comanda'}</span>
              </button>

              <button
                onClick={() => handleOpenPayment('ALL')}
                disabled={currentOrderItems.length === 0}
                className="w-full py-1.5 bg-slate-700 text-white hover:bg-slate-600 disabled:opacity-40 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs"
              >
                <Wallet className="w-3.5 h-3.5 text-slate-300" />
                <span>Cobrar Mesa</span>
              </button>

              {/* Row 2 */}
              <button
                onClick={() => handleOpenPayment(selectedSubAccount, currentDiner.name)}
                disabled={selectedOrderItems.length === 0}
                className="w-full py-1.5 bg-[#588157] text-white hover:bg-[#476c46] disabled:opacity-40 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs"
              >
                <Wallet className="w-3.5 h-3.5 text-[#a9b994]" />
                <span>Cobrar Cuenta</span>
              </button>

              {onDirectInvoice ? (
                <button
                  onClick={() => onDirectInvoice(table)}
                  disabled={currentOrderItems.length === 0}
                  className="w-full py-1.5 bg-stone-100 text-stone-700 hover:bg-stone-200 border border-stone-200 disabled:opacity-40 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs"
                >
                  <ReceiptText className="w-3.5 h-3.5 text-stone-500" />
                  <span className="truncate px-1">{isSimplified ? 'Tiquete Simple' : 'Factura Electrónica'}</span>
                </button>
              ) : (
                <div />
              )}
            </div>
            <button
              type="button"
              onClick={handleManualReprint}
              disabled={currentOrderItems.length === 0 || isReprintingOrder || isSendingOrder}
              title="Imprime de nuevo la comanda completa; puede duplicar platos en cocina o bar."
              className="w-full py-1.5 bg-white text-stone-700 hover:bg-stone-100 disabled:opacity-40 border border-stone-300 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5 text-stone-500" />
              <span>{isReprintingOrder ? 'Reimprimiendo…' : 'Reimprimir comanda completa'}</span>
            </button>
          </div>

        </div>

      </div>

      {/* Note Modal */}
      {selectedItemForNotes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/60 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-sm rounded-3xl p-5 shadow-2xl border border-stone-200 space-y-4">
            <h3 className="text-sm font-bold text-stone-900">Agregar Nota para Cocina / Bar</h3>

            {/* Quick chips inside note modal */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-bold text-stone-400 uppercase tracking-wider">Modificadores de un solo toque:</span>
              <div className="flex flex-wrap gap-1.5">
                {noteModifierSuggestions.map((recommendation) => {
                  const chip = recommendation.label;
                  return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      setItemNoteText(prev => {
                        if (prev.includes(chip)) {
                          return prev.split(',').map(s => s.trim()).filter(s => s && s !== chip).join(', ');
                        }
                        return prev ? `${prev}, ${chip}` : chip;
                      });
                    }}
                    className={`px-2 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      itemNoteText.includes(chip)
                        ? 'bg-amber-100 border-amber-300 text-amber-900'
                        : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                    }`}
                  >
                    {chip}
                  </button>
                  );
                })}
              </div>
            </div>

            <textarea
              placeholder="Ej. Término 3/4, sin cebolla, aderezo aparte..."
              value={itemNoteText}
              onChange={(e) => setItemNoteText(e.target.value)}
              className="w-full p-3 bg-stone-50 border border-stone-200 rounded-xl text-xs text-stone-900 focus:outline-none"
              rows={3}
              autoFocus
            />
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setSelectedItemForNotes(null)}
                className="px-3 py-1.5 rounded-xl border border-stone-200 text-stone-600 text-xs"
              >
                Cancelar
              </button>
              <button
                onClick={handleSaveNote}
                className="px-4 py-1.5 rounded-xl bg-stone-900 text-white text-xs font-bold hover:bg-stone-800"
              >
                Guardar Nota
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Item Modal */}
      {transferringItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/60 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-sm rounded-3xl p-5 shadow-2xl border border-stone-200 space-y-4">
            <h3 className="text-sm font-bold text-stone-900">Mover ítem a otra cuenta</h3>
            <p className="text-xs text-stone-500">{transferringItem.name}</p>

            {transferringItem.quantity > 1 && (
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Cantidad a trasladar (de {transferringItem.quantity})
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTransferQty(Math.max(1, transferQty - 1))}
                    className="w-8 h-8 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold flex items-center justify-center cursor-pointer"
                  >
                    -
                  </button>
                  <span className="w-8 text-center text-sm font-black text-stone-900">{transferQty}</span>
                  <button
                    type="button"
                    onClick={() => setTransferQty(Math.min(transferringItem.quantity, transferQty + 1))}
                    className="w-8 h-8 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold flex items-center justify-center cursor-pointer"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={() => setTransferQty(transferringItem.quantity)}
                    className="ml-auto text-[11px] font-bold text-[#588157] hover:underline"
                  >
                    Todos ({transferringItem.quantity})
                  </button>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Cuenta destino</label>
              <select
                value={targetDinerId}
                onChange={(e) => setTargetDinerId(Number(e.target.value))}
                className="w-full p-2.5 bg-stone-50 border border-stone-200 rounded-xl text-xs text-stone-900 focus:outline-none"
              >
                {subAccounts.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.id === transferringItem.subAccountId}>
                    {s.name} {s.id === transferringItem.subAccountId ? '(Cuenta actual)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setTransferringItem(null)}
                className="px-3 py-1.5 rounded-xl border border-stone-200 text-stone-600 text-xs"
              >
                Cancelar
              </button>
              <button
                onClick={handleExecuteTransfer}
                className="px-4 py-1.5 rounded-xl bg-stone-900 text-white text-xs font-bold hover:bg-stone-800"
              >
                Confirmar Traslado
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Payment Modal */}
      <QuickPaymentModal
        isOpen={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        table={{
          ...table,
          activeOrder: {
            ...(table?.activeOrder || {}),
            orderNumber: table?.activeOrder?.orderNumber || 'ORD-NEW',
            server: assignedServerName,
            openedAt: table?.activeOrder?.openedAt || 'Ahora',
            subAccounts,
            items: currentOrderItems
          }
        }}
        tenant={tenant}
        subAccountId={paymentTargetDiner.id}
        dinerName={paymentTargetDiner.name}
        onPaymentComplete={handlePaymentComplete}
        staffList={staffList}
        onNotify={onNotify}
      />

      {/* Modifier Selection Modal */}
      {selectedProductForMods && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-stone-950/70 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl flex flex-col overflow-hidden relative">
            <div className="p-4 border-b border-stone-200 bg-stone-50 flex items-center justify-between">
              <div>
                <h3 className="font-black text-stone-900 text-lg">Opciones: {selectedProductForMods.name}</h3>
                <p className="text-xs text-stone-500">Selecciona los modificadores</p>
              </div>
              <button onClick={() => setSelectedProductForMods(null)} className="p-2 text-stone-500 hover:bg-stone-200 rounded-full">
                <X className="w-4 h-4" />
              </button>
            </div>
            
            <div className="p-4 overflow-y-auto max-h-[60vh] space-y-4">
              {(selectedProductForMods.modifiers || []).map(mod => {
                const selectedChoices = currentModSelections.filter(s => s.modifierName === mod.name);
                
                return (
                  <div key={mod.id} className="border border-stone-200 rounded-xl p-3">
                    <div className="flex justify-between items-center mb-2">
                      <span className="font-bold text-stone-800 text-sm">{mod.name}</span>
                      {mod.isRequired && <span className="text-[10px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded uppercase">Obligatorio</span>}
                    </div>
                    
                    <div className="space-y-2">
                      {mod.choices.map((choice, idx) => {
                        const isSelected = selectedChoices.some(s => s.choiceName === choice.name);
                        return (
                          <div 
                            key={idx} 
                            onClick={() => {
                              let newSelections = [...currentModSelections];
                              if (isSelected) {
                                newSelections = newSelections.filter(s => !(s.modifierName === mod.name && s.choiceName === choice.name));
                              } else {
                                if (!mod.multiple) {
                                  newSelections = newSelections.filter(s => s.modifierName !== mod.name);
                                }
                                newSelections.push({
                                  modifierName: mod.name,
                                  choiceName: choice.name,
                                  extraPrice: choice.extraPrice || 0
                                });
                              }
                              setCurrentModSelections(newSelections);
                            }}
                            className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${isSelected ? 'border-[#588157] bg-[#588157]/10' : 'border-stone-200 hover:border-stone-300 hover:bg-stone-50'}`}
                          >
                            <div className="flex items-center gap-3">
                              <div className={`flex items-center justify-center transition-colors ${mod.multiple ? 'w-5 h-5 rounded' : 'w-5 h-5 rounded-full'} border ${isSelected ? 'border-[#588157] bg-[#588157]' : 'border-stone-300 bg-white'}`}>
                                {isSelected && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
                              </div>
                              <span className={`text-sm font-bold ${isSelected ? 'text-[#588157]' : 'text-stone-700'}`}>{choice.name}</span>
                            </div>
                            {choice.extraPrice ? (
                              <span className="text-xs font-bold text-stone-500">+₡{choice.extraPrice.toLocaleString()}</span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-4 border-t border-stone-200 bg-stone-50">
              <button
                onClick={() => {
                  // Verify required modifiers
                  const missingRequired = (selectedProductForMods.modifiers || []).find(
                    m => m.isRequired && !currentModSelections.some(s => s.modifierName === m.name)
                  );
                  if (missingRequired) {
                    alert(`Debes seleccionar al menos una opción en: ${missingRequired.name}`);
                    return;
                  }
                  _executeAddItem(selectedProductForMods, currentModSelections);
                }}
                className="w-full py-3 bg-[#588157] hover:bg-[#3a5a3a] text-white rounded-xl text-sm font-bold shadow flex items-center justify-center gap-2"
              >
                <Check className="w-5 h-5" />
                Añadir a la comanda
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
