import React from 'react';

interface LogoProps {
  className?: string;
  variant?: 'full' | 'wordmark' | 'stacked' | 'isotype';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  tone?: 'default' | 'light' | 'mono' | 'web';
  srcOverride?: string;
}

export const BrandLogo: React.FC<LogoProps> = ({ 
  className = '', 
  variant = 'full',
  size = 'md',
  tone = 'default',
  srcOverride
}) => {
  const logoUrl = tone === 'light'
    ? '/assets/brand/isotype-dark-bg.png'
    : '/assets/brand/isotype-light-bg.png';
  const fullLogoUrl = tone === 'light'
    ? '/assets/brand/wordmark-dark-bg.png'
    : tone === 'mono'
      ? '/assets/brand/wordmark-mono.png'
      : '/assets/brand/wordmark-color.png';

  const iconSizes = {
    sm: 'w-8 h-8',
    md: 'w-10 h-10',
    lg: 'w-14 h-14',
    xl: 'w-20 h-20'
  };

  const textSizes = {
    sm: 'text-base',
    md: 'text-lg sm:text-xl',
    lg: 'text-2xl sm:text-3xl',
    xl: 'text-4xl'
  };

  const badgeSizes = {
    sm: 'text-[8px] px-1 py-0.2',
    md: 'text-[9px] px-1.5 py-0.5',
    lg: 'text-[11px] px-2 py-0.5',
    xl: 'text-xs px-2.5 py-1'
  };

  // 1. Isotipo (Solo el icono estilizado oficial "S" verde y carbón)
  if (variant === 'isotype') {
    return (
      <div className={`relative inline-flex items-center justify-center ${iconSizes[size]} ${className}`}>
        <img 
          src={logoUrl}
          alt="Símbolo de SaborAI"
          className="w-full h-full object-contain drop-shadow-xs select-none transition-transform duration-200"
          loading="eager"
        />
      </div>
    );
  }

  // 2. Stacked (Icono arriba, texto abajo)
  if (variant === 'stacked') {
    return (
      <div className={`inline-flex flex-col items-center select-none gap-2 ${className}`}>
        <img 
          src={logoUrl}
          alt="Símbolo de SaborAI"
          className={`${iconSizes[size]} object-contain drop-shadow-xs transition-transform duration-200`}
          loading="eager"
        />
        <div className="flex items-center gap-1.5">
          <span className={`font-black tracking-tight text-stone-900 ${textSizes[size]}`}>
            Sabor<span className="text-[#588157]">AI</span>
          </span>
          <span className={`rounded-md bg-stone-900 text-[#a9b994] font-black uppercase tracking-wider ${badgeSizes[size]}`}>
            POS
          </span>
        </div>
      </div>
    );
  }

  // 3. Full / Wordmark: logotipo completo entregado por la marca.
  if (variant === 'full' || variant === 'wordmark') {
    const fullLogoSizes = {
      sm: 'w-32 sm:w-40',
      md: 'w-44 sm:w-56',
      lg: 'w-56 sm:w-72',
      xl: 'w-72 sm:w-96'
    };

    return (
      <img
        src={srcOverride ?? fullLogoUrl}
        alt="SaborAI POS"
        className={`${fullLogoSizes[size]} h-auto max-w-full object-contain select-none ${className}`}
        loading="eager"
      />
    );
  }

  // 4. Fallback compacto para variantes no horizontales.
  return (
    <div className={`inline-flex items-center select-none gap-2.5 ${className}`}>
      <div className={`relative flex items-center justify-center ${iconSizes[size]} shrink-0`}>
        <img 
          src={logoUrl}
          alt="Símbolo de SaborAI"
          className="w-full h-full object-contain drop-shadow-xs transition-transform duration-200"
          loading="eager"
        />
      </div>
      <div className="flex flex-col text-left leading-tight">
        <div className="flex items-center gap-1.5">
          <span className={`font-black tracking-tight text-stone-900 ${textSizes[size]}`}>
            Sabor<span className="text-[#588157]">AI</span>
          </span>
          <span className={`rounded-md bg-stone-900 text-[#a9b994] font-black uppercase tracking-wider ${badgeSizes[size]}`}>
            POS
          </span>
        </div>
        {size !== 'sm' && (
          <span className="text-[10px] font-semibold text-stone-400 tracking-wide uppercase">
            Gastronomía Inteligente
          </span>
        )}
      </div>
    </div>
  );
};
