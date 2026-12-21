/**
 * Confidentialité des événements analytics — validation CÔTÉ SERVEUR.
 *
 * Le client filtre déjà (`src/utils/analyticsPrivacy.js`), mais un client peut
 * être modifié ou contourné. Le serveur revalide donc tout ce qu'il reçoit :
 *   - nom d'événement dans une liste fermée ;
 *   - propriétés dans une liste blanche ;
 *   - jamais de montant exact, seulement une tranche ;
 *   - aucun objet imbriqué (qui pourrait transporter une transaction entière).
 *
 * Module sans dépendance : testable directement.
 */

const ALLOWED_EVENTS = new Set([
  // Funnel d'activation
  'app_open',
  'onboarding_started',
  'onboarding_completed',
  'register_started',
  'register_completed',
  'first_transaction',
  'first_saving_goal',
  'second_app_open',
  // Rétention
  'day_return',
  'week_return',
  // Transactions
  'transaction_created',
  'income_created',
  'expense_created',
  'savings_created',
  'savings_withdrawal_created',
  'debt_created',
  // Objectifs
  'goal_created',
  'goal_completed',
  'goal_milestone',
  // LifeOS
  'lifeos_opened',
  'daily_goal_confirmed',
  'daily_goal_skipped',
  'budget_empty',
  // IA
  'ai_opened',
  'ai_question_sent',
  // Défis
  'challenge_viewed',
  'challenge_completed',
  'challenge_started',
  // Parrainage
  'referral_shared',
  'referral_signup',
  'referral_rewarded',
  // Scans de reçus (OCR)
  'receipt_scanned',
  // Notifications / session
  'notification_opened',
  'session_start',
  'session_end',
]);

const ALLOWED_PROP_KEYS = new Set([
  'platform',
  'appVersion',
  'type',
  'category',
  'period',
  'daysSince',
  'durationMs',
  'timeSinceInstall',
  'questionLength',
  'quotaRemaining',
  'challengeType',
  'challengeId',
  'isFirstOpen',
  'screen',
  'step',
  'slideIndex',
  'enabled',
  'amountBracket',
]);

const AMOUNT_BRACKETS = [
  { max: 5000, label: '0-5k' },
  { max: 25000, label: '5k-25k' },
  { max: 100000, label: '25k-100k' },
  { max: 500000, label: '100k-500k' },
  { max: Infinity, label: '500k+' },
];

function amountBracket(amount) {
  if (amount === null || amount === undefined) return null;
  if (typeof amount !== 'number' && typeof amount !== 'string') return null;
  if (typeof amount === 'string' && amount.trim() === '') return null;

  const value = Math.abs(Number(amount));
  if (!Number.isFinite(value)) return null;
  const bracket = AMOUNT_BRACKETS.find((b) => value < b.max);
  return bracket ? bracket.label : null;
}

function isAllowedEvent(event) {
  return typeof event === 'string' && ALLOWED_EVENTS.has(event);
}

/**
 * Filtre les propriétés d'un événement entrant.
 * @param {object} props
 * @returns {object}
 */
function sanitizeAnalyticsProps(props) {
  const input = props && typeof props === 'object' ? props : {};
  const out = {};

  for (const key of Object.keys(input)) {
    const value = input[key];

    if (key === 'amount' || key === 'montant' || key === 'target') {
      const bracket = amountBracket(value);
      if (bracket) out.amountBracket = bracket;
      continue;
    }

    if (!ALLOWED_PROP_KEYS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if (['string', 'number', 'boolean'].includes(typeof value)) {
      // Bornes défensives : une chaîne libre ne doit pas devenir un journal.
      if (typeof value === 'string') {
        out[key] = value.slice(0, 120);
      } else {
        out[key] = value;
      }
    }
  }

  return out;
}

/**
 * Nettoie un lot d'événements. Retourne les documents valides et le nombre
 * d'événements rejetés (nom inconnu ou malformé).
 * @param {Array} events
 * @returns {{ accepted: Array, rejected: number }}
 */
function sanitizeEventBatch(events) {
  const accepted = [];
  let rejected = 0;

  for (const raw of events) {
    if (!raw || typeof raw !== 'object' || !isAllowedEvent(raw.event)) {
      rejected += 1;
      continue;
    }

    const timestamp = Number(raw.timestamp);
    const dateCandidate = raw.date ? new Date(raw.date) : new Date(Number.isFinite(timestamp) ? timestamp : Date.now());

    accepted.push({
      event: raw.event,
      date: Number.isNaN(dateCandidate.getTime()) ? new Date() : dateCandidate,
      timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
      props: sanitizeAnalyticsProps(raw.props),
    });
  }

  return { accepted, rejected };
}

module.exports = {
  ALLOWED_EVENTS,
  ALLOWED_PROP_KEYS,
  AMOUNT_BRACKETS,
  amountBracket,
  isAllowedEvent,
  sanitizeAnalyticsProps,
  sanitizeEventBatch,
};
