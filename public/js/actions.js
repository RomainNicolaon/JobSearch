/**
 * Actions sans rechargement : tout <form data-ajax> est envoyé en fetch. Le
 * serveur répond en JSON ({ ok, message, ... }) quand on demande du JSON, et par
 * une redirection classique sinon : sans JavaScript, le formulaire marche pareil.
 *
 * Après la réponse, l'événement « ajax:done » est émis sur le formulaire avec
 * { data, action, submitter } pour que la page se mette à jour.
 * Réponse { reload: true } : la page est rechargée (cas trop larges à rejouer).
 */
document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-ajax')) return;
  // Un onsubmit="return confirm(...)" refusé a déjà annulé l'envoi.
  if (event.defaultPrevented) return;
  event.preventDefault();

  const submitter = event.submitter ?? null;
  const action = submitter?.getAttribute('formaction') || form.getAttribute('action') || location.pathname;
  const body = new URLSearchParams(new FormData(form, submitter));
  const buttons = [...form.querySelectorAll('button[type=submit], button:not([type])')];
  const label = submitter?.textContent;
  buttons.forEach((b) => (b.disabled = true));
  if (submitter && submitter.dataset.busy) submitter.textContent = submitter.dataset.busy;

  let data;
  try {
    const res = await fetch(action, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body,
      credentials: 'same-origin',
    });
    data = await res.json();
  } catch {
    data = { ok: false, message: 'Action impossible pour le moment : rechargez la page et réessayez.' };
  } finally {
    buttons.forEach((b) => (b.disabled = b.hasAttribute('data-keep-disabled')));
    if (submitter && submitter.dataset.busy) submitter.textContent = label;
  }

  window.toast?.(data.ok ? 'success' : 'error', data.message);
  if (data.reload) {
    setTimeout(() => location.reload(), 600);
    return;
  }
  form.dispatchEvent(new CustomEvent('ajax:done', { bubbles: true, detail: { data, action, submitter } }));
});

/** Ajuste le compteur du menu « À valider » après l'envoi ou le retrait d'une candidature. */
window.adjustPendingBadge = (delta) => {
  const badge = document.querySelector('a[href="/queue"] span');
  if (!badge) return;
  const next = Math.max(0, (parseInt(badge.textContent, 10) || 0) + delta);
  if (next === 0) badge.remove();
  else badge.textContent = String(next);
};
