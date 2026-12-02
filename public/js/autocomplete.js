/**
 * Autocomplétion légère pour les champs <input data-autocomplete="/api/suggest/...">.
 * data-fields="a,b" : champs cachés (name) remplis par la suggestion choisie et
 * vidés dès que l'utilisateur retape du texte.
 */
(function () {
  function setup(input) {
    const url = input.dataset.autocomplete;
    const fieldNames = (input.dataset.fields || '').split(',').filter(Boolean);
    const form = input.form;
    const hidden = fieldNames.map((n) => form.querySelector('input[type="hidden"][name="' + n + '"]')).filter(Boolean);
    const wrapper = input.parentElement;
    wrapper.classList.add('relative');

    const list = document.createElement('ul');
    list.className = 'ac-list';
    list.setAttribute('role', 'listbox');
    list.id = input.id + '-list';
    list.hidden = true;
    wrapper.appendChild(list);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('autocomplete', 'off');

    let items = [];
    let active = -1;
    let timer = null;
    let lastQuery = '';
    let controller = null;

    function close() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      active = -1;
    }

    function render() {
      list.innerHTML = '';
      items.forEach((item, i) => {
        const li = document.createElement('li');
        li.className = 'ac-item' + (i === active ? ' ac-active' : '');
        li.setAttribute('role', 'option');
        li.id = list.id + '-' + i;
        const label = document.createElement('span');
        label.textContent = item.label;
        li.appendChild(label);
        if (item.hint) {
          const hint = document.createElement('span');
          hint.className = 'ac-hint';
          hint.textContent = item.hint;
          li.appendChild(hint);
        }
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          choose(i);
        });
        list.appendChild(li);
      });
      list.hidden = items.length === 0;
      input.setAttribute('aria-expanded', String(items.length > 0));
      if (active >= 0) input.setAttribute('aria-activedescendant', list.id + '-' + active);
      else input.removeAttribute('aria-activedescendant');
    }

    function choose(i) {
      const item = items[i];
      if (!item) return;
      input.value = item.value;
      hidden.forEach((h) => {
        h.value = item.fields[h.name] || '';
      });
      input.dispatchEvent(new CustomEvent('ac:choose', { detail: item }));
      close();
    }

    async function load(q) {
      if (controller) controller.abort();
      controller = new AbortController();
      try {
        const res = await fetch(url + '?q=' + encodeURIComponent(q), { signal: controller.signal, headers: { Accept: 'application/json' } });
        if (!res.ok) return;
        items = await res.json();
        active = -1;
        render();
      } catch (e) {
        /* requête annulée ou réseau indisponible */
      }
    }

    input.addEventListener('input', () => {
      hidden.forEach((h) => {
        h.value = '';
      });
      input.dispatchEvent(new CustomEvent('ac:clear'));
      const q = input.value.trim();
      clearTimeout(timer);
      if (q.length < 2) {
        items = [];
        close();
        return;
      }
      if (q === lastQuery) return;
      timer = setTimeout(() => {
        lastQuery = q;
        load(q);
      }, 180);
    });

    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        active = (active + 1) % items.length;
        render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active - 1 + items.length) % items.length;
        render();
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        choose(active);
      } else if (e.key === 'Escape') {
        close();
      }
    });

    input.addEventListener('blur', () => setTimeout(close, 100));
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('input[data-autocomplete]').forEach(setup);

    // Le rayon n'a de sens qu'autour d'une commune.
    const lieu = document.getElementById('lieu');
    const distance = document.getElementById('distance');
    const lieuType = document.querySelector('input[name="lieuType"]');
    if (lieu && distance && lieuType) {
      const sync = () => {
        distance.disabled = lieuType.value !== 'commune';
      };
      lieu.addEventListener('ac:choose', sync);
      lieu.addEventListener('ac:clear', sync);
      sync();
    }
  });
})();
