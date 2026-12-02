import type { TranslationKeys } from '~/hooks';
import translationEn from '~/locales/en/translation.json';

/**
 * A librechat.yaml / CUSTOM_FOOTER value that names a translation key is
 * resolved in the active locale. Any other string is shown as written, which
 * is how an operator's own footer stays untouched.
 *
 * This deployment names com_ui_gars_welcome and com_ui_gars_footer.
 */
export function configuredCopy(
  value: string | null | undefined,
  localize: (key: TranslationKeys) => string,
): string | null | undefined {
  if (typeof value !== 'string' || value === '') {
    return value;
  }
  if (Object.prototype.hasOwnProperty.call(translationEn, value)) {
    return localize(value as TranslationKeys);
  }
  return value;
}
