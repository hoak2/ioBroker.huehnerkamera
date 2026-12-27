'use strict';

const de = require('../admin/i18n/de.json');
const en = require('../admin/i18n/en.json');

const CATALOGS = { de, en };

/**
 * Normalize an ioBroker language code to one of the Admin UI languages.
 *
 * @param {string} [language] - language code
 * @returns {'de' | 'en'} supported language
 */
function normalizeLanguage(language) {
  return String(language || '').toLowerCase().startsWith('en') ? 'en' : 'de';
}

/**
 * Translate a UI string from the Admin i18n catalog.
 *
 * @param {string} language - language code
 * @param {string} key - translation key
 * @param {Record<string, unknown>} [params] - values for `{name}` placeholders
 * @returns {string} translated text
 */
function translate(language, key, params = {}) {
  const lang = normalizeLanguage(language);
  const catalog = CATALOGS[lang] || CATALOGS.de;
  const fallback = CATALOGS.de || {};
  const template = catalog[key] !== undefined ? catalog[key] : fallback[key];
  const text = template !== undefined ? String(template) : key;
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  );
}

/**
 * Format a timestamp using the active Admin language.
 *
 * @param {string} language - language code
 * @param {Date | string | number} value - date value
 * @param {boolean} [withSeconds] - include seconds
 * @returns {string} localized date and time
 */
function formatDateTime(language, value, withSeconds = false) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value ?? '');
  }
  const locale = normalizeLanguage(language) === 'en' ? 'en-GB' : 'de-DE';
  const options = {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {})
  };
  return new Intl.DateTimeFormat(locale, options).format(date);
}

module.exports = { normalizeLanguage, translate, formatDateTime };
