export async function copyTextToClipboard(raw: string): Promise<boolean> {
  const value = String(raw ?? '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback for restricted iframe contexts
  }
  try {
    if (typeof document !== 'undefined') {
      const el = document.createElement('textarea');
      el.value = value;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.left = '-9999px';
      el.style.top = '0';
      document.body.appendChild(el);
      el.focus();
      el.select();
      el.setSelectionRange(0, el.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return Boolean(ok);
    }
  } catch {
    // ignore fallback failure
  }
  return false;
}

export async function readTextFromClipboard(): Promise<string | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // Browser / iframe permissions blocked programmatic read
  }
  return null;
}

export function extractEmailFromClipboardText(raw: string): string {
  const trimmed = String(raw || '').trim();
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    const emailLabel = line.match(/^(?:account\s*|admin\s*)?email\s*:\s*(.+)$/i);
    if (emailLabel) return emailLabel[1].trim();
  }
  const emailMatch = trimmed.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return emailMatch ? emailMatch[0].trim() : trimmed.replace(/\r?\n/g, '').trim();
}

export function extractPasswordFromClipboardText(raw: string): string {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\r/g, ''));
  for (const line of lines) {
    const pwLabel = line
      .trim()
      .match(/^(?:temporary\s*|temp\s*|portal\s*|new\s*)?password\s*:\s*(.+)$/i);
    if (pwLabel) return pwLabel[1].trim();
  }
  return String(raw || '').replace(/[\r\n]+/g, '');
}
