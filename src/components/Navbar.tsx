import React, { useState } from 'react';
import { BrandLogo } from './BrandLogos';
import { 
  LayoutGrid, 
  ChefHat, 
  Receipt,
  UtensilsCrossed, 
  Settings as SettingsIcon, 
  Sparkles, 
  Wifi, 
  WifiOff, 
  LogOut, 
  Volume2, 
  VolumeX, 
  Users,
  Building2,
  TrendingUp,
  BrainCircuit,
  ShoppingBag,
  BriefcaseBusiness,
  History,
  Calculator,
  Menu,
  X,
  Pin,
} from 'lucide-react';
import { TenantInfo, UserProfile } from '../types';

export type ActiveTab = 'pos' | 'kds' | 'billing' | 'landing' | 'menu' | 'reports';

interface NavbarProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  tenant: TenantInfo;
  user: UserProfile | null;
  onLogout: () => void;
  isOnline: boolean;
  pendingCount: number;
  isMuted: boolean;
  onToggleMute: () => void;
  onOpenCopilot: () => void;
  onOpenNyzaHub?: () => void;
  onOpenSettings: () => void;
  onOpenOfflineModal: () => void;
  onOpenStaffModal?: () => void;
  onOpenQuickSwitch?: () => void;
  onOpenCashShift?: (initialTab?: 'status' | 'close') => void;
  onQuickTakeaway?: () => void;
  onOpenExecutiveOrder?: () => void;
  onOpenEmployeeCreditLedger?: () => void;
  isShiftOpen?: boolean;
  activeRegisterName?: string;
}

interface NavItemProps {
  id?: string;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  sublabel?: string;
  badge?: React.ReactNode;
  isActive?: boolean;
  variant?: 'default' | 'accent' | 'warning' | 'danger' | 'success';
  className?: string;
}

const NavVerticalItem: React.FC<NavItemProps> = ({
  id,
  onClick,
  icon,
  label,
  sublabel,
  badge,
  isActive = false,
  variant = 'default',
  className = ''
}) => {
  let styleClasses = 'text-[#fcfeff]/70 hover:text-white hover:bg-white/[0.045]';

  if (isActive) {
    styleClasses = 'bg-white/[0.075] text-white font-semibold';
  } else if (variant === 'warning') {
    styleClasses = 'text-[#fcfeff]/70 hover:text-white hover:bg-white/[0.045]';
  } else if (variant === 'danger') {
    styleClasses = 'text-rose-400 hover:text-white hover:bg-rose-600/90 hover:border-rose-500';
  } else if (variant === 'success') {
    styleClasses = 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25 hover:text-emerald-300';
  } else if (variant === 'accent') {
    styleClasses = 'bg-[#a9b994]/20 text-[#a9b994] border border-[#a9b994]/40 hover:bg-[#a9b994]/30 hover:text-white';
  }

  return (
    <div className="relative w-full my-0.5 px-2">
      <button
        id={id}
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-current={isActive ? 'page' : undefined}
        title={label}
        className={`pos-sidebar-nav-button relative flex h-11 w-full items-center overflow-hidden text-left transition-colors duration-200 cursor-pointer ${styleClasses} ${className}`}
      >
        {isActive && <span aria-hidden="true" className="pos-sidebar-active-indicator" />}
        <span className="pos-sidebar-icon relative flex h-6 w-6 shrink-0 items-center justify-center">
          {icon}
          {badge}
        </span>
        <span className="sidebar-copy flex min-w-0 flex-col items-start">
          <span className="text-sm font-semibold leading-5">{label}</span>
          {sublabel && (
            <span className="mt-0.5 block w-full truncate text-left text-[10px] leading-4 text-stone-400">
              {sublabel}
            </span>
          )}
        </span>
      </button>
    </div>
  );
};

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  setActiveTab,
  tenant,
  user,
  onLogout,
  isOnline,
  pendingCount,
  isMuted,
  onToggleMute,
  onOpenCopilot,
  onOpenNyzaHub,
  onOpenSettings,
  onOpenOfflineModal,
  onOpenStaffModal,
  onOpenQuickSwitch,
  onOpenCashShift,
  onQuickTakeaway,
  onOpenExecutiveOrder,
  onOpenEmployeeCreditLedger,
  isShiftOpen,
  activeRegisterName
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isSidebarPinned, setIsSidebarPinned] = useState(() => {
    try {
      return window.localStorage.getItem('saborai_pos_sidebar_pinned') === 'true';
    } catch {
      return false;
    }
  });

  const toggleSidebarPin = () => {
    const nextPinned = !isSidebarPinned;
    setIsSidebarPinned(nextPinned);
    try {
      if (nextPinned) window.localStorage.setItem('saborai_pos_sidebar_pinned', 'true');
      else window.localStorage.removeItem('saborai_pos_sidebar_pinned');
    } catch {
      // La preferencia sigue funcionando en esta sesión si el storage está bloqueado.
    }
  };

  const handleMobileNavClick = (tab: ActiveTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  return (
    <>
      {/* ======================================================== */}
      {/* 1. MÓVIL: BARRA INFERIOR COMPACTA + MENÚ DESPLEGABLE     */}
      {/* ======================================================== */}
      <div className="sm:hidden fixed bottom-0 left-0 right-0 z-50">
        
        {/* Backdrop desenfocado cuando el menú desplegable está abierto */}
        {mobileMenuOpen && (
          <div 
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 bg-stone-950/80 backdrop-blur-md z-40 animate-in fade-in duration-200"
          />
        )}

        {/* Panel Desplegable Flotante hacia arriba (Bottom Sheet) */}
        {mobileMenuOpen && (
          <div id="mobile-navigation-sheet" className="relative z-50 mx-3 mb-2 bg-black border border-zinc-800 rounded-3xl p-5 shadow-2xl backdrop-blur-2xl animate-in slide-in-from-bottom-5 duration-300 max-h-[75vh] overflow-y-auto motion-reduce:animate-none">
            
            {/* Header del Menú Desplegable */}
            <div className="flex items-center justify-between pb-3.5 mb-3.5 border-b border-stone-800">
              <div className="flex items-center gap-2.5">
                <BrandLogo variant="isotype" size="sm" className="brightness-0 invert" />
                <div>
                  <h3 className="font-black text-sm text-white">SaborAI POS</h3>
                  <p className="text-[11px] text-[#a9b994] font-medium truncate max-w-[170px]">{tenant.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="w-11 h-11 shrink-0 rounded-full bg-zinc-900 text-stone-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a9b994] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Módulos Operativos Adicionales */}
            <div className="space-y-1 mb-4">
              <span className="text-[10px] font-black uppercase tracking-widest text-stone-500 px-2 block mb-1">
                Operaciones
              </span>

              {/* Para Llevar */}
              {onQuickTakeaway && (
                <button
                  type="button"
                  onClick={() => {
                    onQuickTakeaway();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full p-3 rounded-2xl bg-stone-950/60 border border-stone-800 text-stone-300 hover:bg-stone-800/80 hover:text-white flex items-center gap-3 text-left transition-[color,background-color,transform] duration-200 ease-out"
                >
                  <ShoppingBag className="w-5 h-5 shrink-0" />
                  <div className="flex-1">
                    <div className="font-bold text-xs">Venta Rápida / Para Llevar</div>
                    <div className="text-[10px] text-stone-400">Comanda directa sin mesa</div>
                  </div>
                </button>
              )}

              {onOpenExecutiveOrder && ['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && (
                <button
                  type="button"
                  onClick={() => { onOpenExecutiveOrder(); setMobileMenuOpen(false); }}
                  className="w-full p-3 rounded-2xl bg-[#a9b994]/15 border border-[#a9b994]/40 text-[#d9e5cf] hover:bg-[#a9b994]/25 flex items-center gap-3 text-left transition-all"
                >
                  <BriefcaseBusiness className="w-5 h-5 shrink-0" />
                  <div className="flex-1">
                    <div className="font-bold text-xs">Comanda Ejecutiva</div>
                    <div className="text-[10px] text-stone-400">Crédito interno a trabajador</div>
                  </div>
                </button>
              )}

              {onOpenEmployeeCreditLedger && ['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && (
                <button
                  type="button"
                  onClick={() => { onOpenEmployeeCreditLedger(); setMobileMenuOpen(false); }}
                  className="w-full p-3 rounded-2xl bg-stone-950/60 border border-stone-800 text-stone-200 hover:border-emerald-500/40 hover:bg-stone-900 flex items-center gap-3 text-left transition-all"
                >
                  <History className="w-5 h-5 shrink-0 text-emerald-400" />
                  <div className="flex-1">
                    <div className="font-bold text-xs">Registro de consumo</div>
                    <div className="text-[10px] text-stone-400">Saldos por colaborador</div>
                  </div>
                </button>
              )}

              {/* Menú y Catálogo */}
              {user?.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => handleMobileNavClick('menu')}
                  aria-current={activeTab === 'menu' ? 'page' : undefined}
                  className={`relative w-full p-3 rounded-xl flex items-center gap-3 text-left transition-[color,background-color,transform] duration-200 ease-out ${
                    activeTab === 'menu'
                      ? 'bg-stone-800/90 text-white font-semibold'
                      : 'bg-stone-950/50 text-stone-300 hover:bg-stone-800/80 border border-stone-800'
                  }`}
                >
                  {activeTab === 'menu' && <span aria-hidden="true" className="absolute left-0 top-3 bottom-3 w-0.5 bg-[#a9b994]" />}
                  <UtensilsCrossed className="w-5 h-5 shrink-0" />
                  <div className="flex-1">
                    <div className="font-bold text-xs">Platillos & Catálogo de Menú</div>
                    <div className={`text-[10px] ${activeTab === 'menu' ? 'text-stone-300' : 'text-stone-400'}`}>
                      Precios, recetas y disponibilidad
                    </div>
                  </div>
                </button>
              )}

              {/* Reportes y Estadísticas */}
              {['ADMIN', 'CAJERO'].includes(user?.role || '') && (
                <button
                  type="button"
                  onClick={() => handleMobileNavClick('reports')}
                  aria-current={activeTab === 'reports' ? 'page' : undefined}
                  className={`relative w-full p-3 rounded-xl flex items-center gap-3 text-left transition-[color,background-color,transform] duration-200 ease-out ${
                    activeTab === 'reports'
                      ? 'bg-stone-800/90 text-white font-semibold'
                      : 'bg-stone-950/50 text-stone-300 hover:bg-stone-800/80 border border-stone-800'
                  }`}
                >
                  {activeTab === 'reports' && <span aria-hidden="true" className="absolute left-0 top-3 bottom-3 w-0.5 bg-[#a9b994]" />}
                  <TrendingUp className="w-5 h-5 shrink-0" />
                  <div className="flex-1">
                    <div className="font-bold text-xs">Métricas & Reportes</div>
                    <div className={`text-[10px] ${activeTab === 'reports' ? 'text-stone-300' : 'text-stone-400'}`}>
                      Ventas, cierres de caja y rendimiento
                    </div>
                  </div>
                </button>
              )}
            </div>

            {/* Turno de Caja y Usuario */}
            <div className="space-y-1 mb-4 pt-2 border-t border-stone-800/80">
              <span className="text-[10px] font-black uppercase tracking-widest text-stone-500 px-2 block mb-1">
                Caja y Personal
              </span>

              {/* Turno de Caja */}
              {['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && onOpenCashShift && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenCashShift('status');
                    setMobileMenuOpen(false);
                  }}
                  className="relative w-full p-3 rounded-2xl bg-stone-950/60 border border-stone-800 hover:border-emerald-500/40 text-stone-200 flex items-center justify-between transition-all"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-stone-900 flex items-center justify-center text-emerald-400">
                      <Calculator className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="font-bold text-xs flex items-center gap-1.5">
                        <span>{isShiftOpen ? "Turno Abierto" : "Turno Cerrado"}</span>
                      </div>
                      <div className="text-[10px] text-stone-400">{activeRegisterName || 'Caja Principal'}</div>
                    </div>
                  </div>
                  <span
                    aria-label={isShiftOpen ? 'Turno activo' : 'Turno cerrado'}
                    title={isShiftOpen ? 'Turno activo' : 'Turno cerrado'}
                    className={`absolute top-2.5 right-2.5 w-2 h-2 rounded-full ${isShiftOpen ? 'bg-emerald-400 animate-pulse' : 'bg-stone-500'}`}
                  />
                  <span className="text-[10px] font-bold text-emerald-400 uppercase">Gestionar</span>
                </button>
              )}

              {/* Usuario / Cambio Rápido */}
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenQuickSwitch) onOpenQuickSwitch();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full p-2.5 rounded-2xl bg-stone-950/60 border border-stone-800 flex items-center justify-between text-left transition-all"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-stone-800 text-[#a9b994] font-black text-xs flex items-center justify-center border border-stone-700">
                      {user.name.substring(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="font-bold text-xs text-white">{user.name}</div>
                      <div className="text-[10px] text-stone-400">
                        {user.role === 'ADMIN' ? 'Administrador' : user.role === 'CAJERO' ? 'Cajero' : 'Salonero'} • PIN
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold text-stone-400">Cambiar</span>
                </button>
              )}

              {/* Equipo y Permisos */}
              {user?.role === 'ADMIN' && onOpenStaffModal && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenStaffModal();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full p-2.5 rounded-2xl hover:bg-stone-800/60 text-stone-300 flex items-center gap-2.5 text-xs font-bold transition-all"
                >
                  <Users className="w-4 h-4 text-stone-400" />
                  <span>Equipo de Trabajo & Permisos</span>
                </button>
              )}
            </div>

            {/* Accesos de Sistema, Ajustes y Copilot */}
            <div className="pt-2 border-t border-stone-800/80 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onOpenCopilot();
                    setMobileMenuOpen(false);
                  }}
                  className="p-2.5 rounded-2xl bg-[#a9b994]/15 border border-[#a9b994]/30 text-[#a9b994] font-bold text-xs flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Nyza IA</span>
                </button>

                {user?.role === 'ADMIN' && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenSettings();
                      setMobileMenuOpen(false);
                    }}
                    className="p-2.5 rounded-2xl bg-stone-950 border border-stone-800 text-stone-300 font-bold text-xs flex items-center justify-center gap-2 hover:bg-stone-800"
                  >
                    <SettingsIcon className="w-4 h-4" />
                    <span>Ajustes</span>
                  </button>
                )}
              </div>

              {/* Botón de Salir */}
              <button
                type="button"
                onClick={onLogout}
                className="w-full py-2.5 text-rose-400 hover:text-white hover:bg-rose-600/20 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Cerrar Sesión</span>
              </button>
            </div>

          </div>
        )}

        {/* Barra Inferior Fija Limpia (4 Botones con espacio ergonómico) */}
        <nav 
          aria-label="Barra de navegación móvil"
          className="min-h-16 h-[calc(4rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] bg-black border-t border-zinc-800/90 px-2 sm:px-4 flex items-center justify-between shadow-[0_-8px_30px_rgba(0,0,0,0.6)]"
        >
          {/* 1. Mesas */}
          <button
            type="button"
            onClick={() => handleMobileNavClick('pos')}
            aria-current={activeTab === 'pos' ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 transition-colors duration-200 cursor-pointer ${
              activeTab === 'pos' ? 'text-white' : 'text-stone-400 hover:text-stone-200'
            }`}
          >
            {activeTab === 'pos' && <span aria-hidden="true" className="absolute left-1 top-1/2 -translate-y-1/2 h-5 w-0.5 bg-[#a9b994]" />}
            <div className="p-1 transition-transform duration-200">
              <LayoutGrid className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-bold tracking-tight mt-0.5">Mesas</span>
          </button>

          {/* 2. KDS Cocina */}
          <button
            type="button"
            onClick={() => handleMobileNavClick('kds')}
            aria-current={activeTab === 'kds' ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 transition-colors duration-200 cursor-pointer ${
              activeTab === 'kds' ? 'text-white' : 'text-stone-400 hover:text-stone-200'
            }`}
          >
            {activeTab === 'kds' && <span aria-hidden="true" className="absolute left-1 top-1/2 -translate-y-1/2 h-5 w-0.5 bg-[#a9b994]" />}
            <div className="p-1 transition-transform duration-200">
              <ChefHat className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-bold tracking-tight mt-0.5">Cocina</span>
            {tenant.plan === 'express' && (
              <span className="absolute top-1 right-2 text-[8px] font-bold bg-stone-800 text-stone-300 px-1 rounded-sm border border-stone-700">
                PRO
              </span>
            )}
          </button>

          {/* 3. Caja & Facturación */}
          <button
            type="button"
            onClick={() => handleMobileNavClick('billing')}
            aria-current={activeTab === 'billing' ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 transition-colors duration-200 cursor-pointer ${
              activeTab === 'billing' ? 'text-white' : 'text-stone-400 hover:text-stone-200'
            }`}
          >
            {activeTab === 'billing' && <span aria-hidden="true" className="absolute left-1 top-1/2 -translate-y-1/2 h-5 w-0.5 bg-[#a9b994]" />}
            <div className="p-1 transition-transform duration-200">
              <Receipt className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-bold tracking-tight mt-0.5">Caja</span>
          </button>

          {/* 4. Menú Desplegable (Más módulos) */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-navigation-sheet"
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 transition-colors duration-200 cursor-pointer ${
              mobileMenuOpen ? 'text-white' : 'text-stone-400 hover:text-stone-200'
            }`}
          >
            {mobileMenuOpen && <span aria-hidden="true" className="absolute left-1 top-1/2 -translate-y-1/2 h-5 w-0.5 bg-[#a9b994]" />}
            <div className="p-1 transition-transform duration-200">
              {mobileMenuOpen ? <X className="w-5 h-5 text-white" /> : <Menu className="w-5 h-5" />}
            </div>
            <span className="text-[10px] font-bold tracking-tight mt-0.5">
              {mobileMenuOpen ? 'Cerrar' : 'Más'}
            </span>
          </button>
        </nav>
      </div>

      {/* ======================================================== */}
      {/* 2. ESCRITORIO / TABLET: SIDEBAR VERTICAL ORIGINAL        */}
      {/* ======================================================== */}
      <aside
        className={`pos-sidebar hidden sm:flex group/sidebar fixed left-0 top-0 bottom-0 h-screen text-white flex-col justify-between items-start py-3 border-r border-white/[0.07] z-50 overflow-y-auto overflow-x-hidden ${isSidebarPinned ? 'is-pinned' : ''}`}
        aria-label="Navegación vertical SaborAI POS"
      >
        {/* Top Group: Brand Logo & Operational Modules */}
        <div className="w-full h-auto flex flex-col items-start gap-0">
          {/* Brand Isotype / Logo */}
          <div className="pos-sidebar-header flex relative items-center w-full gap-1 px-2 mb-2">
            <button
              type="button"
              onClick={() => setActiveTab('pos')}
              aria-label="Ir a Mesas y Salones"
              className="pos-sidebar-brand flex h-11 flex-1 items-center rounded-md border text-white transition-colors duration-200 cursor-pointer"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                <BrandLogo variant="isotype" size="sm" className="brightness-0 invert" />
              </span>
              <span className="sidebar-copy flex min-w-0 flex-col items-start">
                <span className="text-sm font-extrabold text-white">SaborAI POS</span>
                <span className="mt-0.5 w-full truncate text-left text-[10px] text-stone-400">
                  {tenant.name}
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={toggleSidebarPin}
              aria-label={isSidebarPinned ? 'Desanclar menú lateral' : 'Anclar menú lateral'}
              aria-pressed={isSidebarPinned}
              className="pos-sidebar-pin flex h-7 items-center justify-center rounded-md text-stone-400 hover:bg-white/[0.06] hover:text-[#a9b994]"
            >
              <Pin className={`h-4 w-4 transition-transform duration-200 ${isSidebarPinned ? 'rotate-45 text-[#a9b994]' : ''}`} />
            </button>
          </div>
          <div className="pos-sidebar-separator w-full" aria-hidden="true" />

          {/* Operational Modules Navigation */}
          <div id="desktop-primary-navigation" className="w-full flex flex-col justify-start items-start gap-0.5">
            <div className="pos-sidebar-section-label mt-2 mb-1">Operación</div>
            {/* Mesas y Salones */}
            <NavVerticalItem
              id="nav-tab-pos"
              onClick={() => setActiveTab('pos')}
              icon={<LayoutGrid className="w-5 h-5 transition-transform group-hover:scale-105" />}
              label="Mesas y Salones"
              sublabel="Mapa y distribución interactiva"
              isActive={activeTab === 'pos'}
            />

            {/* Venta Rápida / Para Llevar (Mostrador) */}
            {onQuickTakeaway && (
              <NavVerticalItem
                  id="nav-tab-takeaway"
                onClick={onQuickTakeaway}
                icon={<ShoppingBag className="w-5 h-5 text-stone-400" />}
                label="Para Llevar"
                sublabel="Venta rápida directa de mostrador"
                variant="warning"
              />
            )}

            {onOpenExecutiveOrder && ['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && (
              <NavVerticalItem
                  id="nav-executive-order"
                onClick={onOpenExecutiveOrder}
                icon={<BriefcaseBusiness className="w-5 h-5 text-[#a9b994]" />}
                label="Comanda Ejecutiva"
                sublabel="Crédito interno a colaborador"
                variant="accent"
              />
            )}

            {onOpenEmployeeCreditLedger && ['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && (
              <NavVerticalItem
                  id="nav-employee-credit-ledger"
                onClick={onOpenEmployeeCreditLedger}
                icon={<History className="w-5 h-5 text-emerald-400" />}
                label="Registro de consumo"
                sublabel="Saldos de colaboradores"
              />
            )}

            {/* Cocina & Bar KDS */}
            <NavVerticalItem
              id="nav-tab-kds"
              onClick={() => setActiveTab('kds')}
              icon={<ChefHat className="w-5 h-5 transition-transform group-hover:scale-105" />}
              label="Cocina & Bar (KDS)"
              sublabel={tenant.plan === 'express' ? "Requiere Plan Pro · Comandas" : "Monitor de comandas en vivo"}
              isActive={activeTab === 'kds'}
              badge={tenant.plan === 'express' ? <span className="absolute -top-1 -right-1 text-[8px] font-bold bg-stone-800 text-stone-300 px-1 rounded-sm border border-stone-700">PRO</span> : undefined}
            />

            <div className="pos-sidebar-section-label mt-2 mb-1">Catálogo y caja</div>
            {/* Menú y Catálogo */}
            {user?.role === 'ADMIN' && (
              <NavVerticalItem
                  id="nav-tab-menu"
                onClick={() => setActiveTab('menu')}
                icon={<UtensilsCrossed className="w-5 h-5 transition-transform group-hover:scale-105" />}
                label="Platillos & Menú"
                sublabel="Catálogo, recetas y precios"
                isActive={activeTab === 'menu'}
              />
            )}

            {/* Caja & Facturación */}
            <NavVerticalItem
              id="nav-tab-billing"
              onClick={() => setActiveTab('billing')}
              icon={<Receipt className="w-5 h-5 transition-transform group-hover:scale-105" />}
              label="Caja y Facturación"
              sublabel="Cobro y Hacienda Electrónica v4.4"
              isActive={activeTab === 'billing'}
            />

            {/* Reportes */}
            {['ADMIN', 'CAJERO'].includes(user?.role || '') && (
              <NavVerticalItem
                  id="nav-tab-reports"
                onClick={() => setActiveTab('reports')}
                icon={<TrendingUp className="w-5 h-5 transition-transform group-hover:scale-105" />}
                label="Métricas & Reportes"
                sublabel="Ventas, propinas y rendimiento"
                isActive={activeTab === 'reports'}
              />
            )}
          </div>

          <div className="pos-sidebar-separator w-full" aria-hidden="true" />
          <div className="pos-sidebar-section-label mt-2 mb-1">Caja</div>

          {/* Cash Drawer & Shift Management */}
          <div className="flex w-full flex-col items-start gap-0.5">
            {['ADMIN', 'CAJERO', 'SALONERO_CAJA'].includes(user?.role || '') && onOpenCashShift && (
              <NavVerticalItem
                  id="nav-shift-btn"
                onClick={() => onOpenCashShift(isShiftOpen ? 'status' : 'status')}
                icon={<Calculator className="w-5 h-5" />}
                label={isShiftOpen ? "Turno de Caja Abierto" : "Turno Cerrado"}
                sublabel={isShiftOpen ? `${activeRegisterName || 'Caja'} • Cierre Z y arqueo` : `${activeRegisterName || 'Caja'} • Clic para iniciar turno`}
                variant={isShiftOpen ? 'default' : 'warning'}
                badge={
                  <span 
                    className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${
                      isShiftOpen 
                        ? 'bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]' 
                        : 'bg-rose-500'
                    }`} 
                  />
                }
              />
            )}
          </div>

          <div className="pos-sidebar-separator w-full" aria-hidden="true" />
          <div className="pos-sidebar-section-label mt-2 mb-1">Personal</div>

          {/* User Management & Quick Switch */}
          <div className="w-full flex flex-col items-start gap-0.5">
            {user && (
              <NavVerticalItem
                  id="nav-quick-user-switch-btn"
                onClick={onOpenQuickSwitch || onOpenStaffModal || (() => {})}
                icon={
                  <div className="w-7 h-7 rounded-xl bg-stone-900 text-[#a9b994] font-black text-xs flex items-center justify-center border border-stone-800 group-hover:border-[#a9b994] transition-colors">
                    {user.name.substring(0, 2).toUpperCase()}
                  </div>
                }
                label={user.name}
                sublabel={`${user.role === 'ADMIN' ? 'Administrador' : user.role === 'CAJERO' ? 'Cajero' : 'Salonero'} • Cambiar usuario PIN`}
              />
            )}

            {user?.role === 'ADMIN' && onOpenStaffModal && (
              <NavVerticalItem
                  id="nav-register-user-btn"
                onClick={onOpenStaffModal}
                icon={<Users className="w-5 h-5 text-stone-400" />}
                label="Equipo y Personal"
                sublabel="Gestionar colaboradores y roles"
              />
            )}
          </div>

        </div>

        {/* Bottom Group: AI Copilot, System Tray, Settings & Logout */}
        <div className="w-full flex flex-col items-start gap-1 mt-auto pt-2">
          <div className="pos-sidebar-separator w-full" aria-hidden="true" />
          <div className="relative flex w-full items-center gap-1 px-2">
            <button
              id="nav-copilot-btn"
              type="button"
              onClick={onOpenCopilot}
              aria-label="Abrir Nyza Copilot IA"
              className="pos-sidebar-copilot pos-sidebar-nav-button relative flex h-11 w-full items-center overflow-hidden text-left transition-colors duration-200 cursor-pointer"
            >
              <span className="pos-sidebar-icon relative flex h-6 w-6 shrink-0 items-center justify-center">
                <Sparkles className="h-5 w-5 text-[#a9b994]" />
                <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
              </span>
              <span className="sidebar-copy flex min-w-0 flex-col items-start">
                <span className="text-sm font-semibold text-white">Nyza Copilot</span>
                <span className="block truncate text-[10px] text-[#a9b994]">Asistente & Autodiagnóstico</span>
              </span>
            </button>
            {onOpenNyzaHub && (
              <button
                id="nav-nyza-hub-btn"
                type="button"
                onClick={onOpenNyzaHub}
                aria-label="Centro de Aprendizaje Global Nyza IA"
                className="pos-sidebar-nyza-hub flex h-8 shrink-0 items-center justify-center rounded-md border border-white/[0.07] text-[#a9b994] transition-colors hover:bg-white/[0.05]"
              >
                <BrainCircuit className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="w-full px-2">
            <div className="pos-sidebar-status-panel">
              <button
                id="nav-network-btn"
                type="button"
                onClick={onOpenOfflineModal}
                aria-label={isOnline ? 'Conectado a la nube; ver cola de sincronización' : 'Modo local sin conexión'}
                className="pos-sidebar-status-button pos-sidebar-network-button text-xs font-semibold"
              >
                {isOnline ? <Wifi className="h-4 w-4 shrink-0 text-emerald-400" /> : <WifiOff className="h-4 w-4 shrink-0 text-stone-300" />}
                <span className="sidebar-inline-copy text-[11px] text-stone-300">{isOnline ? 'Online' : 'Offline'}</span>
                {pendingCount > 0 && (
                  <span className="rounded-sm bg-white/10 px-1 text-[9px] font-bold text-stone-200">{pendingCount}</span>
                )}
              </button>
              <button
                id="nav-sound-btn"
                type="button"
                onClick={onToggleMute}
                aria-label={isMuted ? 'Activar sonidos' : 'Silenciar sonidos'}
                aria-pressed={!isMuted}
                className="pos-sidebar-status-button pos-sidebar-extra-control text-[10px]"
              >
                {isMuted ? <VolumeX className="h-4 w-4 shrink-0 text-stone-400" /> : <Volume2 className="h-4 w-4 shrink-0 text-emerald-400" />}
                <span className="sidebar-inline-copy">Sonido</span>
              </button>
              {user?.role === 'ADMIN' && (
                <button
                  id="nav-regime-btn"
                  type="button"
                  onClick={onOpenSettings}
                  aria-label={tenant.taxRegime === 'SIMPLIFIED' ? 'Régimen simplificado, 0% IVA' : 'Régimen tradicional, 13% IVA'}
                  className="pos-sidebar-status-button pos-sidebar-extra-control text-[10px] font-semibold"
                >
                  <Building2 className="h-3.5 w-3.5 shrink-0 text-[#a9b994]" />
                  <span className="sidebar-inline-copy">{tenant.taxRegime === 'SIMPLIFIED' ? '0% IVA' : '13% IVA'}</span>
                </button>
              )}
            </div>
          </div>

          {user?.role === 'ADMIN' && (
            <NavVerticalItem
              id="nav-settings-btn"
              onClick={onOpenSettings}
              icon={<SettingsIcon className="w-5 h-5" />}
              label="Ajustes del Sistema"
              sublabel="Impresoras, cajas y Hacienda DGT"
            />
          )}
          <NavVerticalItem
            id="nav-logout-btn"
            onClick={onLogout}
            icon={<LogOut className="w-5 h-5" />}
            label="Cerrar Sesión"
            sublabel="Salir del punto de venta"
          />
        </div>
      </aside>
    </>
  );
};
