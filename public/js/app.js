document.addEventListener('DOMContentLoaded', () => {
  if (typeof Notyf === 'undefined') return;
  const notyf = new Notyf({
    duration: 4500,
    position: { x: 'right', y: 'top' },
    dismissible: true,
    types: [
      { type: 'success', background: '#16a34a' },
      { type: 'error', background: '#dc2626' },
    ],
  });
  const flash = window.__FLASH__;
  if (flash && flash.message) {
    if (flash.type === 'success') notyf.success(flash.message);
    else notyf.error(flash.message);
  }
});
