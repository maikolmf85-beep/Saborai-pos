import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { TILOPAY_SIGNUP_PLAN, canonicalSignupPlan } from '../api/_utils/tilopayPlans.ts';

const source = (relativePath) => readFile(new URL(relativePath, import.meta.url), 'utf8');

const [authSource, welcomeGate, mainLanding, standaloneLanding, backoffice, appSource, navbarSource] = await Promise.all([
  source('../api/auth.ts'),
  source('../src/components/WelcomeGate.tsx'),
  source('../src/components/LandingPage.tsx'),
  source('../landing/src/components/LandingPage.tsx'),
  source('../src/components/SuperAdminBackoffice.tsx'),
  source('../src/App.tsx'),
  source('../src/components/Navbar.tsx'),
]);

test('el plan canónico es pro a ₡39.900 mensuales en CRC', () => {
  assert.deepEqual(TILOPAY_SIGNUP_PLAN, { id: 'pro', amount: 39900, currency: 'CRC' });
  assert.equal(canonicalSignupPlan('express'), 'pro');
  assert.equal(canonicalSignupPlan('multibranch'), 'pro');
  assert.equal(canonicalSignupPlan('cualquier-valor'), 'pro');
});

test('el alta directa crea una prueba de 14 días sin iniciar un cobro inmediato', () => {
  assert.match(welcomeGate, /fetch\('\/api\/auth\/register'/);
  assert.doesNotMatch(welcomeGate, /TRIAL_STEP2|handleTrialContinue|Ir al Pago Seguro/);
  assert.match(authSource, /trialEnd\.setDate\(trialEnd\.getDate\(\) \+ 14\)/);
  assert.match(authSource, /mode: 'TRIAL'/);
  assert.match(authSource, /monthly_fee: TILOPAY_SIGNUP_PLAN\.amount/);
  assert.match(authSource, /Una prueba de 14 días no debe cobrar al completar el alta/);
  assert.doesNotMatch(authSource, /processTilopaySubscription|createTilopayTokenizationLink|subscribeToPurchaseIntent/);
});

test('ambas landings publican el mismo precio, trial por perfil y sucursales incluidas', () => {
  for (const landing of [mainLanding, standaloneLanding]) {
    assert.match(landing, /₡39,900/);
    assert.match(landing, /Prueba de 14 días por restaurante\/perfil/);
    assert.match(landing, /sucursales dentro del perfil no multiplican el cobro/);
    assert.doesNotMatch(landing, /22,000|45,000|85,000|₡22k|₡45k|₡85k/);
  }
});

test('backoffice crea y asigna perfiles nuevos al plan único y deja visibles los históricos', () => {
  assert.match(backoffice, /const fee = 39900/);
  assert.match(backoffice, /Plan único \(₡39\.900\/mes por restaurante; sucursales incluidas en el perfil\)/);
  assert.match(backoffice, /Planes anteriores/);
  assert.match(backoffice, /Cuota Registrada/);
  assert.doesNotMatch(backoffice, /22,000|45,000|85,000|₡22k|₡45k|₡85k/);
});

test('KDS ya no depende del plan histórico Express', () => {
  assert.doesNotMatch(appSource, /tenant\.plan === 'express'/);
  assert.doesNotMatch(navbarSource, /tenant\.plan === 'express'/);
});
