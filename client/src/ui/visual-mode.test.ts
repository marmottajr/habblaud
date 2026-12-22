import { describe, expect, it, vi } from 'vitest';
import { applyVisualMode } from './visual-mode';

describe('modo de visualização', () => {
  it('sincroniza o modo dos painéis e a cor da barra do navegador', () => {
    const root = { dataset: {} } as HTMLElement;
    const themeColor = { setAttribute: vi.fn() };
    const colorScheme = { setAttribute: vi.fn() };

    applyVisualMode(root, 'light', themeColor, colorScheme);
    expect(root.dataset.visualMode).toBe('light');
    expect(themeColor.setAttribute).toHaveBeenLastCalledWith('content', '#ffffff');
    expect(colorScheme.setAttribute).toHaveBeenLastCalledWith('content', 'light');

    applyVisualMode(root, 'dark', themeColor, colorScheme);
    expect(root.dataset.visualMode).toBe('dark');
    expect(themeColor.setAttribute).toHaveBeenLastCalledWith('content', '#12151d');
    expect(colorScheme.setAttribute).toHaveBeenLastCalledWith('content', 'dark');
  });

  it('continua funcionando se a página não tiver meta theme-color', () => {
    const root = { dataset: {} } as HTMLElement;
    expect(() => applyVisualMode(root, 'light', null, null)).not.toThrow();
    expect(root.dataset.visualMode).toBe('light');
  });
});
