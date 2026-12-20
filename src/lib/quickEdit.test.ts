import { describe, expect, it } from 'vitest';
import { parseQuickEdit, type QuickTarget } from './quickEdit';

const heading: QuickTarget = { tag: 'h1', isLeafText: true, styles: { color: 'rgb(0,0,0)', backgroundColor: 'rgba(0, 0, 0, 0)', fontSize: '40px', padding: '0px' } };
const button: QuickTarget = { tag: 'button', isLeafText: true, styles: { color: '#fff', backgroundColor: 'rgb(217, 78, 40)', fontSize: '14px', padding: '12px 20px' } };
const section: QuickTarget = { tag: 'section', isLeafText: false, styles: { backgroundColor: 'rgba(0, 0, 0, 0)', padding: '24px' } };

describe('parseQuickEdit', () => {
  it('colours go to text on headings and to background on buttons/sections', () => {
    expect(parseQuickEdit('vermelho', heading)?.styles).toEqual({ color: '#e5372b' });
    expect(parseQuickEdit('azul escuro', button)?.styles).toEqual({ backgroundColor: '#1e3a8a' });
    expect(parseQuickEdit('fundo preto', section)?.styles).toEqual({ backgroundColor: '#111111' });
    expect(parseQuickEdit('texto branco', button)?.styles).toEqual({ color: '#ffffff' });
    expect(parseQuickEdit('põe a cor #ff00aa', heading)?.styles).toEqual({ color: '#ff00aa' });
    expect(parseQuickEdit('borda vermelha', section)?.styles).toEqual({ border: '1px solid #e5372b' });
    expect(parseQuickEdit('cor da marca', heading)?.styles).toEqual({ color: 'var(--accent)' });
  });

  it('combines several simple orders', () => {
    expect(parseQuickEdit('maior e bold', heading)?.styles).toEqual({ fontSize: '50px', fontWeight: '700' });
    expect(parseQuickEdit('azul, padding 24, arredondado', button)?.styles).toEqual({
      backgroundColor: '#2563eb',
      padding: '24px',
      borderRadius: '12px',
    });
    expect(parseQuickEdit('make it bigger and centered', heading)?.styles).toEqual({ fontSize: '50px', textAlign: 'center' });
    expect(parseQuickEdit('mais padding', button)?.styles).toEqual({ padding: '18px 30px' });
    expect(parseQuickEdit('sombra e cantos 20', section)?.styles).toEqual({ boxShadow: '0 8px 24px rgba(0,0,0,0.12)', borderRadius: '20px' });
    expect(parseQuickEdit('24px', heading)?.styles).toEqual({ fontSize: '24px' });
    expect(parseQuickEdit('50% opacidade', section)?.styles).toEqual({ opacity: '0.5' });
  });

  it('text, delete and hide', () => {
    expect(parseQuickEdit('texto: Começar agora', button)).toMatchObject({ text: 'Começar agora' });
    expect(parseQuickEdit('muda o texto para "Olá Mundo"', heading)).toMatchObject({ text: 'Olá Mundo' });
    expect(parseQuickEdit('texto: x', section)).toBeNull();
    expect(parseQuickEdit('apaga isto', section)).toMatchObject({ remove: true });
    expect(parseQuickEdit('esconde', section)).toMatchObject({ hidden: true });
  });

  it('frame background without a selected element', () => {
    expect(parseQuickEdit('fundo preto', null)).toMatchObject({ frameBackground: '#111111' });
    expect(parseQuickEdit('bold', null)).toBeNull();
  });

  it('anything it does not fully understand goes to the AI', () => {
    for (const p of ['faz isto mais premium', 'adiciona um botão de login', 'vermelho como o logo da Coca-Cola', 'maior', 'make the layout two columns', 'traduz para inglês']) {
      expect(parseQuickEdit(p, p === 'maior' ? section : heading), p).toBeNull();
    }
  });
});
