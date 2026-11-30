import React from 'react';
import { createRoot } from 'react-dom/client';
import { LandingPage } from './components/LandingPage';
import { LegalPage } from './components/LegalPage';
import './index.css';

const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
const legalDocument = pathname === '/privacy-policy'
  ? 'privacy'
  : pathname === '/terms-of-service'
    ? 'terms'
    : null;

const pageSeo = legalDocument === 'privacy'
  ? {
      title: 'Política de Privacidad | SaborAI POS',
      description: 'Consulta cómo SaborAI POS trata y protege la información relacionada con su plataforma, sitio web y canales de soporte en Costa Rica.',
    }
  : legalDocument === 'terms'
    ? {
        title: 'Condiciones de Servicio | SaborAI POS',
        description: 'Consulta las condiciones de uso de SaborAI POS, su prueba, pagos, funciones de inteligencia artificial y responsabilidades del usuario.',
      }
  : {
      title: 'SaborAI POS para restaurantes en Costa Rica | POS con IA',
      description: 'SaborAI POS ayuda a restaurantes de Costa Rica a gestionar ventas, mesas, comandas, inventario y facturación electrónica con inteligencia artificial.',
    };

const canonicalUrl = `https://saborai.site${pathname === '/' ? '/' : pathname}`;
document.title = pageSeo.title;
document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.setAttribute('href', canonicalUrl);
document.querySelector<HTMLMetaElement>('meta[name="description"]')?.setAttribute('content', pageSeo.description);
document.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.setAttribute('content', canonicalUrl);
document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.setAttribute('content', pageSeo.title);
document.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.setAttribute('content', pageSeo.description);
document.querySelector<HTMLMetaElement>('meta[name="twitter:title"]')?.setAttribute('content', pageSeo.title);
document.querySelector<HTMLMetaElement>('meta[name="twitter:description"]')?.setAttribute('content', pageSeo.description);

function App() {
  if (legalDocument) {
    return <LegalPage document={legalDocument} />;
  }

  return (
    <LandingPage
      onEnterPOS={(isDemo = false) => {
        window.location.assign(isDemo ? 'https://pos.saborai.site?demo=true' : 'https://pos.saborai.site');
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
