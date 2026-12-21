import { computed, ref } from 'vue';

export type Locale = 'zh' | 'en';

const LOCALE_STORAGE_KEY = 'ff-locale';

function readInitialLocale(): Locale {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    }
  } catch {
    // Ignore storage access errors in restricted sandbox contexts.
  }
  return 'zh';
}

export const locale = ref<Locale>(readInitialLocale());
export const isEn = computed(() => locale.value === 'en');

export function syncDocumentLocale(next: Locale = locale.value): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN';
  document.title = next === 'en'
    ? 'ForgeFlow — Autonomous Software Engineering Platform'
    : 'ForgeFlow — 全自动软件工程流水线平台';
}

syncDocumentLocale(locale.value);

export function setLocale(next: Locale): void {
  locale.value = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  } catch {
    // Ignore storage quota/privacy failures.
  }
  syncDocumentLocale(next);
}

export function toggleLocale(): Locale {
  const next: Locale = locale.value === 'zh' ? 'en' : 'zh';
  setLocale(next);
  return next;
}

/**
 * Inline reactive bilingual string helper.
 * Always call inside Vue templates, `computed()`, or functions so updates trigger on locale change.
 */
export function t(zh: string, en: string): string {
  return locale.value === 'en' ? en : zh;
}

export function formatLocaleTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(locale.value === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
}

export function formatLocaleDateTime(iso?: string | number | Date | null): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(locale.value === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
}
