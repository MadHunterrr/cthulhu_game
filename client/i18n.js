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

  t(key) {
    const keys = key.split('.');
    let value = this.currentTranslations;
    
    for (const k of keys) {
      if (value && typeof value === 'object') {
        value = value[k];
      } else {
        return key; // Return key if translation not found
      }
    }
    
    return value || key;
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
