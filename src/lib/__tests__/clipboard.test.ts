import { describe, expect, it } from 'vitest';
import {
  extractEmailFromClipboardText,
  extractPasswordFromClipboardText,
} from '../clipboard';

describe('clipboard credential extraction helpers', () => {
  it('extracts plain and labeled emails cleanly from clipboard text', () => {
    expect(extractEmailFromClipboardText('  principal@school.edu  ')).toBe('principal@school.edu');
    expect(
      extractEmailFromClipboardText('Email: admin@greenvalley.edu\nTemporary Password: Temp@9912'),
    ).toBe('admin@greenvalley.edu');
    expect(extractEmailFromClipboardText('Admin Email: hr.lead@campus.org')).toBe('hr.lead@campus.org');
  });

  it('extracts plain and labeled passwords without stripping valid symbols or internal spaces', () => {
    expect(extractPasswordFromClipboardText('Temp@9912#!\n')).toBe('Temp@9912#!');
    expect(
      extractPasswordFromClipboardText('Email: admin@greenvalley.edu\nTemporary Password: Temp@9912#!'),
    ).toBe('Temp@9912#!');
    expect(extractPasswordFromClipboardText('Portal Password: MyPass 2026!')).toBe('MyPass 2026!');
  });
});
