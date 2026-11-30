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

if (legalDocument) {
  document.title = `${legalDocument === 'privacy' ? 'Política de Privacidad' : 'Condiciones de Servicio'} | Saborai POS`;
}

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
