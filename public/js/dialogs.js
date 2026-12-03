/**
 * Styled in-app modal dialogs (replaces native browser prompt() / confirm()).
 * Works on both Host Console and Phone Remote with Enter / Escape keyboard support.
 */
import { escapeHtml } from './utils.js';

function ensureDialogHost() {
  let host = document.getElementById('stagebox-dialog-backdrop');
  if (host) return host;
  host = document.createElement('div');
  host.id = 'stagebox-dialog-backdrop';
  host.className = 'modal-backdrop';
  host.style.zIndex = '110';
  document.body.appendChild(host);
  return host;
}

/**
 * Shows a styled prompt dialog.
 * - Single field mode: returns string (or null if cancelled)
 * - Multi-field mode (pass `fields: [{ name, label, value, placeholder }]`): returns { [name]: value } (or null)
 */
export function showPromptDialog({
  title = 'Enter Value',
  message = '',
  value = '',
  placeholder = '',
  maxLength = 120,
  confirmText = 'Save',
  cancelText = 'Cancel',
  fields = null,
} = {}) {
  return new Promise((resolve) => {
    const backdrop = ensureDialogHost();
    const isMulti = Array.isArray(fields) && fields.length > 0;
    const fieldDefs = isMulti
      ? fields
      : [{ name: 'value', label: '', value, placeholder, maxLength }];

    backdrop.innerHTML = `
      <div class="modal-card" style="width: min(420px, 92vw)" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-header">
          <h3>${escapeHtml(title)}</h3>
          <button class="btn btn-ghost btn-icon" data-dlg-cancel>&times;</button>
        </div>
        <div class="modal-body" style="gap: 12px">
          ${message ? `<p style="margin: 0; font-size: 13px; color: var(--text-secondary)">${escapeHtml(message)}</p>` : ''}
          ${fieldDefs
            .map(
              (f, idx) => `
              <div class="dialog-field">
                ${f.label ? `<label for="sb-dlg-input-${idx}">${escapeHtml(f.label)}</label>` : ''}
                <input
                  id="sb-dlg-input-${idx}"
                  data-dlg-field="${escapeHtml(f.name)}"
                  type="text"
                  value="${escapeHtml(f.value ?? '')}"
                  placeholder="${escapeHtml(f.placeholder ?? '')}"
                  maxlength="${Number(f.maxLength || 120)}"
                  autocomplete="off"
                />
              </div>
            `
            )
            .join('')}
        </div>
        <div class="modal-footer">
          <button class="btn btn-ghost" data-dlg-cancel>${escapeHtml(cancelText)}</button>
          <button class="btn btn-primary" data-dlg-confirm>${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    backdrop.classList.add('open');
    const inputs = [...backdrop.querySelectorAll('input[data-dlg-field]')];
    const firstInput = inputs[0];
    setTimeout(() => {
      firstInput?.focus();
      firstInput?.select();
    }, 20);

    const cleanup = (result) => {
      document.removeEventListener('keydown', onKey);
      backdrop.classList.remove('open');
      backdrop.innerHTML = '';
      resolve(result);
    };

    const submit = () => {
      if (isMulti) {
        const out = {};
        for (const inp of inputs) out[inp.dataset.dlgField] = inp.value;
        cleanup(out);
      } else {
        cleanup(firstInput ? firstInput.value : '');
      }
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(null);
      } else if (e.key === 'Enter' && backdrop.contains(document.activeElement)) {
        e.preventDefault();
        submit();
      }
    };
    document.addEventListener('keydown', onKey);

    backdrop.addEventListener(
      'click',
      (e) => {
        if (e.target === backdrop || e.target.closest('[data-dlg-cancel]')) {
          cleanup(null);
        } else if (e.target.closest('[data-dlg-confirm]')) {
          submit();
        }
      },
      { once: false }
    );
  });
}

/**
 * Shows a styled confirmation dialog. Resolves to true if confirmed, false otherwise.
 */
export function showConfirmDialog({
  title = 'Confirm',
  message = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const backdrop = ensureDialogHost();
    backdrop.innerHTML = `
      <div class="modal-card" style="width: min(400px, 92vw)" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-header">
          <h3>${escapeHtml(title)}</h3>
          <button class="btn btn-ghost btn-icon" data-dlg-cancel>&times;</button>
        </div>
        <div class="modal-body">
          <p style="margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--text-secondary)">${escapeHtml(message)}</p>
        </div>
        <div class="modal-footer">
          <button class="btn btn-ghost" data-dlg-cancel>${escapeHtml(cancelText)}</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-dlg-confirm>${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    backdrop.classList.add('open');
    const confirmBtn = backdrop.querySelector('[data-dlg-confirm]');
    setTimeout(() => confirmBtn?.focus(), 20);

    const cleanup = (result) => {
      document.removeEventListener('keydown', onKey);
      backdrop.classList.remove('open');
      backdrop.innerHTML = '';
      resolve(result);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        cleanup(true);
      }
    };
    document.addEventListener('keydown', onKey);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-dlg-cancel]')) {
        cleanup(false);
      } else if (e.target.closest('[data-dlg-confirm]')) {
        cleanup(true);
      }
    });
  });
}
