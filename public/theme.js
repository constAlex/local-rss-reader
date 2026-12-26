// Loaded as a blocking script so the chosen theme is in place before the first paint.
(() => {
  const STORE = 'theme';
  // The first value of each setting is its default.
  const SETTINGS = {
    theme: ['pine', 'sepia', 'ocean', 'plum', 'rose', 'graphite'],
    mode: ['auto', 'light', 'dark'],
    text: ['medium', 'small', 'large', 'huge'],
    font: ['serif', 'sans'],
  };
  const root = document.documentElement;

  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    // Unreadable settings fall back to the defaults.
  }
  const choice = {};
  for (const [name, values] of Object.entries(SETTINGS)) {
    choice[name] = values.includes(stored[name]) ? stored[name] : values[0];
  }

  const apply = () => Object.assign(root.dataset, choice);
  apply();

  document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.getElementById('theme-dialog');
    const form = document.getElementById('theme-form');
    const open = () => {
      for (const name of Object.keys(SETTINGS)) form.elements[name].value = choice[name];
      dialog.showModal();
    };
    document.getElementById('open-theme').onclick = open;
    document.addEventListener('open-appearance', open);
    form.onchange = () => {
      for (const name of Object.keys(SETTINGS)) choice[name] = form.elements[name].value;
      apply();
      localStorage.setItem(STORE, JSON.stringify(choice));
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      dialog.close();
    };
  });
})();
