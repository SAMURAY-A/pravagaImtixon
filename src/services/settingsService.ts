import type { UserSettings } from '../types/exam';

const SETTINGS_KEY = 'avtoprava_settings_v1';

export const DEFAULT_SETTINGS: UserSettings = {
  theme: 'light',
  language: 'en',
  passThresholdPercent: 90,
  secondsPerQuestion: 60,
  defaultRandomQuestionCount: 20,
  autoAdvanceOnPractice: false,
};

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      language: parsed.language === 'uz' ? 'uz' : 'en',
      passThresholdPercent:
        typeof parsed.passThresholdPercent === 'number' &&
        parsed.passThresholdPercent >= 50 &&
        parsed.passThresholdPercent <= 100
          ? parsed.passThresholdPercent
          : DEFAULT_SETTINGS.passThresholdPercent,
      secondsPerQuestion:
        typeof parsed.secondsPerQuestion === 'number' &&
        parsed.secondsPerQuestion >= 15 &&
        parsed.secondsPerQuestion <= 300
          ? parsed.secondsPerQuestion
          : DEFAULT_SETTINGS.secondsPerQuestion,
      defaultRandomQuestionCount:
        typeof parsed.defaultRandomQuestionCount === 'number' &&
        parsed.defaultRandomQuestionCount >= 5 &&
        parsed.defaultRandomQuestionCount <= 100
          ? parsed.defaultRandomQuestionCount
          : DEFAULT_SETTINGS.defaultRandomQuestionCount,
      autoAdvanceOnPractice: Boolean(parsed.autoAdvanceOnPractice),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(next: UserSettings): UserSettings {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors in private browsing
  }
  return next;
}

export function applyThemeClass(theme: 'light' | 'dark'): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}
