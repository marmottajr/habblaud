import type { UiPrefs } from './prefs';

type VisualModeRoot = Pick<HTMLElement, 'dataset'>;
type ThemeColorMeta = Pick<HTMLMetaElement, 'setAttribute'>;

/** Mantém o tema dos painéis e a cor da barra do navegador na mesma preferência. */
export function applyVisualMode(
  root: VisualModeRoot,
  mode: UiPrefs['visualMode'],
  themeColor: ThemeColorMeta | null,
  colorScheme: ThemeColorMeta | null,
): void {
  root.dataset.visualMode = mode;
  themeColor?.setAttribute('content', mode === 'light' ? '#ffffff' : '#12151d');
  colorScheme?.setAttribute('content', mode);
}
