// A Copy button on every code block of the in-app help (issue 1047). The help is server-rendered markdown; this module only
// adds buttons. No inline style: classes from help.css. The GitHub wiki has its own copy button, so the markdown is unchanged.

/** The text a block copies: its code as shown, without the trailing newline a fenced block may end with. */
export function copyText(code) {
  return String(code ?? '').replace(/\n+$/, '');
}

async function copy(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement('textarea');  // http on a LAN address is not a secure context: the older way
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'copy-scratch';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy refused');
}

export function initHelpCopy() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const status = document.createElement('p');
  status.className = 'copy-status';
  status.setAttribute('role', 'status');  // announced: "Copied" or why not
  document.body.append(status);
  document.querySelectorAll('pre.code').forEach((pre, n) => {
    const code = pre.querySelector('code');
    if (!code || pre.parentElement.classList.contains('codebox')) return;
    const box = document.createElement('div');
    box.className = 'codebox';
    pre.replaceWith(box);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copybtn';
    btn.textContent = 'Copy';
    const lang = code.dataset.lang;
    btn.setAttribute('aria-label', `Copy the ${lang ? `${lang} ` : ''}code block${n ? ` ${n + 1}` : ''}`);
    btn.addEventListener('click', async () => {
      try {
        await copy(copyText(code.textContent));
        btn.textContent = 'Copied';
        status.textContent = 'Copied to the clipboard.';
      } catch (e) {
        btn.textContent = 'Select and copy';
        status.textContent = 'The browser refused the clipboard: select the text and copy it.';
      }
      setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    });
    box.append(btn, pre);
  });
}

if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initHelpCopy);
  else initHelpCopy();
}
