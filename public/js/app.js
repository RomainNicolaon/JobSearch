// Notifications (Notyf) : message flash après une redirection, et window.toast()
// pour les actions envoyées sans rechargement (voir actions.js).
let notyf = null;

window.toast = (type, message) => {
  if (!message) return;
  if (!notyf) {
    alert(message);
    return;
  }
  if (type === 'success') notyf.success(message);
  else notyf.error(message);
};

document.addEventListener('DOMContentLoaded', () => {
  if (typeof Notyf === 'undefined') return;
  notyf = new Notyf({
    duration: 4500,
    position: { x: 'right', y: 'top' },
    dismissible: true,
    types: [
      { type: 'success', background: '#16a34a' },
      { type: 'error', background: '#dc2626' },
    ],
  });
  const flashEl = document.getElementById('flash-data');
  if (!flashEl) return;
  let flash;
  try {
    flash = JSON.parse(flashEl.textContent);
  } catch {
    return;
  }
  if (flash && flash.message) window.toast(flash.type, flash.message);
});
