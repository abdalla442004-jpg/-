// Placeholder entry: replaced when the UI shell is built.
import { APP_NAME, APP_TAGLINE } from './core/constants.js';
import { formatMoney } from './core/money.js';
import { formatHijri, todayISO } from './core/dates.js';

const root = document.getElementById('app');
root.textContent = `${APP_NAME}: ${APP_TAGLINE} | ${formatHijri(todayISO())} | ${formatMoney(1250000)}`;
