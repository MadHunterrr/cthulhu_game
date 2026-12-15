import { en } from './locales/en.js';
import { ua } from './locales/ua.js';

class I18n {
  constructor() {
    this.locale = 'ua';
    this.translations = {
      ua,
      en
    };
    this.currentTranslations = this.translations[this.locale];
  }

  setLocale(locale) {
    if (this.translations[locale]) {
      this.locale = locale;
      this.currentTranslations = this.translations[locale];
      localStorage.setItem('locale', locale);
      this.updatePageTranslations();
    }
  }

  // params fill {placeholders}: t('worlds.confirmDelete', { name: 'Arkham' })
  t(key, params = null) {
    const keys = key.split('.');
    let value = this.currentTranslations;

    for (const k of keys) {
      if (value && typeof value === 'object') {
        value = value[k];
      } else {
        return key; // Return key if translation not found
      }
    }

    if (!value) return key;
    if (!params || typeof value !== 'string') return value;

    return value.replace(/\{(\w+)\}/g, (placeholder, name) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : placeholder
    );
  }

  // The server's messages are in English: they are translated by their exact text (serverErrors
  // in the locale), with each number standing as {0}, {1}…, so that "Password must be at least
  // 6 characters" matches "Password must be at least {0} characters". A message the locale
  // does not know is returned as it came.
  serverMessage(text) {
    if (typeof text !== 'string' || !text) return '';
    const numbers = [];
    const pattern = text.replace(/\d+/g, (n) => `{${numbers.push(n) - 1}}`);
    const translated = this.currentTranslations.serverErrors?.[pattern];
    if (typeof translated !== 'string') return text;
    return translated.replace(/\{(\d+)\}/g, (placeholder, i) => numbers[i] ?? placeholder);
  }

  updatePageTranslations() {
    // Update all elements with data-i18n attribute
    document.querySelectorAll('[data-i18n]').forEach(element => {
      const key = element.getAttribute('data-i18n');
      element.textContent = this.t(key);
    });

    // Update all elements with data-i18n-placeholder attribute
    document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
      const key = element.getAttribute('data-i18n-placeholder');
      element.placeholder = this.t(key);
    });

    // Update all elements with data-i18n-title attribute
    document.querySelectorAll('[data-i18n-title]').forEach(element => {
      const key = element.getAttribute('data-i18n-title');
      element.title = this.t(key);
    });

    // The names screen readers read for controls without visible text
    document.querySelectorAll('[data-i18n-aria-label]').forEach(element => {
      element.setAttribute('aria-label', this.t(element.getAttribute('data-i18n-aria-label')));
    });

    // The page's language, for screen readers and hyphenation
    document.documentElement.lang = this.locale === 'ua' ? 'uk' : 'en';
  }

  init() {
    // Load saved locale from localStorage
    const savedLocale = localStorage.getItem('locale');
    if (savedLocale && this.translations[savedLocale]) {
      this.locale = savedLocale;
      this.currentTranslations = this.translations[savedLocale];
    }
    
    // Initial translation update
    this.updatePageTranslations();
  }
}

export const i18n = new I18n();
